import { createClient } from "@/lib/supabase/server";
import { finishGoogle } from "@/lib/auth/google";
import { POST as ensureProfile } from "@/app/api/profile/ensure/route";

export async function GET(request: Request) {
  let ok = false;
  if (process.env.NEXT_PUBLIC_WAVE_ONE_GOOGLE === "true") {
    try {
      const { auth } = await createClient();
      ok = await finishGoogle(new URL(request.url).searchParams, auth, async () => (await ensureProfile()).ok);
    } catch { /* Invalid or expired PKCE state. */ }
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: ok ? "/dashboard/goals" : "/login?google=failed",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
