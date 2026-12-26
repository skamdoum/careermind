import type { SupabaseClient } from "@supabase/supabase-js";

export function safeNext(raw: string | null) {
  if (!raw?.startsWith("/") || /[\\\x00-\x1f\x7f]/.test(raw) || raw.startsWith("//")) return "/dashboard";
  return raw;
}

type Auth = SupabaseClient["auth"];
export async function resetWithCode(auth: Pick<Auth, "verifyOtp" | "updateUser" | "signOut">,
  email: string, token: string, password: string) {
  const { data, error } = await auth.verifyOtp({ email, token, type: "recovery" });
  if (error || !data.session) return "invalid";
  let updated = false;
  try {
    if (data.session.user.email?.toLowerCase() !== email.toLowerCase()) return "invalid";
    const result = await auth.updateUser({ password });
    updated = !result.error && result.data.user?.id === data.session.user.id;
  } finally {
    // Global sign-out invalidates refresh tokens after a password change.
    const result = await auth.signOut({ scope: updated ? "global" : "local" }).catch(() => ({ error: true }));
    if (updated && result.error) return "logout-failed";
  }
  return updated ? "changed" : "rejected";
}
