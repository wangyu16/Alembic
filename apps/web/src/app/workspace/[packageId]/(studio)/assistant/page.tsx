import { redirect } from "next/navigation";
import { docHref } from "@/lib/studio";
import { AssistantView } from "./view";

export const dynamic = "force-dynamic";

export default async function AssistantPage({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; from?: string; c?: string }> }) {
  const { packageId } = await params;
  const { m, from, c } = await searchParams;
  // Its address with the page it was opened from (a reload, a shared link): back to that page, the panel beside it.
  if (from && !m) redirect(`${docHref(packageId, from)}#panel=assistant`);
  return <AssistantView packageId={packageId} message={m} from={from ?? null} open={c ?? null} />;
}
