import { test } from "node:test";
import assert from "node:assert/strict";
import { createLocalJWKSet, generateKeyPair, exportJWK, SignJWT } from "jose";
import { digest, enroll, invitationProof, trustedOrigin, validSecret, verifyInviteIdentity } from "../../lib/auth/invitation";

const token = "t".repeat(43), key = "k".repeat(43);
const identity = { address: "pm@example.test", subject: "123456" };
test("link proof requires the server key and stored digest cannot serve as proof", () => {
  assert.equal(validSecret(token),true);
  for(const v of [null, "", token+"!", token.slice(1), [], 42]) assert.equal(validSecret(v),false);
  assert.throws(()=>invitationProof(token,""));
  const proof = invitationProof(token,key);
  assert.notEqual(proof,invitationProof(token,"x".repeat(43)));
  assert.notEqual(proof,digest(proof));
  assert.notEqual(proof,digest(token));
});
test("same-origin requests only, no previews or lookalikes",()=>{
  const origin="https://careermind-phi.vercel.app";
  assert.ok(trustedOrigin(origin,new URL(origin).host));
  for (const v of [null,"null",origin+".example.test","https://preview.vercel.app","http://localhost:3000"]) {
    assert.equal(trustedOrigin(v,new URL(origin).host),false);
    if (v && !v.startsWith("http:")) assert.equal(trustedOrigin(v,v.replace("https://","")),false);
  }
});
test("signed Google identity requires the correct audience, nonce, issuer, time and verified email",async()=>{
  const pair=await generateKeyPair("RS256");
  const keys=createLocalJWKSet({keys:[await exportJWK(pair.publicKey)]});
  const now=Math.floor(Date.now()/1000);
  const claims={iss:"https://accounts.google.com",aud:"client",nonce:digest("nonce"),iat:now,
    exp:now+300,email:"PM@example.test",sub:identity.subject,email_verified:true};
  const sign=(fields:object)=>new SignJWT({...claims,...fields}).setProtectedHeader({alg:"RS256"}).sign(pair.privateKey);
  const verify=(jwt:string)=>verifyInviteIdentity(jwt,"client","nonce",keys);
  assert.deepEqual(await verify(await sign({})),identity);
  for(const v of [{iss:"other"},{aud:"other"},{azp:"other"},{nonce:"bad"},{email_verified:false},
    {email_verified:"true"},{exp:now-1},{iat:now-600},{sub:""},{email:"invalid"}])
    await assert.rejects(verify(await sign(v)));
  const forged=(await sign({})).split(".");
  forged[1]=Buffer.from(JSON.stringify({...claims,sub:"777"})).toString("base64url");
  await assert.rejects(verify(forged.join(".")));
});
for(const scenario of ["ok","used","network","oauth","wrong subject","profile","exception"]) {
  test("invitation enrollment: "+scenario,async()=>{
    const trace:string[]=[];
    const client={
      async rpc(name:string,args:object) {
        trace.push("claim");
        assert.equal(name,"claim_wave_one_link");
        assert.deepEqual(args,{proof:invitationProof(token,key),...identity});
        return {data:scenario!=="used",error:scenario==="network"};
      },
      auth:{
        async signInWithIdToken(options:object) {
          trace.push("login");
          assert.deepEqual(options,{provider:"google",token:"credential",nonce:"nonce"});
          return {data:{session:scenario==="oauth"?null:{},user:{email:identity.address,email_confirmed_at:"today",
            identities:[{provider:"google",identity_data:{email:identity.address,email_verified:true,
              sub:scenario==="wrong subject"?"999":identity.subject}}]}},error:scenario==="oauth"};
        },
        async signOut(options:object){ assert.deepEqual(options,{scope:"local"}); trace.push("logout"); },
      },
    } as unknown as Parameters<typeof enroll>[0];
    const result=enroll(client,identity,token,key,"credential","nonce",async()=>{
      trace.push("profile");
      if(scenario==="exception") throw Error("offline");
      return new Response(null,{status:scenario==="profile"?500:200});
    });
    if(scenario==="exception") await assert.rejects(result);
    else assert.equal(await result,scenario==="ok"?200:["used","network"].includes(scenario)?403:503);
    assert.deepEqual(trace,["used","network"].includes(scenario)?["claim"]:
      scenario==="oauth"?["claim","login"]:scenario==="wrong subject"?["claim","login","logout"]:
      scenario==="ok"?["claim","login","profile"]:["claim","login","profile","logout"]);
  });
}
