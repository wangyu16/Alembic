"use client";

import { useState } from "react";
import { SubmitButton } from "../../../submit-button";

export interface ThemeKind {
  id: string;
  label: string;
  /** Pages of this kind in the course now. */
  pages: number;
  /** Of them, marked completed. */
  completed: number;
  /** The course's theme for this kind, if one was applied. */
  current: string | null;
  themes: ReadonlyArray<{ id: string; name: string; swatch: string | null }>;
  fallback: string;
  apply: (form: FormData) => Promise<void>;
}

/**
 * The course's theme per kind of page (owner 2026-11-26): choose, see its swatch, Apply after a plain confirmation.
 * A thin client: what Apply does is the `applyTheme` course operation's.
 */
export function ThemeDefaults({ kinds, editReturnsToDraft }: { kinds: readonly ThemeKind[]; editReturnsToDraft: boolean }) {
  return (
    <ul className="mt-2 space-y-2" data-testid="theme-defaults">
      {/* Keyed by the theme in force: when an applied theme lands the row starts again from it (the choice was kept from
          the first render, so the list showed the old theme until a reload; owner 2026-12-05). */}
      {kinds.map((k) => <KindRow key={`${k.id}:${k.current ?? ""}`} k={k} editReturnsToDraft={editReturnsToDraft} />)}
    </ul>
  );
}

function KindRow({ k, editReturnsToDraft }: { k: ThemeKind; editReturnsToDraft: boolean }) {
  const [chosen, setChosen] = useState(k.current ?? k.fallback);
  const theme = k.themes.find((t) => t.id === chosen);
  const currentName = k.themes.find((t) => t.id === k.current)?.name ?? k.current;
  const label = k.label.toLowerCase();
  const confirmText = () => {
    const name = theme?.name ?? chosen;
    const every = k.pages
      ? `Every ${label} page (${k.pages === 1 ? "1 page" : `${k.pages} pages`}) will use “${name}”. Pages with their own theme change too.`
      : `There is no ${label} page yet.`;
    const drafts = editReturnsToDraft && k.completed ? " Completed pages that change become drafts again (set in Settings → Editing)." : "";
    return `${every}${drafts} New ${label} pages start with “${name}”.`;
  };
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <form action={k.apply} className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => { if (!window.confirm(confirmText())) e.preventDefault(); }}>
        <label className="min-w-36" htmlFor={`theme-${k.id}`}>
          {k.label} <span className="text-xs text-muted">({k.pages})</span>
        </label>
        <span aria-hidden className="size-4 shrink-0 rounded-full border border-edge-soft" style={{ background: theme?.swatch ?? "transparent" }} />
        <select id={`theme-${k.id}`} name="theme" value={chosen} onChange={(e) => setChosen(e.target.value)} className="input py-1">
          {k.themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <SubmitButton className="btn btn-ghost btn-sm" pending="Applying…">Apply to every page</SubmitButton>
      </form>
      <span className="text-xs text-muted">{k.current ? `Now: ${currentName}` : "Now: each page’s own"}</span>
    </li>
  );
}
