"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type GoogleButton = {
  initialize(options: { client_id: string; nonce: string; auto_select: false;
    callback: (response: { credential: string }) => void }): void;
  renderButton(target: HTMLElement, options: { text: string; size: string }): void;
};

async function send(token: string, credential?: string) {
  return fetch("/api/invite", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, credential }), cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
}

export default function Invite() {
  const button = useRef<HTMLDivElement>(null);
  const secret = useRef("");
  const [message, setMessage] = useState("Preparing Google sign-in…");
  useEffect(() => {
    const target = button.current;
    const token = secret.current || window.location.hash.slice(1);
    secret.current = token;
    window.history.replaceState(window.history.state, "", "/invite");
    let active = true;
    let submitted = false;
    const script = document.createElement("script");
    const fail = () => {
      if (active) setMessage("We couldn’t finish enrollment. If you already claimed your place, sign in below. Otherwise reopen your original invitation or contact the founder.");
    };
    async function start() {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
        setMessage("Open the full private link you received to join the beta.");
        return;
      }
      const response = await send(token);
      if (!active) return;
      if (response.status === 409) {
        setMessage("Please open your invitation in a private window to keep your current account separate.");
        return;
      }
      if (!response.ok) return fail();
      const { audience, nonce } = await response.json();
      if (!active) return;
      script.src = "https://accounts.google.com/gsi/client";
      script.onerror = fail;
      script.onload = () => {
        const google = (window as Window & { google?: { accounts: { id: GoogleButton } } }).google;
        if (!active || !button.current || !google) return fail();
        google.accounts.id.initialize({ client_id: audience, nonce, auto_select: false,
          async callback({ credential }) {
            if (!active || submitted || !credential) return;
            submitted = true;
            button.current?.replaceChildren();
            setMessage("Setting up your workspace…");
            try {
              const result = await send(token, credential);
              if (result.ok) window.location.replace("/dashboard/goals");
              else fail();
            } catch { fail(); }
          },
        });
        google.accounts.id.renderButton(button.current, { text: "continue_with", size: "large" });
        setMessage("");
      };
      document.head.appendChild(script);
    }
    void start().catch(fail);
    return () => { active = false; script.remove(); target?.replaceChildren(); };
  }, []);
  return <main className="mx-auto my-auto w-full max-w-md p-6">
    <p className="font-semibold">CareerMind · Private beta</p>
    <h1 className="mt-4 text-3xl font-semibold">You’re invited to CareerMind</h1>
    <p className="my-4">See how your experience fits a role, investigate gaps and decide what to work on next.</p>
    <p className="mb-5 text-sm">Choose the Google account you’ll use for this beta. Continuing claims your place for that account. Each invitation works once.</p>
    <div ref={button} />
    <p role="status" className="my-3 text-sm">{message}</p>
    <Link className="text-sm underline" href="/login">Already joined? Sign in</Link>
  </main>;
}
