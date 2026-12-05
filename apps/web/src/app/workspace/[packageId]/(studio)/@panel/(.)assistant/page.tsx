import { AssistantView } from "../../assistant/view";
import { StudioPanel } from "../../studio-panel";

export const dynamic = "force-dynamic";

/** The assistant beside the page it was called from (opened from a course page; its own address shows the full page). */
export default async function AssistantPanel({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string; from?: string }> }) {
  const { packageId } = await params;
  const { m, from } = await searchParams;
  return (
    <StudioPanel packageId={packageId} tab="assistant" from={from ?? null}>
      <AssistantView packageId={packageId} message={m} panel from={from ?? null} />
    </StudioPanel>
  );
}
