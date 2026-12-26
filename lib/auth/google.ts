import type { SupabaseClient } from "@supabase/supabase-js";

export function googleOptions(origin: string) {
  return {
    provider: "google" as const,
    options: {
      redirectTo: new URL("/auth/callback", origin).href,
      queryParams: { prompt: "select_account" },
    },
  };
}

export async function startGoogle(
  auth: Pick<SupabaseClient["auth"], "getSession" | "signInWithOAuth">,
  origin: string,
) {
  // A session refresh clears the PKCE verifier. Finish restoring this
  // browser's session before starting a new OAuth exchange.
  const { error } = await auth.getSession();
  if (error) return { error };
  return auth.signInWithOAuth(googleOptions(origin));
}

// Supabase enforces membership before issuing tokens. Also reject an
// unexpected provider or mismatched identity before initializing a profile.
export async function finishGoogle(
  params: URLSearchParams,
  auth: Pick<SupabaseClient["auth"], "exchangeCodeForSession" | "signOut">,
  ensureProfile: () => Promise<boolean>,
) {
  const codes = params.getAll("code");
  if (params.has("error") || codes.length !== 1 || !codes[0]) return false;
  const { data, error } = await auth.exchangeCodeForSession(codes[0]);
  if (error || !data.session) return false;
  const user = data.session.user;
  try {
    if (user.email_confirmed_at && user.email && user.identities?.some(identity =>
      identity.provider === "google" && identity.identity_data?.email_verified === true &&
      identity.identity_data.email?.toLowerCase() === user.email?.toLowerCase()
    ) && await ensureProfile()) return true;
  } catch { /* Never include provider responses in errors or redirects. */ }
  await auth.signOut({ scope: "local" });
  return false;
}
