# Wave 1 Google sign-in

Keep registration closed outside supervised, approved enrollment. The three migrations are already applied. Seat 0 is permanent founder access, superseding the original migration comment. Preserve the founder’s linked Google identity and existing password memberships. Never infer access from the reporting roster.

For the next production build, explicitly supply NEXT_PUBLIC_WAVE_ONE_GOOGLE=true at build time and runtime. The validated deployment used overrides. Verify the sign-in button and callback before promotion. Keep previews isolated.

## Configuration and rollout

1. Use Google project careermind-518918, external testing audience, basic sign-in scopes only. Google redirects to https://pajpopmtkslwmfqzifoy.supabase.co/auth/v1/callback. Keep nonce checks enabled. Supabase must allow the exact https://careermind-phi.vercel.app/auth/callback in addition to the login URL. No wildcard redirects.
2. Check the deployment and backups. Preserve an independent operator session to the Supabase dashboard and verify founder password sign-in. Review existing account collisions before enabling Google. Supabase can link identities with matching emails. Never authorize a participant against an existing private account without verifying ownership.
3. With signup disabled, dry-run and apply only 20261226000003_wave_one_google.sql after migrations 01 and 02. The existing Before User Created hook now permits only listed Google addresses. Confirm the hook URI is pg-functions://postgres/beta_access/wave_one_before_user_created.
4. Verify the founder UUID, password membership, verified Google identity and permanent seat 0. Keep seats 1–5 vacant until approved for a specific address. Never overwrite an occupied seat.
5. Enable the Custom Access Token hook pg-functions://postgres/beta_access/wave_one_access_token. With Google still off, verify a fresh founder password login, refresh and sign-out. Immediately disable the token hook if access fails. Existing access JWTs last until expiry. Keep dashboard access independent of app login.
6. Enable Google, deploy with NEXT_PUBLIC_WAVE_ONE_GOOGLE=true at build time, confirm public email signup is denied by the hook. Only after both hooks pass may the global signup switch allow creation through the Google allowlist. Never disable the registration hook while signups are enabled. No SMTP or verification code is needed for Google.
7. Validate in a separate browser session. Check approved Google sign-in, cancel, unapproved denial, first profile, returning login without duplicates, session refresh, sign-out, founder password access and unchanged usage. Do not initiate an analysis. Retire only the exact temporary participant seat using the procedure below. Keep synthetic activity separate from beta reports.
8. Enroll the five approved addresses privately, one per seat, with an explicit expiry. Confirm enrollment separately for reporting. Never place emails, OAuth secrets, tokens or codes in source, logs or URLs. No invitations are sent by database enrollment.

## Rollback

Close signup first. Disable Google, then the custom token hook if restoring legacy password login. Restore the previous app deployment and retain the private registration hook. Keep registration closed while reviewing any issued sessions. Review outstanding sessions and revoke affected refresh tokens before retiring a seat.

## First-time sign-in validation after owner linking

The following checks are for a separately approved supervised test. Preserve seat 0 throughout.

1. Get approval for one separate operator-controlled Google address that has never used CareerMind. Use a distinct Google account, not a plus alias or spelling variant of the owner. Confirm no matching Supabase user, identity, existing seat or reporting membership. Stop on any collision. Use a private browser profile with no CareerMind session. Never request passwords, codes or tokens.
2. Confirm the production build contains startGoogle, the Google provider and both private hooks are active, signup is initially closed, and seats 1–5 are empty. Record aggregate baselines for users, owner data, profiles, AI operations and telemetry. Check owner password and Google eligibility. Keep an independent operator session available for cleanup.
3. After explicit live approval, reserve only one vacant participant seat for the test address for ten minutes. Use an insert with no overwrite. Do not modify the owner seat or reporting roster. Confirm the hook accepts that exact address and denies an unlisted address and email signup. Never disable the hooks. If the global signup switch must allow OAuth creation, limit that window to the supervised attempt with the list enforced and an independent timed reclose. Confirm settings have propagated before clicking.
4. At https://careermind-phi.vercel.app/login click Continue with Google once and choose the separate account. Allow basic identity scopes only. Success requires reaching Career Goals on the first attempt with no retry, one successful code exchange, one new Auth ID, a verified Google identity, one profile and exactly one active default job search. Confirm the empty workspace, reload and check the same ID with no duplicate records. Do not run an analysis or open AI-generating workflows.
5. Close signup immediately after the first callback or on cancellation, error or timeout. Never retry in the same first-attempt test. Preserve only sanitized timestamps, response statuses and counts. Verify owner records and access are unchanged, no unexpected accounts appeared, and no AI operations or charges occurred.
6. Sign out the test account, revoke its sessions, remove only its exact temporary seat and verify signup remains closed. Verify that no test activity is classified as external beta. Keep the test account excluded from reporting until an approved cleanup. Do not delete existing data. Report any failure or unresolved cleanup before participant enrollment.
