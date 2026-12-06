/** The studio's theme row as in its More menu, with the real ThemeToggle and the real menu behaviour (G9 re-check). */
import { createRoot } from "react-dom/client";
import { ThemeToggle } from "../../src/components/theme-toggle";
import { usePopoverMenus } from "../../src/lib/popover-menus";

function Page() {
  usePopoverMenus();
  return (
    <details data-popover data-testid="studio-more">
      <summary>More</summary>
      <div>
        <a href="#x">A link</a>
        <div>Theme <span data-close className="contents"><ThemeToggle initial="light" /></span></div>
      </div>
    </details>
  );
}
createRoot(document.getElementById("root")!).render(<Page />);
