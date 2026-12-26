"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useEffect, useState } from "react";
import ProfileSwitcher from "@/app/components/profile-switcher";

/**
 * Primary top bar. Single row, hairline bottom border, underlined
 * active tab. Reads as the header of the app rather than a widget
 * floating on the page.
 *
 * Run Analysis is intentionally NOT in primary nav — the V1 flow is
 * Goals → Target Role → Analyze. `/analyze` remains reachable as a
 * secondary link from the Goals page.
 */
export default function AppNavbar() {
  const pathname = usePathname();
  const supabase = createClient();
  const [userEmail, setUserEmail] = useState<string>("");

  useEffect(() => {
    async function loadUser() {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user?.email) {
        setUserEmail(user.email);
      } else if (user?.id) {
        setUserEmail(`${user.id.slice(0, 8)}...`);
      }
    }

    loadUser();
  }, [supabase]);

  async function handleSignOut() {
    await supabase.auth.signOut();
    window.location.href = "/login";
  }

  const isActive = (href: string) => {
    if (pathname === href) return true;
    // Special-case /dashboard: it's a prefix of every dashboard route,
    // so only exact-match it. Every other tab does the usual prefix
    // check so nested pages keep highlighting their parent tab.
    if (href === "/dashboard") return false;
    return pathname?.startsWith(href + "/") ?? false;
  };

  const tabClass = (href: string) =>
    "relative shrink-0 whitespace-nowrap py-3 text-[14px] lg:text-[15px] transition-colors " +
    (isActive(href)
      ? "text-white font-semibold lg:font-medium after:absolute after:left-0 after:right-0 after:bottom-0 after:h-[3px] after:bg-[#93C5FD]"
      : "font-medium text-[#DBEAFE] hover:text-white hover:underline");

  return (
    <nav className="border-b border-transparent lg:border-b-0 bg-text-primary">
      <div className="mx-auto max-w-[72rem] px-3 sm:px-6">
        <div className="flex h-14 lg:h-[68px] items-center gap-2 sm:gap-8">
          <Link
            href="/"
            className="text-[15px] lg:text-[18px] font-semibold tracking-[-0.01em] text-white"
          >
            Career<span className="text-[#93C5FD]">Mind</span>
          </Link>

          {/*
            Tab order follows the user-facing workflow: Goals (where
            you start) → Overview (rolled-up patterns) → Strategy →
            Action Plan → History. New users land on Goals via the
            login redirect; Overview only pays off once analyses exist.
          */}
          <div className="flex items-center gap-3 sm:gap-6 flex-1 min-w-0 overflow-x-auto">
            <Link
              href="/dashboard/goals"
              aria-current={isActive("/dashboard/goals") ? "page" : undefined}
              className={tabClass("/dashboard/goals")}
            >
              Goals
            </Link>
            <Link
              href="/dashboard"
              aria-current={isActive("/dashboard") ? "page" : undefined}
              className={tabClass("/dashboard")}
            >
              Overview
            </Link>
            <Link
              href="/dashboard/strategy-v2"
              aria-current={isActive("/dashboard/strategy-v2") ? "page" : undefined}
              className={tabClass("/dashboard/strategy-v2")}
            >
              Strategy
            </Link>
            <Link
              href="/dashboard/strategy"
              aria-current={isActive("/dashboard/strategy") ? "page" : undefined}
              className={tabClass("/dashboard/strategy")}
            >
              Action Plan
            </Link>
            <Link
              href="/dashboard/history"
              aria-current={isActive("/dashboard/history") ? "page" : undefined}
              className={tabClass("/dashboard/history")}
            >
              History
            </Link>
          </div>

          <div className="flex items-center gap-2 sm:gap-4 flex-shrink-0">
            {userEmail && <ProfileSwitcher userEmail={userEmail} />}
            <button
              type="button"
              onClick={handleSignOut}
              className="text-[13px] font-medium text-[#DBEAFE] hover:text-white hover:underline"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    </nav>
  );
}
