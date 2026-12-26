import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "cm-invites-"));
const env = { ...process.env, PGHOST: root, PGPORT: "55482", PGUSER: "postgres", PGDATABASE: "postgres", PGPASSWORD: "" };
let started = false;
function command(bin: string, args: string[], input?: string) {
  return spawnSync(bin, args, { env, input, encoding: "utf8", timeout: 30000 });
}
function sql(query: string, ok = true) {
  const r = command("psql", ["-X", "-q", "-w", "-At", "--set", "ON_ERROR_STOP=1"], query);
  if (ok) assert.equal(r.status, 0, r.error?.message ?? r.stderr);
  else assert.notEqual(r.status, 0);
  return r.stdout.trim();
}
before(() => {
  const init = command("initdb", ["-D", join(root, "data"), "-U", "postgres", "-A", "trust", "--no-locale"]);
  assert.equal(init.status, 0, init.error?.message ?? init.stderr);
  const boot = command("pg_ctl", ["-D", join(root, "data"), "-l", join(root, "log"), "-o", `-k ${root} -p 55482 -h ''`, "-w", "start"]);
  assert.equal(boot.status, 0, boot.stderr); started = true;
  sql("create role anon; create role authenticated; create role service_role bypassrls; create role supabase_auth_admin; revoke usage on schema public from public;");
  sql(readFileSync("supabase/migrations/20261226000001_wave_one_registration.sql", "utf8"));
  sql(readFileSync("supabase/migrations/20261226000002_wave_one_private_hook.sql", "utf8"));
  sql("insert into beta_access.invited_emails values ('invite@example.test',now()+interval '1 day'),('expired@example.test',now()-interval '1 second')");
});
after(() => {
  if (started) command("pg_ctl", ["-D", join(root, "data"), "-m", "immediate", "-w", "stop"]);
  rmSync(root, { recursive: true, force: true });
});
const hook = "beta_access.wave_one_before_user_created";
function check(email: string | null, provider = "email", anonymous = false) {
  const event = { user: { email, is_anonymous: anonymous, app_metadata: { provider } } };
  return JSON.parse(sql(`set role supabase_auth_admin;select ${hook}('${JSON.stringify(event)}')`));
}
test("invitation allows only the exact normalized email", () => {
  assert.deepEqual(check(" Invite@EXAMPLE.test "), {});
  for (const address of [null, "", "invited@example.test", "invite+alias@example.test", "expired@example.test"])
    assert.equal(check(address).error.http_code, 403);
  assert.equal(check("invite@example.test", "google").error.http_code, 403);
  assert.equal(check("invite@example.test", "email", true).error.http_code, 403);
  assert.equal(sql(`set role supabase_auth_admin;select ${hook}('{}')->'error'->>'http_code'`), "403");
});
for (const role of ["anon", "authenticated", "service_role"]) {
  test(role + " cannot inspect or edit invitations or call the registration hook", () => {
    sql(`set role ${role}; select * from beta_access.invited_emails`, false);
    sql(`set role ${role}; delete from beta_access.invited_emails`, false);
    sql(`set role ${role}; select ${hook}('{}')`, false);
  });
}
test("hook role cannot grant itself invitations", () => {
  sql("set role supabase_auth_admin; insert into beta_access.invited_emails values ('extra@example.test',now())", false);
});

test("Wave 1 Google restriction, identity linking, expiry and founder access", () => {
  const uid = "11111111-1111-4111-8111-111111111111";
  sql(`create schema auth authorization supabase_auth_admin;
    set role supabase_auth_admin;
    create table auth.users(id uuid primary key, email text, raw_app_meta_data jsonb);
    create table auth.identities(user_id uuid,provider text,identity_data jsonb);
    insert into auth.users values ('${uid}','owner@example.test','{"provider":"email"}');
    insert into auth.identities values ('${uid}','google','{"email":"invite@example.test","email_verified":true}');`);
  sql(readFileSync("supabase/migrations/20261226000003_wave_one_google.sql", "utf8"));
  sql(`insert into beta_access.google_members select n, 'seat'||n||'@example.test',now()+interval '1 day' from generate_series(1,5) n;
      insert into beta_access.google_members values(0,'invite@example.test',now()+interval '1 hour')`);
  sql("insert into beta_access.google_members values(6,'extra@example.test',now()+interval '1 day')",false);
  for (const role of ["anon","authenticated","service_role"]) {
    sql(`set role ${role}; select * from beta_access.google_members`,false);
    sql(`set role ${role}; select beta_access.wave_one_access_token('{}')`,false);
  }
  for (let i=1;i<=5;i++) assert.deepEqual(check(`seat${i}@example.test`,"google"),{});
  assert.deepEqual(check("INVITE@example.test","google"),{});
  assert.equal(check("invite@example.test","email").error.http_code,403);
  assert.equal(check("invite@example.test","google",true).error.http_code,403);
  assert.equal(check("unknown@example.test","google").error.http_code,403);
  function token(method:string,email="invite@example.test", origin="oauth") {
    const event={user_id:uid,authentication_method:method,claims:{email,sub:uid,role:"authenticated",amr:[{method:origin}]}};
    return JSON.parse(sql(`set role supabase_auth_admin;select beta_access.wave_one_access_token('${JSON.stringify(event)}')`));
  }
  assert.equal(token("password","owner@example.test").error.http_code,403);
  sql(`insert into beta_access.password_members values ('${uid}')`);
  assert.equal(token("token_refresh","owner@example.test","oauth").error.http_code,403);
  assert.equal(token("password","owner@example.test").claims.role,"authenticated");
  assert.equal(token("token_refresh","owner@example.test","password").claims.role,"authenticated");
  assert.equal(token("oauth","owner@example.test").error.http_code,403);
  assert.equal(token("oauth").claims.role,"authenticated");
  assert.equal(token("token_refresh").claims.role,"authenticated");
  assert.equal(token("password").error.http_code,403);
  sql("update auth.identities set identity_data=identity_data||'{\"email_verified\":false}'");
  assert.equal(token("oauth").error.http_code,403);
  sql("update auth.identities set identity_data=identity_data||'{\"email_verified\":true}'; update beta_access.google_members set expires_at=now() where seat=0");
  assert.equal(token("token_refresh").error.http_code,403);
  assert.equal(check("invite@example.test","google").error.http_code,403);
});
