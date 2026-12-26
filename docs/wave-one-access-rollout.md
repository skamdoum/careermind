# Wave 1 access rollout

> Historical procedure. Use [Wave 1 Google sign-in](wave-one-google.md) for the current release. Keep public registration closed.

Production deployed December 26, 2026. Both migrations applied. Signup is closed pending SMTP and mailbox testing. The hook runs in beta_access because the hosted Auth role lacks USAGE on public. Use an operator-controlled mailbox for acceptance and keep participant addresses, codes, keys and account IDs out of Git and logs.

## Before activation

1. Confirm the reviewed SHA, rollback deployment, hosted backup and working founder sign-in. Export current Auth settings securely. Review existing users privately for unexpected accounts and addresses claimed while auto-confirm was enabled. Resolve each collision before opening registration. The creation hook does not revoke existing users or require them to reverify.
2. Pause public signup while making changes. Keep password sign-in for existing accounts. Disable anonymous, phone and third-party signup paths. Confirm existing email/password login works. Do not enable signups without a working hook.
3. Retain deployment protection. Restrict Supabase URL, publishable key, service credential and OpenAI key to Production in Vercel. Pause preview builds at the project level. Review and retire old previews and stale branch aliases containing the old environment. Check developer env copies, coordinate credential rotation for any untrusted exposure, and verify production after rotation. Editing env scopes alone leaves old deployments intact. Enable automatic Vercel system variables. New preview builds intentionally fail until staging exists. Use only local Supabase and dummy AI keys for local work. Never pull production credentials into development.
4. Compare migration history and dry-run 20261226000001_wave_one_registration.sql followed by 20261226000002_wave_one_private_hook.sql. Expected SHA-256 for the second migration is 652468977bd9115cf5ca13650081910d61b0ee49a5e0a901ed3414dec8c1ba03. The first is f35d903afe569b6cbbef29432d1c0316273b2538b266230d0876cb498606d38e. Stop on drift or additional migrations. Apply only after rollout approval. Check RLS, no browser or service-role access, and Auth admin read and execute rights. Keep beta_access outside exposed API schemas.
5. Activate the Postgres Before User Created hook beta_access.wave_one_before_user_created. Keep the list empty except for an approved operator address during acceptance. Use a privileged parameterized query with a short expiration. No email is sent by this insert.

```sql
insert into beta_access.invited_emails (email, expires_at)
values (lower(btrim($1)), now() + interval '7 days')
on conflict (email) do update set expires_at = excluded.expires_at;
```

## Authentication

- Set Site URL to https://careermind-phi.vercel.app and restrict redirects to the exact production login path https://careermind-phi.vercel.app/login. Remove local and wildcard preview redirects from production.
- Enable Confirm Email and secure email change. Set minimum password length to 12. Keep OTP throttling enabled. Use an 8-digit code with a 10-minute expiry. Configure custom SMTP using a verified sender and dedicated credential. Check SPF, DKIM, delivery limits and bounce handling. Keep the scorecard credential separate.
- Replace confirmation and recovery links with one-time codes in the respective Supabase templates. Never place codes in subject lines or analytics. Disable click tracking. Test both messages.

**Confirm signup** — Verify your CareerMind email

```html
<p>Enter this code on the CareerMind verification screen to confirm your email.</p>
<p><strong>{{ .Token }}</strong></p>
<p>It expires in 10 minutes. Never share it. If you did not request it, ignore this message.</p>
```

**Reset password** — Reset your CareerMind password

```html
<p>Enter this code on the CareerMind password reset screen.</p>
<p><strong>{{ .Token }}</strong></p>
<p>It expires in 10 minutes. Never share it. If you didn’t request a reset, ignore this message.</p>
```

## Controlled acceptance and rollback

1. Deploy the reviewed build. Verify existing founder sign-in and sign-out. Check that no previous preview URL reaches the app and that production targets the expected project.
2. With the hook active, enable email registration. Confirm an unlisted synthetic address is denied directly by Auth with no account created. Verify invited operator signup, denial before verification, resend, wrong and expired codes, valid code, profile creation, reload and sign-out. Confirm code replay fails.
3. Test recovery with that mailbox, including wrong code, success, old password denied and new password accepted. Check that unrelated sessions cannot be changed. Global logout revokes refresh tokens, existing access tokens can last until expiry. Verify no AI operations or scorecard changes. Stop on any unexpected behavior.
4. Only after recipient approval, allowlist exact addresses privately. This list gates account creation. Expiry or deletion does not disable existing accounts or already-issued verification codes. Follow the separate reporting roster process after verified signup. Monitor Auth errors, SMTP bounces, unexpected users and usage daily.
5. On failure disable new signups first, keep the hook and verification on, retain production-only credentials, and restore the last known good app if needed. Keep registration closed until the UI and templates match. If removing the migration, detach the hook with signup disabled, preserve the restricted table, and drop only the hook function after verifying dependencies. Never reopen auto-confirm as a fallback.
