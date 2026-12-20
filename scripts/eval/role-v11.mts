/* eslint-disable @typescript-eslint/no-explicit-any -- Node loader and Supabase wire boundaries */
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";
import OpenAI from "openai";
import { validation11e as scenarios } from "./role-v11-cases";
import { authorize, checkQuota, checkRequest, cost, hash, hold, matchExpected, mock, policy, profile, requestFor, resumeId } from "./role-v11-policy";
import { loadComparison } from "../../lib/compare/context";
import { validate } from "../../lib/compare/recommendation";
import { usageStoreDouble } from "../tests/usage-store-double";
import { structuredResponse } from "../tests/structured-response";

process.umask(0o077);
const [mode, approval, ...extra]=process.argv.slice(2);
const live=mode==="--live-11e";
const root=realpathSync(process.cwd());
const local="/private/tmp/cm-local.c3HfL0f6";
const previous=join(homedir(),".local/share/careermind/role-v11");
const previousA=join(homedir(),".local/share/careermind/role-v11a");
const previousB=join(homedir(),".local/share/careermind/role-v11b");
const previousC=join(homedir(),".local/share/careermind/role-v11c");
const previousD=join(homedir(),".local/share/careermind/role-v11d");
const reports=join(homedir(),".local/share/careermind/role-v11e");
const files=[
  "scripts/eval/role-v11.mts","scripts/eval/role-v11-policy.ts","scripts/eval/role-v11-cases.ts",
  "scripts/tests/usage-store-double.ts","scripts/tests/structured-response.ts",
  "app/api/goals/[id]/compare/route.ts","lib/compare/cache.server.ts","lib/compare/context.ts",
  "lib/compare/role-references.ts","app/dashboard/goals/[id]/Recommendation.tsx",
  "supabase/migrations/20261219000002_beta_shared_daily_limit.sql",
  "lib/compare/recommendation.ts","lib/compare/resume.server.ts","lib/compare/input.ts",
  "lib/ai-usage/guard.ts","lib/ai-usage/provider.ts","lib/ai-usage/store.server.ts",
  "lib/ai-usage/telemetry.ts","lib/ai-usage/telemetry-store.server.ts","lib/supabase/admin.ts",
  "lib/gap-investigation/saved.ts","lib/resumes/authorization.ts","lib/resumes/download.server.ts",
  "lib/openai/investigation-output.ts","lib/openai/models.ts","package-lock.json",
  "supabase/migrations/20261103000001_ai_usage_guard.sql","supabase/migrations/20261115000001_openai_model_receipts.sql",
  "supabase/migrations/20261219000001_role_recommendations.sql",
];
const read=(file:string)=>JSON.parse(readFileSync(file,"utf8"));
const artifact=(name:string)=>join(reports,name+".json");
const save=(name:string,value:unknown)=>writeFileSync(artifact(name),JSON.stringify(value,null,2),{flag:"wx",mode:0o600,flush:true});
const schedule=scenarios.map(s=>{
  const body=JSON.stringify(requestFor(s));
  checkRequest(s,policy.endpoint,"POST",body);
  return {code:s.code,bytes:Buffer.byteLength(body),requestHash:hash(body)};
});
const priorCodes=["RC-01","RC-03","RC-05","RC-08","RC-02","RC-04"];
const oldDigest="91e591ad41c3a9544b334a42d9d01a30b3c63578f047428caa8ccddc19739bba";
const prior=[
  "30eed8ebd24cc11b63bd0f06a53d995e51edb2da93af93fb0e2e9e1b2bb2d1da",
  "8d7f4d7cd54f9bc98ffba9ae984672a8a0cb3b97a956d2386bde78321a4d268a",
  "f2eab88e5f96de94e1f1a4b355f49e156171d26c61753f4bb90eba7e75d401bb",
  "7b8e9dcc80cd21ced26736eac56921e9ac28fdd7e700d4248339eb81a77874f8",
  "11b70e84331d4d214140034d9bdd080007a6f6d5c6cb483d5ca71587149e1691",
];
function history() {
  const journals=[previous,previousA,previousB,previousC,previousD].map(dir=>{
    const names=readdirSync(dir).filter(n=>n.endsWith(".json")).sort();
    return hash(JSON.stringify(names.map(n=>[n,hash(readFileSync(join(dir,n)))])));
  });
  assert.deepEqual(journals,prior,"Prior journal mismatch");
  function checkBatch(dir:string,label:string,codes:string[],digest:string,spent:number){
    const start=read(join(dir,label+"-started.json"));
    const finish=read(join(dir,label+"-complete.json"));
    assert.equal(start.digest,digest);
    assert.equal(finish.digest,digest);
    assert.equal(finish.spent,spent);
    assert.equal(finish.user_id,read(join(previous,"A-complete.json")).user_id);
    assert.equal(start.user_id,finish.user_id);
    assert.deepEqual(start.schedule.map((s:any)=>s.code),codes);
    const entries=batch(dir,codes,digest,start.schedule);
    assert.equal(total,spent);
    return entries;
  }
  let total=0;
  function batch(dir:string,codes:string[],expected:string,requests?:typeof schedule){
    return codes.map((code,i)=>{
      const file=(kind:string)=>join(dir,code+"-"+kind+".json");
      const settlement=read(file("settled")),reservation=read(file("hold"));
      const raw=JSON.parse(read(file("provider")).raw);
      assert.equal(reservation.digest,expected);
      assert.equal(reservation.spent,total);
      assert.equal(reservation.pending,hold);
      if(requests)assert.equal(reservation.requestHash,requests[i].requestHash);
      assert.equal(raw.status,"completed");
      assert.equal(raw.model,policy.model);
      assert.equal(settlement.digest,expected);
      assert.equal(settlement.input,raw.usage.input_tokens);
      assert.equal(settlement.output,raw.usage.output_tokens);
      assert.equal(settlement.charge,cost(settlement.input,settlement.output));
      total+=settlement.charge;
      assert.equal(settlement.spent,total);
      // Both rejected responses were billed and reconciled from their receipts.
      const failed=(dir===previous && code==="RC-04") || (dir===previousD && code==="RC-02");
      if(failed){
        assert.equal(read(file("endpoint")).status,502);
        assert.equal(settlement.originalHold,hold);
        assert.equal(settlement.released,hold-settlement.charge);
        assert.equal(settlement.accounting,"settled");
        assert.equal(settlement.remaining,0);
        assert.equal(settlement.accepted,false);
        assert.deepEqual(settlement.proof,["hold","provider","endpoint"].map(k=>hash(readFileSync(file(k)))));
      }else assert.equal(read(file("endpoint")).status,200);
      return {response:raw.id,operation:failed?settlement.operation:undefined,state:failed?"failed":"complete",input:settlement.input,output:settlement.output};
    });
  }
  const entries=batch(previous,priorCodes,oldDigest);
  assert.equal(total,2222);
  entries.push(...checkBatch(previousA,"V11A",["RC-04","RC-04-2","RC-04-3","RC-06","RC-07"],
    "83d7f29a08861ca75314838f87f2c25f7166083224a9f30f4236a684d2338b5c",4221));
  entries.push(...checkBatch(previousB,"V11B",["RC-04","RC-06","RC-07"],
    "b9c6593b0bf90123294984040be81d0e2be80308a3390c53041fe26b76e0c2d8",5560));
  // V1.1C stopped at the semantic check after both operations had settled.
  // Pin that exact incomplete journal rather than inventing a completion marker.
  const stopped=read(join(previousC,"V11C-started.json"));
  assert.equal(stopped.digest,"1ebc7bcf68f753180332bc769937f44c527a944a547c7baca89f106265ca0f1c");
  assert.equal(stopped.user_id,read(join(previous,"A-complete.json")).user_id);
  assert.deepEqual(stopped.schedule.map((s:any)=>s.code),["RC-06","RC-07"]);
  assert.ok(!existsSync(join(previousC,"V11C-complete.json")));
  entries.push(...batch(previousC,["RC-06","RC-07"],stopped.digest,stopped.schedule));
  assert.equal(total,6476);
  // V1.1D stopped on the first endpoint rejection. Only RC-02 was dispatched.
  const rejected=read(join(previousD,"V11D-started.json"));
  assert.equal(rejected.digest,"5f5d92bf5dbd8c46bf8e66a9cf50f74f76bfbb3f9ffd46f608345bcb25031d37");
  assert.equal(rejected.user_id,stopped.user_id);
  assert.deepEqual(rejected.schedule.map((s:any)=>s.code),["RC-02","RC-06","RC-07","RC-07-2"]);
  assert.ok(!existsSync(join(previousD,"V11D-complete.json")));
  entries.push(...batch(previousD,["RC-02"],rejected.digest,rejected.schedule));
  assert.equal(total,policy.prior);
  assert.equal(new Set(entries.map(r=>r.response)).size,17);
  return entries;
}
const digest=hash(JSON.stringify({policy,scenarios,schedule,local,profile,resumeId,prior,
  sources:files.map(p=>[p,hash(readFileSync(p))])}));
