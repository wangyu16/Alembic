import { NeedsYouView } from "../../needs-you/view";
import { StudioPanel } from "../../studio-panel";

export const dynamic = "force-dynamic";

/** Needs you beside the page, in the assistant's place (workspace UI v3 §5). */
export default async function NeedsYouPanel({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ from?: string }> }) {
  const { packageId } = await params;
  const { from } = await searchParams;
  return (
    <StudioPanel packageId={packageId} tab="needs-you" from={from ?? null}>
      <NeedsYouView packageId={packageId} panel />
    </StudioPanel>
  );
}
