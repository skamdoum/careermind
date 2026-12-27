import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { digest, enroll, trustedOrigin, validSecret, verifyInviteIdentity } from "@/lib/auth/invitation";
import { POST as ensureProfile } from "@/app/api/profile/ensure/route";

function reply(status: number, body: object = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const audience = process.env.WAVE_ONE_GOOGLE_CLIENT_ID;
  const key = process.env.WAVE_ONE_LINK_KEY;
  // Next may expose an internal loopback request URL behind a proxy.
  // Require both an approved browser origin and its exact Host.
  const origin = request.headers.get("origin") ?? "";
  if (process.env.NEXT_PUBLIC_WAVE_ONE_GOOGLE !== "true" || !audience || !validSecret(key) ||
      !trustedOrigin(origin, request.headers.get("host")) ||
      request.headers.get("content-type") !== "application/json" ||
      Number(request.headers.get("content-length")) > 12000) return reply(403);
  try {
    const reader = request.body?.getReader();
    if (!reader) return reply(400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 12000) { await reader.cancel(); return reply(413); }
      chunks.push(value);
    }
    const { token, credential } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!validSecret(token)) return reply(400);
    const jar = await cookies();
    const secure = origin.startsWith("https:");
    const name = secure ? "__Host-cm-invite" : "cm-invite";
    const options = { httpOnly: true, sameSite: "strict" as const, secure, path: "/" };
    const client = await createClient();
    const { data, error } = await client.auth.getSession();
    if (data.session || error) return reply(409);
    if (credential === undefined) {
      const challenge = randomBytes(32).toString("base64url");
      jar.set(name, challenge, { ...options, maxAge: 600 });
      return reply(200, { audience, nonce: digest(digest(challenge + token)) });
    }
    const challenge = jar.get(name)?.value;
    if (!validSecret(challenge) || typeof credential !== "string" || credential.length > 8192)
      return reply(403);
    jar.set(name, "", { ...options, maxAge: 0 });
    const nonce = digest(challenge + token);
    const identity = await verifyInviteIdentity(credential, audience, nonce);
    return reply(await enroll(client, identity, token, key, credential, nonce, ensureProfile));
  } catch {
    return reply(403);
  }
}