const require=createRequire(import.meta.url);
const network=globalThis.fetch.bind(globalThis);
const originalLoad=(Module as any)._load;
const providerKey=live ? process.env.OPENAI_API_KEY : undefined;
delete process.env.OPENAI_API_KEY;
let index=0, dispatched=0, spent=policy.prior, pending=0;
let interrupted=false;
let phase="preflight";
const attempts=new Set<string>();
let receipt:any;
let mockCache:any;
let mockClaim:string | undefined;
const mockSteps:string[]=[];
let mockFingerprint:string | undefined;
let verifyClaim: ((id:string)=>Promise<void>) | undefined;
const double=usageStoreDouble(()=>null);

async function transport(url:RequestInfo|URL, init?:RequestInit) {
  const s=scenarios[index];
  assert.ok(s && dispatched===index && !attempts.has(s.code) && !interrupted,"Duplicate or interrupted dispatch");
  assert.equal(typeof init?.body,"string");
  const body=String(init?.body);
  checkRequest(s,String(url),String(init?.method),body);
  const trace=new Headers(init?.headers).get("x-client-request-id");
  assert.ok(trace && /^[0-9a-f-]{36}-response:0$/.test(trace) && verifyClaim);
  const operationId=trace.split("-response:")[0];
  authorize(dispatched,spent,pending);
  pending=hold;
  attempts.add(s.code);
  dispatched++;
  if (!live) {
    assert.equal(operationId,mockClaim);
    receipt={id:"offline-"+s.code,model:policy.model,usage:{input_tokens:4000,output_tokens:650},
      ...structuredResponse(mock(s))};
    return Response.json(receipt);
  }
  assert.ok(index>=0 && index<policy.calls);
  await verifyClaim(operationId);
  assert.ok(!interrupted);
  // A durable one-shot hold precedes any network dispatch, even on timeout.
  save(s.code+"-hold",{digest,code:s.code,spent,pending,requestHash:hash(body),started:Date.now()});
  const response=await network(policy.endpoint,{method:"POST",redirect:"error",signal:init?.signal,
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+providerKey,
      "X-Client-Request-Id":trace},body});
  const raw=await response.clone().text();
  save(s.code+"-provider",{status:response.status,requestId:response.headers.get("x-request-id"),raw});
  if(response.ok) receipt=JSON.parse(raw);
  return response;
}
function unwrap(r:any) {
  if(r.error) throw Error("Local database request failed: "+r.error.code);
  return r.data;
}

