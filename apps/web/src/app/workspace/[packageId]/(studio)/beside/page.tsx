import { redirect } from "next/navigation";
import { docHref } from "@/lib/studio";

export const dynamic = "force-dynamic";

/** Its own address (a reload, a shared link): back to the page, with the related page beside it. */
export default async function BesidePage({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ from?: string; show?: string }> }) {
  const { packageId } = await params;
  const { from, show } = await searchParams;
  if (!from) redirect(`/workspace/${packageId}/course`);
  redirect(`${docHref(packageId, from)}${show ? `#panel=beside:${encodeURIComponent(show)}` : ""}`);
}
