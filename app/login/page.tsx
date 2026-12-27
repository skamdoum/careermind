"use client";

import { Suspense, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { createClient, createRecoveryClient } from "@/lib/supabase/client";
import { startGoogle } from "@/lib/auth/google";
import { resetWithCode, safeNext } from "@/lib/auth/access";

const titles = {
  login: "Sign in", signup: "Create account", verify: "Verify email",
  forgot: "Send reset code", reset: "Set new password",
};
type Mode = keyof typeof titles;
const field = "w-full rounded-md border border-[color:var(--color-border-standard)] bg-[color:var(--color-surface)] px-3 py-2 text-sm";
const link = "text-sm underline underline-offset-4 disabled:opacity-50";

function LoginForm() {
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const google = process.env.NEXT_PUBLIC_WAVE_ONE_GOOGLE === "true";
  const [showPassword, setShowPassword] = useState(false);
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState(params.get("google") === "failed"
    ? "Google sign-in didn’t finish. Choose the account you used to join CareerMind." : "");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const code = mode === "verify" || mode === "reset";
  const newPassword = mode === "reset" || mode === "signup";

  function go(target: Mode, notice = "") {
    setMode(target);
    setMessage(notice);
  }

  async function googleSignIn() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const { error } = await startGoogle(createClient().auth, window.location.origin);
      if (error) setMessage("Google sign-in is unavailable. Please try again later.");
    } catch {
      setMessage("Couldn’t connect to Google. Please try again.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current) return;
    const form = new FormData(event.currentTarget);
    const address = email.trim();
    const password = String(form.get("password") ?? "");
    const token = String(form.get("token") ?? "").trim();
    if (newPassword && password !== form.get("repeat")) {
      setMessage("Passwords don’t match.");
      return;
    }
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      const { auth } = createClient();
      if (mode === "signup") {
        const { data, error } = await auth.signUp({ email: address, password });
        if (error?.code === "weak_password") return setMessage("Choose a stronger password.");
        if (error?.status === 429) return setMessage("Please wait before requesting another code.");
        if (data.session) {
          await auth.signOut({ scope: "local" });
          return setMessage("Email verification is unavailable. Contact CareerMind support.");
        }
        if (error && error.status !== 403 && error.code !== "user_already_exists")
          return setMessage("Registration is unavailable. Check your invitation or contact support.");
        return go("verify", "If you’re eligible, check your inbox for a confirmation code. Already registered? Sign in.");
      }
      if (mode === "forgot") {
        const { error } = await auth.resetPasswordForEmail(address);
        if (error?.status === 429) return setMessage("Please wait before requesting another code.");
        return go("reset", "If this address has an account, check your inbox for a reset code.");
      }
      if (mode === "reset") {
        const result = await resetWithCode(createRecoveryClient().auth, address, token, password);
        if (result === "invalid") return setMessage("Invalid or expired reset code. Check the code or request another.");
        if (result === "rejected") return go("forgot", "Password update failed. Request a new code and choose a different password.");
        return go("login", result === "changed" ? "Password updated. Sign in again." :
          "Password updated. We couldn’t confirm sign-out on other devices. Contact support.");
      }
      const { data, error } = mode === "verify"
        ? await auth.verifyOtp({ email: address, token, type: "signup" })
        : await auth.signInWithPassword({ email: address, password });
      if (error?.code === "email_not_confirmed") return go("verify", "Enter your confirmation code or request a new one.");
      if (error || !data.session) return setMessage(mode === "verify"
        ? "Invalid or expired confirmation code. Check the code or request another."
        : "Unable to sign in. Check your email and password.");
      const profile = await fetch("/api/profile/ensure", { method: "POST" });
      if (!profile.ok) return go("login", "We couldn’t load your profile. Please sign in again.");
      window.location.assign(next);
    } catch {
      setMessage("We couldn’t complete your request. Check your connection and try again.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function resend() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const { error } = await createClient().auth.resend({ type: "signup", email: email.trim() });
      setMessage(error?.status === 429 ? "Please wait before requesting another code." :
        "If verification is pending, check your inbox for a new code.");
    } catch {
      setMessage("Unable to request a code. Please try again later.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen bg-[color:var(--color-page)] flex items-center justify-center px-6 py-16">
      <div className="w-full max-w-sm space-y-5">
        <header className="text-center space-y-2">
          <div className="text-[15px] font-semibold">CareerMind</div>
          <h1 className="text-2xl font-semibold">{titles[mode]}</h1>
          <p className="text-sm text-[color:var(--color-text-secondary)]">
            {mode === "signup" ? "Wave 1 is by invitation. Use the email address we invited." :
              google && mode === "login" ? "Use the Google account you joined with. New here? Open your private invitation link first." :
              mode === "login" ? "Career decisions for Senior and Principal PMs." :
              code ? "Enter the one-time code sent to your email." : "Enter your account email to reset your password."}
          </p>
        </header>
        <p role="status" className="text-sm text-center">{message}</p>
        {google && mode === "login" && <>
          <button type="button" disabled={busy} onClick={googleSignIn}
            className="w-full rounded-md border border-[color:var(--color-border-standard)] bg-white px-4 py-3 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50">
            Continue with Google
          </button>
          <button type="button" disabled={busy} className={link + " block mx-auto"}
            aria-expanded={showPassword} onClick={() => setShowPassword(!showPassword)}>
            {showPassword ? "Hide password sign-in" : "Sign in with an existing password"}
          </button>
        </>}
        {(!google || showPassword || mode !== "login") && <form key={mode} onSubmit={submit}>
          <fieldset disabled={busy} className="space-y-3">
            <input className={field} name="email" type="email" aria-label="Email" placeholder="Email" required
              value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" readOnly={code} />
            {code && <input className={field} name="token" inputMode="numeric" autoComplete="one-time-code"
              pattern="[0-9]{6,10}" required aria-label="Email code" placeholder="Email code" />}
            {(mode === "login" || newPassword) && <input className={field} name="password" type="password" required
              minLength={newPassword ? 12 : undefined} aria-label="Password" placeholder={newPassword ? "Password (12+ characters)" : "Password"}
              autoComplete={newPassword ? "new-password" : "current-password"} />}
            {newPassword && <input className={field} name="repeat" type="password" required
              aria-label="Confirm password" placeholder="Confirm password" autoComplete="new-password" />}
            <button className="w-full rounded-md bg-[color:var(--color-accent-ink)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              {busy ? "Please wait…" : titles[mode]}
            </button>
          </fieldset>
        </form>}
        <div className="flex flex-wrap gap-4 justify-center">
          {!google && mode === "login" && <>
            <button disabled={busy} className={link} onClick={() => go("signup")}>Create account</button>
            <button disabled={busy} className={link} onClick={() => go("forgot")}>Forgot password?</button>
          </>}
          {mode === "verify" && <button disabled={busy} className={link} onClick={resend}>Resend code</button>}
          {mode === "reset" && <button disabled={busy} className={link} onClick={() => go("forgot")}>Request new code</button>}
          {mode !== "login" && <button disabled={busy} className={link} onClick={() => go("login")}>Back to sign in</button>}
        </div>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return <Suspense fallback={null}><LoginForm /></Suspense>;
}
