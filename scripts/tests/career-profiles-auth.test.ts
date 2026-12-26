import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { AuthSessionMissingError, AuthRetryableFetchError } from "@supabase/supabase-js";

const require = createRequire(import.meta.url);
// Replace only the Supabase boundary while loading the actual route handlers.
const server = { createClient: async () => { throw new Error("Unexpected client access"); } };
const clientPath = require.resolve("../../lib/supabase/server");
require(clientPath);
const clientModule = require.cache[clientPath]!;
const original = clientModule.exports;
clientModule.exports = server;
const profiles = require("../../app/api/career-profiles/route");
const active = require("../../app/api/career-profiles/active/route");
const byId = require("../../app/api/career-profiles/[id]/route");
const switchProfile = require("../../app/api/career-profiles/switch/route");

clientModule.exports = original;

const id = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ id }) };
function request(method: string, body?: object) {
  return new Request("http://localhost/api/career-profiles", {
    method,
    body: JSON.stringify(body),
  });
}

const routes = {
  list: () => profiles.GET(),
  active: () => active.GET(),
  detail: () => byId.GET(request("GET"), context),
  create: () => profiles.POST(request("POST", { name: "Test" })),
  update: () => byId.PATCH(request("PATCH", { name: "Test" }), context),
  switch: () => switchProfile.POST(request("POST", { id })),
};

for (const [name, run] of Object.entries(routes)) {
  test(`signed-out job search ${name} returns 401 before database access`, async t => {
    const from = t.mock.fn();
    t.mock.method(server, "createClient", async () => ({
      auth: { getUser: async () => ({ data: { user: null }, error: new AuthSessionMissingError() }) },
      from,
    }));
    const response = await run();
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { success: false, error: "Unauthorized" });
    assert.equal(from.mock.callCount(), 0);
  });
}

test("an auth service outage stays a server error", async t => {
  t.mock.method(server, "createClient", async () => ({
    auth: { getUser: async () => ({
      data: { user: null }, error: new AuthRetryableFetchError("Unavailable", 503),
    }) },
  }));
  assert.equal((await profiles.GET()).status, 500);
});

test("authenticated job search list stays scoped to the current user", async t => {
  const rows = [{ id, name: "Test" }];
  t.mock.method(server, "createClient", async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "owner" } }, error: null }) },
    from(table: string) {
      assert.equal(table, "career_profiles");
      return {
        select() { return this; },
        eq(key: string, value: string) {
          assert.deepEqual([key, value], ["user_id", "owner"]);
          return this;
        },
        order: async () => ({ data: rows, error: null }),
      };
    },
  }));
  const response = await profiles.GET();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, data: rows });
});
