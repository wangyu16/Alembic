import { StudioPanel } from "../../studio-panel";
import { AssistantOpening } from "../../assistant/conversation/opening";

/** The panel shows at once while its content is read: the conversation last seen in this tab, or a skeleton (§22.5). */
export default function Opening() {
  return <StudioPanel packageId="" tab="assistant" from={null} placeholder><AssistantOpening /></StudioPanel>;
}
