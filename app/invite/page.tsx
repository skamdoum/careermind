import { notFound } from "next/navigation";
import { validSecret } from "@/lib/auth/invitation";
import Invite from "./invite";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default function Page() {
  if (process.env.NEXT_PUBLIC_WAVE_ONE_GOOGLE !== "true" ||
      !process.env.WAVE_ONE_GOOGLE_CLIENT_ID || !validSecret(process.env.WAVE_ONE_LINK_KEY)) notFound();
  return <Invite />;
}
