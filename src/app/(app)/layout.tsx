import { redirect } from "next/navigation";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { isDemoMode } from "@/lib/env";
import type { SessionInfo } from "@/lib/session";
import { AppProviders } from "@/components/providers/app-providers";
import { DemoAppRoot } from "@/components/demo/demo-app-root";

export const dynamic = "force-dynamic";

/**
 * Server gate for the signed-in app: validates the session with Supabase Auth
 * and routes invited / suspended / deactivated people away before rendering.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (isDemoMode()) return <DemoAppRoot>{children}</DemoAppRoot>;

  const supabase = await getSupabaseServerClient();
  // Verified JWT claims (see lib/supabase/middleware.ts): no extra round trip
  // to Supabase Auth when the project signs with asymmetric keys.
  const { data: auth } = await supabase.auth.getClaims();
  const userId = auth?.claims?.sub;
  if (!userId) redirect("/sign-in");

  // One round trip for all three, instead of two after each other.
  const [{ data: profile }, { data: roleRow }, { data: settings }] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", userId).maybeSingle(),
    supabase.from("user_roles").select("role").eq("user_id", userId).maybeSingle(),
    supabase.from("organization_settings").select("*").eq("id", true).maybeSingle(),
  ]);
  if (!profile || profile.employment_status !== "active") {
    redirect(profile?.employment_status === "invited" ? "/accept-invite" : "/account-disabled");
  }
  if (!settings) redirect("/account-disabled");

  const session: SessionInfo = {
    userId,
    email: typeof auth.claims.email === "string" ? auth.claims.email : "",
    profile,
    role: roleRow?.role ?? "employee",
    settings,
  };

  return <AppProviders session={session}>{children}</AppProviders>;
}