async function main() {
  assert.equal(join(root,"scripts/eval"),realpathSync(new URL(".",import.meta.url)));
  assert.ok(!extra.length && (live ? approval===digest : mode==="--verify-11e" && approval===undefined),"Invalid mode or approval digest");
  assert.ok(!live || (providerKey?.startsWith("sk-") && providerKey.length>25),"Missing live credential");
  const receipts=history();
  assert.deepEqual(schedule.map(s=>s.code),["RC-02","RC-06","RC-07","RC-07-2"]);
  assert.equal(scenarios.length,policy.calls);
  assert.equal(new Set(scenarios.flatMap(s=>s.jobs.map(j=>j.jobId))).size,11);
  assert.ok(policy.prior+policy.calls*hold<=policy.ceiling);
  const vars=parseEnv(readFileSync(join(local,"local.env"),"utf8"));
  assert.equal(vars.API_URL,policy.local);
  assert.ok(vars.SERVICE_ROLE_KEY && vars.ANON_KEY);
  assert.equal(realpathSync(local),local);
  const credentials=read(join(local,"login.json"));
  assert.equal(credentials.email,"comparator@example.test");
  Object.assign(process.env,{NEXT_PUBLIC_SUPABASE_URL:policy.local,SUPABASE_SERVICE_ROLE_KEY:vars.SERVICE_ROLE_KEY,
    OPENAI_BASE_URL:"http://127.0.0.1:1/v1",VERCEL_ENV:"development"});
  // All generic SDK traffic is loopback only. The sole exception is the checked
  // Responses transport above, which has no credential in rehearsal mode.
  globalThis.fetch=async(input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input));
    assert.equal(url.origin,policy.local);
    const method=init?.method??"GET";
    if(!live && url.pathname==="/rest/v1/telemetry_events" && method==="POST") return new Response(null,{status:201});
    if(mode==="--verify-11e" && method!=="GET" && method!=="HEAD")
      assert.equal(url.pathname,"/auth/v1/token");
    return network(input,{...init,redirect:"error"});
  };
  const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
  const admin=createClient(policy.local,vars.SERVICE_ROLE_KEY,options);
  const client=createClient(policy.local,vars.ANON_KEY,options);
  const user_id=unwrap(await client.auth.signInWithPassword(credentials)).user.id;
  assert.equal(user_id,read(join(previous,"A-complete.json")).user_id);
  const owner={user_id,career_profile_id:profile};
  const settings=async()=>unwrap(await admin.from("ai_usage_settings").select("enabled,daily_budget_microusd").single());
  const baseline={enabled:false,daily_budget_microusd:policy.originalLimit};
  assert.deepEqual(await settings(),baseline);
  assert.equal(unwrap(await client.from("profiles").select("active_career_profile_id").eq("id",user_id).single()).active_career_profile_id,profile);
  assert.equal(unwrap(await client.from("resumes").select("file_name").match({...owner,id:resumeId}).single()).file_name,"Synthetic-PM.txt");
  const comparisons:Awaited<ReturnType<typeof loadComparison>>[]=[];
  for(const s of scenarios){
    const roles=s.jobs.map(({jobId,analysisId})=>({jobId,analysisId}));
    const c=await loadComparison(client,user_id,profile,{goalId:s.goalId,resumeId,roles});
    assert.deepEqual(c.payload,JSON.parse(requestFor(s).input[1].content));
    const labels=unwrap(await client.from("job_descriptions").select("id,role_title,company_name").match({...owner,career_goal_id:s.goalId}).order("id"));
    assert.deepEqual(labels,s.jobs.map(j=>({id:j.jobId,role_title:j.title,company_name:j.company})));
    comparisons.push(c);
  }
  const keys=comparisons.map(c=>c.key.source_hash);
  assert.equal(new Set(keys).size,policy.calls);
  const fingerprint=()=>hash(JSON.stringify(["beta-ai-usage-v1","compare",comparisons[index].key]));
  verifyClaim=async id=>{
    assert.deepEqual(await settings(),{enabled:true,daily_budget_microusd:policy.localLimit});
    const op=unwrap(await admin.from("ai_usage_operations").select("id").match({
      id,user_id,route:"compare",state:"running",calls:1,units:1,call_pending:true,
      ceiling:policy.reservation,remaining:policy.reservation,
      fingerprint:fingerprint(),
    }).single());
    assert.equal(op.id,id);
    const buckets=unwrap(await admin.from("ai_usage_buckets").select("spent,reserved"));
    assert.equal(buckets.reduce((t:number,r:any)=>t+r.reserved,0),policy.reservation);
    assert.equal(buckets.reduce((t:number,r:any)=>t+r.spent,0),spent);
  };
  const cached=async()=>unwrap(await admin.from("role_recommendations").select("source_hash").in("source_hash",keys)).map((r:any)=>r.source_hash).sort();
  let dailyUsed=0;
  async function reconcile(n:number){
    const rows=async(table:string,cols:string)=>unwrap(await admin.from(table).select(cols));
    const ops=await rows("ai_usage_operations","id,user_id,state,route,units,calls,call_pending,remaining,ceiling");
    const events=await rows("telemetry_events","operation_id,provider_response_id,outcome,model,user_id,route,input_tokens,output_tokens,latency_ms");
    const buckets=await rows("ai_usage_buckets","day,subject,spent,reserved,used,category");
    // Operations expire after 24h. Retain prior charges against the ceiling
    // using the immutable receipt history and separately retained telemetry.
    const all=n+receipts.length;
    assert.equal(events.length,all);
    assert.equal(new Set(events.map((e:any)=>e.provider_response_id)).size,all);
    assert.equal(new Set(events.map((e:any)=>e.operation_id)).size,all);
    const legacy=new Map(receipts.map(row=>[row.response,row.state]));
    assert.ok(receipts.every(row=>events.some((e:any)=>e.provider_response_id===row.response &&
      (!row.operation || row.operation===e.operation_id) && e.input_tokens===row.input && e.output_tokens===row.output)));
    assert.ok(events.every((e:any)=>e.user_id===user_id && e.route==="compare" && e.model===policy.model &&
      e.outcome==="success" && e.provider_response_id &&
      (legacy.has(e.provider_response_id)||ops.some((o:any)=>o.id===e.operation_id))));
    for (const o of ops) {
      const event=events.find((e:any)=>e.operation_id===o.id);
      assert.ok(event && o.user_id===user_id && o.route==="compare" && o.units===1 &&
        o.calls===1 && !o.call_pending && o.remaining===0 && o.ceiling===policy.reservation);
      assert.equal(o.state,legacy.get(event.provider_response_id)??"complete");
    }
    const sum=(key:string)=>buckets.reduce((total:number,row:any)=>total+row[key],0);
    assert.equal(sum("reserved"),0);
    const actualSpend=live?spent:policy.prior;
    assert.equal(sum("spent"),actualSpend);
    assert.equal(sum("used"),all);
    assert.equal(events.reduce((total:number,e:any)=>total+cost(e.input_tokens,e.output_tokens),0),actualSpend);
    const day=new Date().toISOString().slice(0,10);
    dailyUsed=buckets.find((b:any)=>b.day===day && b.subject===user_id && b.category==="other")?.used??0;
    if(live)checkQuota(dailyUsed,policy.calls-n);
    assert.deepEqual(await cached(),keys.slice(0,n).sort());
    return events;
  }
  await reconcile(0);
  assert.ok(!existsSync(reports) || readdirSync(reports).length===0,"V1.1E journal already exists");
  // The actual handler runs in process. Replace only Next's request cookie
  // adapter with the authenticated local user and pin the SDK transport.
  (Module as any)._load=function(name:string,...args:unknown[]){
    if(name==="server-only")return {};
    if(name==="@/lib/supabase/server")return {createClient:async()=>client};
    if(name==="openai")return class extends OpenAI{
      constructor(){super({apiKey:"inert",baseURL:"https://api.openai.com/v1",fetch:transport,maxRetries:0});}
    };
    if(!live && name==="./store.server")return {
      usageRPC:async (name:string,args:any)=>{
        const value=await double.usageRPC(name,args);
        mockSteps.push(name==="ai_usage_step"?args.p_action:name);
        if(name!=="ai_usage_claim")assert.equal(args.p_id,mockClaim);
        if(name==="ai_usage_end"){
          assert.equal(args.p_result.status,200);
          assert.equal(args.p_retry,false);
        }
        if(name==="ai_usage_claim"){
          assert.equal(args.p_route,"compare");
          assert.equal(args.p_units,1);
          assert.equal(args.p_user,user_id);
          assert.equal(args.p_hash,fingerprint());
          assert.notEqual(mockFingerprint,args.p_hash);
          mockFingerprint=args.p_hash;
          mockClaim=value.operation.id;
        }
        return value;
      },
    };
    if(!live && name==="@/lib/compare/cache.server")return {
      readComparison:async()=>mockCache,saveComparison:async(_:unknown,data:unknown)=>{mockCache=data;},
    };
    return originalLoad.call(this,name,...args);
  };
  const {POST}=require("../../app/api/goals/[id]/compare/route.ts");
  const switchAI=async(enabled:boolean)=>{
    const next=enabled?{enabled:true,daily_budget_microusd:policy.localLimit}:baseline;
    let query=admin.from("ai_usage_settings").update(next).eq("id",true);
    if(enabled)query=query.match(baseline);
    const row=unwrap(await query.select("enabled,daily_budget_microusd").single());
    assert.deepEqual(row,next);
  };
  const batch="V11E";
  if(live){
    mkdirSync(reports,{recursive:true,mode:0o700});
    assert.equal(realpathSync(reports),reports);
    assert.ok(!existsSync(artifact(batch+"-started")));
    save(batch+"-started",{digest,user_id,schedule,policy,started:Date.now()});
    for(const sig of ["SIGINT","SIGTERM"] as const)process.once(sig,()=>{interrupted=true;});
  }
  try{
    for(;index<policy.calls;index++){
      const s=scenarios[index],c=comparisons[index];
      phase=s.code;
      receipt=null;
      mockCache=null;
      mockSteps.length=0;
      const roles=s.jobs.map(({jobId,analysisId})=>({jobId,analysisId}));
      const invoke=async(reverse=false,cacheOnly?:true)=>POST(new Request(policy.local+"/api/goals/"+s.goalId+"/compare",{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({resumeId,cacheOnly,roles:reverse?[...roles].reverse():roles}),
      }),{params:Promise.resolve({id:s.goalId})});
      authorize(dispatched,spent,pending);
      assert.ok(!interrupted);
      const miss=await invoke(false,true);
      assert.equal(miss.status,200);
      assert.deepEqual(await miss.json(),{success:true,data:null});
      assert.equal(dispatched,index);
      assert.equal(mockSteps.length,0);
      if(live){
        await reconcile(index);
        assert.deepEqual(await settings(),baseline);
        await switchAI(true);
      }
      let r;
      try{r=await invoke();}finally{if(live)await switchAI(false);}
      const body=await r.json();
      if(live)save(s.code+"-endpoint",{status:r.status,body});
      assert.equal(r.status,200,"Comparison failed "+r.status+" "+(body.data?.code??""));
      assert.equal(dispatched,index+1);
      assert.equal(receipt?.status,"completed");
      assert.equal(receipt.model,policy.model);
      assert.ok(receipt.id && !receipt.error && !receipt.incomplete_details);
      const {input_tokens:input,output_tokens:output}=receipt.usage;
      const charge=cost(input,output);
      assert.ok(charge<=pending);
      spent+=charge;
      const answer=validate(body.data,c.roles);
      const replay=await invoke(true,true);
      assert.equal(replay.status,200);
      assert.deepEqual(await replay.json(),body);
      assert.equal(dispatched,index+1);
      if(!live)assert.deepEqual(mockSteps,["ai_usage_claim","begin","response","ai_usage_end"]);
      if(live){
        const events=await reconcile(index+1);
        const event=events.find((e:any)=>e.provider_response_id===receipt.id);
        assert.ok(event && event.input_tokens===input && event.output_tokens===output);
        save(s.code+"-settled",{digest,input,output,charge,spent,latencyMs:event.latency_ms});
        save(s.code+"-review",{code:s.code,roles:s.jobs.map(j=>({company:j.company,title:j.title,jobId:j.jobId})),
          evidence:c.payload.roles,recommendation:answer});
      }
      pending=0;
      matchExpected(s,answer);
      assert.ok(!interrupted);
    }
    if(!live){await reconcile(0);assert.deepEqual(history(),receipts);}
  }finally{
    if(live)await switchAI(false);
    assert.deepEqual(await settings(),baseline);
  }
  if(live)save(batch+"-complete",{digest,user_id,spent,finished:Date.now()});
  console.log(JSON.stringify({mode,digest,providerCalls:live?dispatched:0,simulations:live?0:attempts.size,live,hold,prior:policy.prior,
    maximum:policy.prior+hold*policy.calls,ceiling:policy.ceiling,dailyUsed,priorOperations:receipts.length,pending,
    ...(live?{spent}:{schedule,quotaReady:dailyUsed+policy.calls<=15})},null,2));
}
main().catch(error=>{
  console.error("STOP",phase,error instanceof assert.AssertionError?error.message.slice(0,180):error.name,
    {dispatched,spent,pending});
  process.exitCode=1;
});
