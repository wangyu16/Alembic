import { StudioPanel } from "../../studio-panel";

/** The panel shows at once while its content is read. */
export default function Opening() {
  return <StudioPanel packageId="" tab="assistant" from={null} placeholder><p className="px-4 py-4 text-sm text-muted">Opening…</p></StudioPanel>;
}
