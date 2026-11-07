import { redirect } from "next/navigation";
import { docHref } from "@/lib/studio";
import { NeedsYouView } from "./view";

export const dynamic = "force-dynamic";

export default async function NeedsYouPage({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ from?: string; m?: string }> }) {
  const { packageId } = await params;
  const { from, m } = await searchParams;
  // Its address with the page it was opened from (a reload, a shared link): back to that page, the panel beside it.
  if (from) redirect(`${docHref(packageId, from)}#panel=needs-you`);
  return <NeedsYouView packageId={packageId} message={m} />;
}
