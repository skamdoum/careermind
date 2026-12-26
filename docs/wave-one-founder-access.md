# CareerMind Wave 1 • Founder-assisted access

> Historical procedure. Use [Wave 1 Google sign-in](wave-one-google.md) for the current release. Keep public registration closed.

Use for five approved participants only. This replaces the self-signup steps in the enrollment guide for Wave 1. Keep registration disabled throughout, including during testing. No domain purchase, SMTP service or automated invitation is required. Existing accounts keep their usual sign-in.

## Before the first participant

- Keep Supabase signup disabled, the private creation hook enabled, automatic confirmation off and anonymous access off. Use an MFA-protected operator account. Never share an admin session, service key, screen recording or password.
- **Release gate:** the current Forgot password flow requests email before showing the code field. Do not use that path to obtain a manual code. Provide a direct “I have a code” entry on the login page that takes the registered email, code and new password straight to the existing recovery handler. It must skip email dispatch and never place codes in URLs, logs or analytics. Hide self-signup and automatic mail actions for this cohort. This change is pending.
- Rehearse the full flow below with one disposable internal account, with registration closed. Confirm an unlisted signup is denied, manual creation works, first sign-in creates the correct profile, code replay and wrong codes fail, and a second reset invalidates the old password. Check sign-out, no mail or AI activity, and remove the test invitation and account. Stop if any step fails. Prior tests used a different signup configuration.
- Use the existing personal mailbox for manual proof of address and a separately established private channel for a live call. No dedicated sender is required. If neither can be verified, defer access.

## First access • One person at a time

1. Obtain founder approval and consent. Assign one of W1-01 through W1-05. Record only the minimum contact details in a restricted password manager or encrypted roster outside Git. Establish the recovery contact through a channel already known to the founder.
2. During a private call initiated through that contact, manually send a fresh random challenge to the exact approved email from the founder’s existing mailbox. Have the participant read back only that challenge within ten minutes. Never ask them to relay a CareerMind code or password. A reply from a display name alone is insufficient. Discard the challenge.
3. Check the exact normalized address against Auth, internal/test accounts and the approved roster. Stop for conflicts, aliases, duplicates or a pre-existing account. Never overwrite an existing account. Use recovery only for an independently verified existing member.
4. In a trusted operator session, add only that address to the private invitation table for at most ten minutes using the parameterized insert in the rollout checklist. Never open public registration. Use Auth Admin createUser with the verified email, email_confirm true only after step 2, and a cryptographically random disposable password generated in memory and immediately discarded. Do not use Invite by email. Remove the temporary allowlist row even on failure. Verify the returned account ID and address and bind that ID to the private roster. If creation fails, check for an existing record before any further action.
5. Follow the code procedure below. The participant chooses their own password privately. Have them sign in at https://careermind-phi.vercel.app/login and confirm the expected empty workspace. Stop immediately if another person’s data appears. No AI action is needed.
6. Apply the separate reporting enrollment procedure only after successful sign-in and approval. Preserve internal accounts and previous external entries. Recheck the deployed membership before counting this participant. Schedule feedback at 48 hours and seven days.

## Issuing a code • First access and password recovery

1. For a reset, take the request privately. Give the same neutral acknowledgement whether or not an account exists. Call back through the original recorded contact and repeat the fresh mailbox challenge. Verify the original Auth ID and email together. Never use a new phone number, forwarded message, résumé facts or a proposed replacement email as proof.
2. Ask the participant to open the known CareerMind login page directly, select “I have a code” and enter the registered email. Pause screen sharing and recording. Do not send a sign-in link.
3. Only after verification, use the trusted server-side Auth Admin generateLink operation with type recovery and the exact matched address. Check the returned user ID before disclosure. Use only properties.email_otp. Never print the full response, store codes, share the action link or paste credentials into chat. Use a private operator display and read the eight digits once over the verified live call. Preserve leading zeroes. The founder can see a temporary credential, so participants must understand this trust requirement.
4. The participant enters the code within ten minutes and sets a unique password of at least 12 characters, preferably generated by a password manager. CareerMind verifies the code in an isolated session, updates the password and requests global sign-out. Have them sign in again. Existing access tokens may survive until expiry.
5. Record the outcome and time only. Notify the participant through the original contact after any reset. If the code expires, recheck identity before one replacement. Stop after two failed attempts or any unexpected sign-out warning. Investigate privately. Never ask for the new password or issue a shared fallback password.

## Exceptions and withdrawal

Lost mailbox or original contact, suspected impersonation, an unexpected account ID or an unsolicited reset means no code. Escalate privately to the founder. Never change the account email during recovery. On withdrawal, stop outreach and handle access suspension, reporting removal and any deletion request separately. Removing an invitation or reporting entry does not terminate access.

## Private tracking template

Copy this blank table into restricted storage. Never fill it in inside the repository. Keep addresses and Auth IDs in a separate restricted mapping. Do not retain challenges, codes, passwords, screenshots or résumé content.

| Reference | Consent | Identity checked | Sign-in confirmed | Reporting verified | 48-hour feedback | Day 7 feedback |
|---|---|---|---|---|---|---|
| W1-01 | | | | | | |
| W1-02 | | | | | | |
| W1-03 | | | | | | |
| W1-04 | | | | | | |
| W1-05 | | | | | | |

## Participant support wording

“During this private beta, I’ll help you set up or recover your account on a short private call. You’ll choose your own password. I’ll never ask for it or ask you to send me a CareerMind security code. If you receive an unexpected request, stop and contact me through the channel we already use.”
