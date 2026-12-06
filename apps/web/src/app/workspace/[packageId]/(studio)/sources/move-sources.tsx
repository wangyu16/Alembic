"use client";

import { useActionState } from "react";
import { SubmitButton } from "../../../submit-button";
import { moveMySourcesAction, type MoveSourcesState } from "./actions";

const KIND = { file: "File", link: "Link", "book-description": "Book" } as const;

/**
 * The one step that moves a person's old sources to Private → Files (UI-1: "Moving…" at once, not twice; UI-3: what
 * happened says itself under the button, and what is left stays listed, each still to download or open).
 */
export function MoveSources({ packageId, filesHref, items }: {
  packageId: string; filesHref: string;
  items: Array<{ id: string; title: string; kind: "file" | "link" | "book-description"; href: string | null }>;
}) {
  const [state, action] = useActionState<MoveSourcesState, FormData>(moveMySourcesAction, {});
  return (
    <section className="panel mt-5 p-4 text-sm" data-testid="move-sources">
      <p>You still have {items.length === 1 ? "1 entry" : `${items.length} entries`} on the old list. One step moves them: files into the folder “Sources” in Private → Files, links and books onto one private page, “Links and books”.</p>
      <form action={action} className="mt-3">
        <input type="hidden" name="packageId" value={packageId} />
        <SubmitButton className="btn btn-primary btn-sm" pending="Moving…">Move my sources to Private → Files</SubmitButton>
      </form>
      {state.message ? (
        <p key={state.at} className={`mt-2 ${state.ok ? "text-ok" : "text-warn"}`} role="status" data-testid="move-sources-outcome">
          {state.message} {state.ok ? <a className="underline" href={filesHref}>Open Private → Files</a> : null}
        </p>
      ) : null}
      <ul className="mt-3 divide-y divide-edge-soft" data-testid="old-sources">
        {items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-2 py-1.5">
            <span className="text-xs text-muted">{KIND[i.kind]}</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{i.title}</span>
            {i.href ? <a className="btn btn-ghost btn-sm" href={i.href} target={i.kind === "link" ? "_blank" : undefined} rel={i.kind === "link" ? "noreferrer" : undefined}>{i.kind === "file" ? "Download" : "Open"}</a> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
