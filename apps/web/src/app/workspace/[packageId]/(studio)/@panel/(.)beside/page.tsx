import { BesideView } from "../../beside/view";
import { StudioPanel } from "../../studio-panel";
import { pageName } from "@/lib/page-name";

export const dynamic = "force-dynamic";

/** A related page (its plan, its pair) beside the open one. */
export default async function BesidePanel({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ from?: string; show?: string }> }) {
  const { packageId } = await params;
  const { from, show } = await searchParams;
  return (
    <StudioPanel packageId={packageId} tab="beside" from={from ?? null} besideLabel={show ? pageName(show) : "Beside"} besidePath={show ?? null} wide>
      {from && show ? <BesideView packageId={packageId} from={from} show={show} /> : null}
    </StudioPanel>
  );
}
