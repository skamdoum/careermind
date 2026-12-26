// Wave 1 has no isolated hosted staging backend. Never build a preview with
// inherited production credentials, even if access to its URL is protected.
export function assertEnvironment(env: NodeJS.ProcessEnv | Record<string, string | undefined>) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const production = "https://pajpopmtkslwmfqzifoy.supabase.co";
  if (env.VERCEL_ENV === "production" && env.VERCEL === "1") {
    if (!url || new URL(url).origin !== production)
      throw new Error("Unexpected production Supabase project.");
    return;
  }
  if (env.VERCEL === "1" || env.VERCEL_ENV === "preview" || env.VERCEL_TARGET_ENV === "preview")
    throw new Error("Hosted previews are paused until isolated credentials are available.");
  if (url && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname))
    throw new Error("Local CareerMind requires a loopback Supabase URL. Use the isolated local stack.");
}
