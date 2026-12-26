import { test } from "node:test";
import assert from "node:assert/strict";
import { finishGoogle, googleOptions, startGoogle } from "../../lib/auth/google";

test("OAuth uses the fixed callback and Google account chooser", () => {
  assert.deepEqual(googleOptions("https://example.test"), {provider:"google",options:{
    redirectTo:"https://example.test/auth/callback",queryParams:{prompt:"select_account"}}});
});
for (const scenario of ["success","cancel","duplicate","expired","unverified","different","profile failure"]) {
  test("Google callback " + scenario, async () => {
    const trace:string[]=[];
    const auth = {
      async exchangeCodeForSession(code:string) {
        trace.push(code);
        return {error:scenario==="expired",data:{session:{user:{
          email:"test@example.test",email_confirmed_at:"today",identities:[{
            provider:"google",identity_data:{email_verified:scenario!=="unverified",
              email:scenario==="different"?"other@example.test":"test@example.test"},
          }],
        }}}};
      },
      async signOut() { trace.push("logout"); },
    } as unknown as Parameters<typeof finishGoogle>[1];
    const params=new URLSearchParams(scenario==="cancel"?"error=denied":scenario==="duplicate"?"code=x&code=y":"code=test&next=https://other.test");
    const ok=await finishGoogle(params,auth,async()=>{trace.push("profile");return scenario!=="profile failure";});
    assert.equal(ok,scenario==="success");
    assert.deepEqual(trace,scenario==="success"?["test","profile"]:scenario==="expired"?["test"]:
      scenario==="cancel"||scenario==="duplicate"?[]:scenario==="profile failure"?["test","profile","logout"]:["test","logout"]);
  });
}

test("a pending refresh cannot erase the new Google verifier", async () => {
  const origin = "https://example.test";
  const calls: string[] = [];
  let verifier: string | undefined;
  let release!: () => void;
  const refreshing = new Promise<void>(resolve => { release = resolve; });
  const auth = {
    async getSession() {
      calls.push("refresh");
      await refreshing;
      verifier = undefined;
      return { data: { session: null }, error: null };
    },
    async signInWithOAuth(options: ReturnType<typeof googleOptions>) {
      assert.deepEqual(options, googleOptions(origin));
      calls.push("oauth");
      verifier = "new";
      return { error: null };
    },
  } as unknown as Parameters<typeof startGoogle>[0];
  const pending = startGoogle(auth, origin);
  assert.deepEqual(calls, ["refresh"]);
  release();
  assert.equal((await pending).error, null);
  assert.equal(verifier, "new");
  assert.deepEqual(calls, ["refresh", "oauth"]);
});

test("first visit starts Google once without an existing session", async () => {
  let count = 0;
  const auth = {
    async getSession() { return { data: { session: null }, error: null }; },
    async signInWithOAuth() { count++; return { error: null }; },
  } as unknown as Parameters<typeof startGoogle>[0];
  assert.equal((await startGoogle(auth, "https://example.test")).error, null);
  assert.equal(count, 1);
});

test("failed session initialization stops before redirect", async () => {
  const auth = {
    async getSession() { return { error: new Error("offline") }; },
    async signInWithOAuth() { assert.fail("unexpected OAuth redirect"); },
  } as unknown as Parameters<typeof startGoogle>[0];
  assert.ok((await startGoogle(auth, "https://example.test")).error);
});
