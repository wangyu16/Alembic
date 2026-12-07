import { redirect } from "next/navigation";
import { settingsTabOf } from "@/lib/course-sections";

export const dynamic = "force-dynamic";

/**
 * Settings is part of the course home now (owner 2026-12-06, "Settings joins the course name"): the old Settings page's
 * address, with its `?tab=` and `?m=`, goes on to `/course?tab=…` there. The Location has no hash on purpose: the
 * browser keeps the original one (`#front-page` …), and the course home opens that part's tab, or, with none, scrolls
 * Settings into view (course/legacy-redirect).
 */
export default async function OldSettingsPage({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; tab?: string }> }) {
  const { packageId } = await params;
  const { m, tab } = await searchParams;
  redirect(`/workspace/${packageId}/course?tab=${settingsTabOf(tab)}${m ? `&m=${encodeURIComponent(m)}` : ""}`);
}
