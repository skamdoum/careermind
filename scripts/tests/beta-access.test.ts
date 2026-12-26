import { test } from "node:test";
import assert from "node:assert/strict";
import { assertEnvironment } from "../../lib/auth/environment";
import { safeNext, resetWithCode } from "../../lib/auth/access";

test("preview cannot build and local cannot use production", () => {
  const prod = { VERCEL: "1", VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "https://pajpopmtkslwmfqzifoy.supabase.co" };
  assertEnvironment(prod);
  assertEnvironment({ NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" });
  assert.throws(() => assertEnvironment({ ...prod, VERCEL_ENV: "preview" }));
  assert.throws(() => assertEnvironment({ ...prod, VERCEL_ENV: undefined }));
  assert.throws(() => assertEnvironment({ NEXT_PUBLIC_SUPABASE_URL: prod.NEXT_PUBLIC_SUPABASE_URL }));
  assert.throws(() => assertEnvironment({ ...prod, NEXT_PUBLIC_SUPABASE_URL: "https://example.test" }));
});
test("sign-in accepts internal destinations only", () => {
  assert.equal(safeNext("/dashboard/goals?test=1"), "/dashboard/goals?test=1");
  for (const raw of [null, "https://other.test", "//other.test", "/\\other.test", "/\t/other.test"])
    assert.equal(safeNext(raw), "/dashboard");
});
for (const scenario of ["invalid", "wrong-user", "weak", "changed", "logout-failed"]) {
  test("recovery " + scenario, async () => {
    const calls: string[] = [];
    const email = "invite@example.test";
    const user = { id: "one", email: scenario === "wrong-user" ? "other@example.test" : email };
    const auth = {
      async verifyOtp(input: unknown) {
        assert.deepEqual(input, { type: "recovery", email, token: "012345" });
        calls.push("verify");
        return { data: { session: scenario === "invalid" ? null : { user } }, error: scenario === "invalid" };
      },
      async updateUser(input: unknown) {
        calls.push("update");
        assert.deepEqual(input, { password: "dummy-password" });
        return { data: { user }, error: scenario === "weak" };
      },
      async signOut({scope}: {scope: string}) { calls.push(scope); return { error: scenario === "logout-failed" }; },
    } as unknown as Parameters<typeof resetWithCode>[0];
    const result = await resetWithCode(auth, email, "012345", "dummy-password");
    assert.equal(result, scenario === "wrong-user" ? "invalid" : scenario === "weak" ? "rejected" : scenario);
    assert.deepEqual(calls, scenario === "invalid" ? ["verify"] : scenario === "wrong-user" ? ["verify","local"]
      : ["verify", "update", scenario === "weak" ? "local" : "global"]);
  });
}
