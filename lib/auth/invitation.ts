import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash, createHmac } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const validSecret = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

export function invitationProof(token: string, key: string) {
  if (!validSecret(token) || !validSecret(key)) throw Error("Invalid invitation configuration");
  return createHmac("sha256", key).update("wave-1:" + token).digest("hex");
}

export function trustedOrigin(origin: string | null, host: string | null) {
  if (!origin || !host || !origin.endsWith("//" + host)) return false;
  return origin === "https://careermind-phi.vercel.app" ||
    (process.env.VERCEL !== "1" && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin));
}

export async function verifyInviteIdentity(credential: string, audience: string, nonce: string,
  keys: JWTVerifyGetKey = googleKeys) {
  const { payload } = await jwtVerify(credential, keys, {
    algorithms: ["RS256"], audience, issuer: ["accounts.google.com", "https://accounts.google.com"],
    requiredClaims: ["exp", "iat", "sub"], maxTokenAge: "5m",
  });
  if (payload.aud !== audience || (payload.azp !== undefined && payload.azp !== audience) ||
      payload.nonce !== digest(nonce) || payload.email_verified !== true ||
      typeof payload.email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(payload.email) ||
      !payload.sub || !/^\d{1,64}$/.test(payload.sub)) throw Error("Identity verification failed");
  return { address: payload.email.toLowerCase(), subject: payload.sub };
}

export async function enroll(client: SupabaseClient, identity: { address: string; subject: string },
  token: string, key: string, credential: string, nonce: string, ensureProfile: () => Promise<Response>) {
  const claim = await client.rpc("claim_wave_one_link", {
    proof: invitationProof(token, key), ...identity,
  });
  if (claim.error || claim.data !== true) return 403;
  // After this point the seat belongs to this Google account. Recovery
  // always uses normal OAuth and never reassigns or replays the link.
  const login = await client.auth.signInWithIdToken({ provider: "google", token: credential, nonce });
  let ready = false;
  try {
    const user = login.data.user;
    if (login.error || !login.data.session || !user?.email_confirmed_at ||
        user.email?.toLowerCase() !== identity.address ||
        !user.identities?.some(i => i.provider === "google" && i.identity_data?.sub === identity.subject &&
          i.identity_data?.email_verified === true && i.identity_data?.email?.toLowerCase() === identity.address) ||
        !(await ensureProfile()).ok) {
      return 503;
    }
    ready = true;
    return 200;
  } finally {
    if (!ready && login.data.session) await client.auth.signOut({ scope: "local" });
  }
}
