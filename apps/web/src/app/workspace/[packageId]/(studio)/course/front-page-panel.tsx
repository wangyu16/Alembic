"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Monitor, Smartphone } from "lucide-react";
import { canonical, FRONT_BLOCKS, FRONT_TEMPLATES, type ChapterKind, type FrontBlock } from "@alembic/package-ops/front-page";
import type { FrontPagePreviewFacts } from "@/lib/front-page-facts";
import { renderFrontPagePreview, type PreviewResult } from "@/lib/front-page-preview";
import { SubmitButton } from "../../../submit-button";

/**
 * Course options → Front page (owner 2026-11-28; owner or deputy): the website's front page — a template (or the simple
 * list as before), its blocks switched on or off and put in order, the chapter list's kinds of page — with a live
 * preview drawn by orz-site from the course's real facts. A thin client: Save is the `setFrontPage` course operation,
 * the config the shared `frontPageSiteConfig`.
 */
export function FrontPagePanel({ initial, kinds, aboutReady, save, loadFacts, hint }: {
  initial: { template: string | null; blocks: FrontBlock[] };
  kinds: readonly ChapterKind[];
  /** The About page is completed or on the website (else its block says it shows once it is published). */
  aboutReady: boolean;
  save: (form: FormData) => Promise<void>;
  loadFacts: () => Promise<FrontPagePreviewFacts | null>;
  hint: string;
}) {
  const [template, setTemplate] = useState<string | null>(initial.template);
  const [blocks, setBlocks] = useState<FrontBlock[]>(initial.blocks);
  const choice = useMemo(() => ({ template, blocks }), [template, blocks]);
  const changed = canonical(choice) !== canonical(initial);
  const move = (k: number, by: -1 | 1) => setBlocks((bs) => {
    const j = k + by;
    if (j < 1 || j >= bs.length) return bs; // the title stays first
    const next = [...bs];
    [next[k], next[j]] = [next[j]!, next[k]!];
    return next;
  });
  const set = (id: string, patch: Partial<FrontBlock>) => setBlocks((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const shown = blocks.filter((b) => FRONT_BLOCKS.some((x) => x.id === b.id));
  const [status, setStatus] = useState("");

  return (
    <form action={save} className="mt-2" data-testid="front-page-form">
      <input type="hidden" name="frontPage" value={JSON.stringify(choice)} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <fieldset>
            <legend className="font-medium">Template</legend>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="front-templates">
              <TemplateChoice id={null} label="Default" blurb="The simple list, as now." checked={template === null} onPick={() => setTemplate(null)} />
              {FRONT_TEMPLATES.map((t) => (
                <TemplateChoice key={t.id} id={t.id} label={t.label} blurb={t.blurb} checked={template === t.id} onPick={() => setTemplate(t.id)} />
              ))}
            </div>
          </fieldset>
          <fieldset disabled={template === null} aria-describedby={template === null ? "front-blocks-off" : undefined}>
            <legend className="font-medium">Blocks</legend>
            <p className="text-muted" id="front-blocks-off">
              {template === null ? "Choose a template to arrange its blocks. The simple list shows the title, the description and the chapters." : "Top to bottom on the front page. Switch a block off to leave it out."}
            </p>
            <ol className={`mt-2 divide-y divide-edge-soft rounded-lg border border-edge-soft ${template === null ? "opacity-60" : ""}`} data-testid="front-blocks">
              {shown.map((b) => {
                const meta = FRONT_BLOCKS.find((x) => x.id === b.id)!;
                const k = blocks.indexOf(b);
                const fixed = b.id === "header";
                const on = fixed || b.on !== false;
                return (
                  <li key={b.id} className="grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-start gap-x-2 px-2 py-1.5 sm:gap-x-3 sm:px-3" data-testid={`front-block-${b.id}`}>
                    {fixed ? <span aria-hidden className="size-11" /> : (
                      <button type="button" role="switch" aria-checked={on} aria-labelledby={`fb-${b.id}`} aria-describedby={`fb-${b.id}-hint`}
                        onClick={() => set(b.id, { on: !on })}
                        className="inline-flex size-11 items-center justify-center rounded-full">
                        <span aria-hidden className={`relative inline-flex h-6 w-11 items-center rounded-full border border-edge transition-colors ${on ? "bg-accent" : "bg-elevated"}`}>
                          <span className={`inline-block size-4 rounded-full bg-canvas shadow transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
                        </span>
                      </button>
                    )}
                    <p className="min-w-0 pb-0.5 pt-3 leading-5">
                      <span id={`fb-${b.id}`} className="font-medium">{meta.label}</span>
                      {b.id === "about" && !aboutReady ? <span className="text-muted" data-testid="about-not-published"> (shown once the About page is published)</span> : null}
                    </p>
                    {fixed ? <span /> : (
                      <div className="flex shrink-0">
                        <button type="button" className="inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-ink disabled:opacity-30"
                          aria-label={`Move ${meta.label} up`} disabled={k <= 1}
                          onClick={() => { move(k, -1); setStatus(`${meta.label} moved up.`); }}><ChevronUp aria-hidden className="size-5" /></button>
                        <button type="button" className="inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-elevated hover:text-ink disabled:opacity-30"
                          aria-label={`Move ${meta.label} down`} disabled={k >= blocks.length - 1}
                          onClick={() => { move(k, 1); setStatus(`${meta.label} moved down.`); }}><ChevronDown aria-hidden className="size-5" /></button>
                      </div>
                    )}
                    {/* The words under it use the row's whole width (a phone has little room beside the buttons). */}
                    <div className="col-span-3 -mt-2 pb-1.5 pl-1 sm:col-span-2 sm:col-start-2 sm:pl-0">
                      <span id={`fb-${b.id}-hint`} className="block text-xs text-muted">{meta.hint}</span>
                      {b.id === "chapters" && kinds.length ? (
                        <fieldset className="mt-1.5" disabled={!on}>
                          <legend className="text-xs text-muted">Pages listed (a chapter’s title opens the first one ticked)</legend>
                          <div className="mt-0.5 flex flex-wrap gap-x-4">
                            {kinds.map((kd) => {
                              const list = b.kinds ?? [];
                              const ticked = list.includes(kd.id);
                              return (
                                <label key={kd.id} className="flex min-h-11 items-center gap-2 sm:min-h-8">
                                  <input type="checkbox" checked={ticked} disabled={ticked && list.length === 1}
                                    onChange={() => set(b.id, { kinds: kinds.map((x) => x.id).filter((id) => (id === kd.id ? !ticked : list.includes(id))) })} />
                                  {kd.label}
                                </label>
                              );
                            })}
                          </div>
                        </fieldset>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
            <p className="sr-only" role="status">{status}</p>
          </fieldset>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <SubmitButton className="btn btn-primary btn-sm min-h-11 sm:min-h-0" pending="Saving…" disabled={!changed}>Save front page</SubmitButton>
            <span className="text-xs text-muted" data-testid="front-page-hint">{changed ? hint : "No changes to save."}</span>
          </div>
        </div>
        <Preview choice={choice} loadFacts={loadFacts} />
      </div>
    </form>
  );
}

/** One template as a choice: a small schematic of its layout (the concept's), its name and a line about it. */
function TemplateChoice({ id, label, blurb, checked, onPick }: { id: string | null; label: string; blurb: string; checked: boolean; onPick: () => void }) {
  return (
    <label className={`flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border p-2 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${checked ? "border-accent bg-elevated" : "border-edge hover:border-accent"}`}
      data-testid={`front-template-${id ?? "default"}`}>
      <input type="radio" name="front-template" className="sr-only" checked={checked} onChange={onPick} />
      <Thumb id={id} />
      <span className="flex items-center gap-1.5 text-sm font-medium">
        <span aria-hidden className={`inline-block size-3 shrink-0 rounded-full border ${checked ? "border-accent bg-accent" : "border-edge"}`} />{label}
      </span>
      <span className="text-xs leading-snug text-muted">{blurb}</span>
    </label>
  );
}

/** A schematic of each template (classic, cards, sidebar, compact; the simple list), in the app's colours. */
function Thumb({ id }: { id: string | null }) {
  const ink = "var(--muted)";
  const acc = "var(--accent)";
  const soft = "var(--edge)";
  const bar = (x: number, y: number, w: number, h = 3, fill = ink, o = 0.55) => <rect x={x} y={y} width={w} height={h} rx={1} fill={fill} opacity={o} />;
  const body = (() => {
    switch (id) {
      case "classic": return (<>
        {bar(30, 7, 60, 5, ink, 0.9)}{bar(40, 15, 40, 2)}
        {bar(24, 22, 72, 4, acc, 0.35)}
        {[0, 1, 2, 3, 4, 5].map((k) => <g key={k}>{bar(24, 31 + k * 6, 4, 3, acc, 0.8)}{bar(31, 31 + k * 6, 38 - (k % 3) * 6, 3)}{bar(80, 31 + k * 6, 16, 3, acc, 0.45)}</g>)}
      </>);
      case "cards": return (<>
        {bar(10, 6, 50, 5, ink, 0.9)}{bar(10, 14, 30, 2)}
        <rect x={8} y={20} width={104} height={11} rx={2} fill={acc} opacity={0.18} />
        {[0, 1, 2, 3].map((k) => <rect key={k} x={11 + k * 25} y={22.5} width={22} height={6} rx={1.5} fill={acc} opacity={0.55} />)}
        {[0, 1, 2, 3, 4, 5].map((k) => <rect key={k} x={8 + (k % 3) * 35} y={35 + Math.floor(k / 3) * 21} width={32} height={18} rx={2} fill="none" stroke={soft} />)}
        {[0, 1, 2, 3, 4, 5].map((k) => bar(11 + (k % 3) * 35, 39 + Math.floor(k / 3) * 21, 20, 2.5, ink, 0.7))}
      </>);
      case "sidebar": return (<>
        <rect x={6} y={6} width={34} height={68} rx={2} fill={acc} opacity={0.1} />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((k) => bar(10, 10 + k * 7.5, 24 - (k % 3) * 4, 3, ink, 0.6))}
        {bar(46, 8, 50, 5, ink, 0.9)}{bar(46, 16, 30, 2)}
        {[0, 1, 2].map((k) => <rect key={k} x={46 + k * 23} y={23} width={20} height={14} rx={2} fill={acc} opacity={0.3} />)}
        {bar(46, 44, 64, 2.5)}{bar(46, 50, 58, 2.5)}{bar(46, 56, 62, 2.5)}{bar(46, 64, 40, 2.5)}
      </>);
      case "compact": return (<>
        {bar(8, 6, 44, 4, ink, 0.9)}{bar(58, 7, 30, 2)}
        {bar(8, 14, 104, 3, acc, 0.35)}
        {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => <g key={k}>
          <rect x={8} y={21 + k * 5.2} width={104} height={4.4} fill={k % 2 ? "transparent" : soft} opacity={0.4} />
          {bar(10, 22 + k * 5.2, 44 - (k % 4) * 5, 2.4, ink, 0.65)}{bar(70, 22 + k * 5.2, 12, 2.4, acc, 0.5)}{bar(90, 22 + k * 5.2, 12, 2.4, acc, 0.5)}
        </g>)}
      </>);
      default: return (<>
        {bar(10, 8, 54, 5, ink, 0.9)}{bar(10, 17, 90, 2)}{bar(10, 21, 74, 2)}
        {bar(10, 29, 26, 3.5, ink, 0.75)}
        {[0, 1, 2, 3, 4, 5].map((k) => <g key={k}>{bar(12, 37 + k * 6, 30 - (k % 3) * 5, 3, ink, 0.6)}{bar(50, 37 + k * 6, 14, 3, acc, 0.5)}{bar(67, 37 + k * 6, 10, 3, acc, 0.5)}</g>)}
      </>);
    }
  })();
  return (
    <svg viewBox="0 0 120 80" className="aspect-[3/2] w-full rounded border border-edge-soft bg-canvas" aria-hidden focusable="false">{body}</svg>
  );
}

const SIZES = { desktop: 1280, phone: 390 } as const;
const FRAME_H = 560;

/** The live preview: orz-site draws the front page in the browser; a desktop or phone width, scaled to fit. */
function Preview({ choice, loadFacts }: { choice: { template: string | null; blocks: FrontBlock[] }; loadFacts: () => Promise<FrontPagePreviewFacts | null> }) {
  const box = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [facts, setFacts] = useState<FrontPagePreviewFacts | null | "loading" | "failed">("loading");
  const [site, setSite] = useState<unknown>(null);
  const [result, setResult] = useState<PreviewResult | null>(null);
  // A phone's own width first on a phone (the page as students will mostly see it).
  const [size, setSize] = useState<keyof typeof SIZES>(() => (typeof window !== "undefined" && window.innerWidth < 640 ? "phone" : "desktop"));
  const [width, setWidth] = useState(0);

  // Read the facts and load orz-site only once the panel is in view (Course options stays in the page while closed).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); } });
    io.observe(el);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => { io.disconnect(); ro.disconnect(); };
  }, []);
  useEffect(() => {
    if (!visible) return;
    let gone = false;
    Promise.all([loadFacts(), import("orz-site")])
      .then(([f, s]) => { if (!gone) { setFacts(f ?? "failed"); setSite(s); } })
      .catch(() => { if (!gone) setFacts("failed"); });
    return () => { gone = true; };
  }, [visible, loadFacts]);
  useEffect(() => {
    if (!site || !facts || typeof facts === "string") return;
    let gone = false;
    const t = setTimeout(() => {
      renderFrontPagePreview(site as Parameters<typeof renderFrontPagePreview>[0], facts, choice)
        .then((r) => { if (!gone) setResult(r); })
        .catch((e: Error) => { if (!gone) setResult({ kind: "failed", message: e.message }); });
    }, 120);
    return () => { gone = true; clearTimeout(t); };
  }, [site, facts, choice]);

  const logical = SIZES[size];
  const scale = width ? Math.min(1, width / logical) : 1;
  return (
    <div className="min-w-0 lg:sticky lg:top-4 lg:self-start" data-testid="front-page-preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium" id="front-preview-h">Preview</p>
        <div className="inline-flex rounded-lg border border-edge p-0.5" role="group" aria-label="Preview width">
          {(["desktop", "phone"] as const).map((s) => {
            const Icon = s === "desktop" ? Monitor : Smartphone;
            return (
              <button key={s} type="button" aria-pressed={size === s} onClick={() => setSize(s)}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm sm:min-h-9 ${size === s ? "bg-elevated text-ink" : "text-muted hover:text-ink"}`}>
                <Icon aria-hidden className="size-4" />{s === "desktop" ? "Computer" : "Phone"}
              </button>
            );
          })}
        </div>
      </div>
      <div ref={box} className="mt-2 overflow-hidden rounded-lg border border-edge bg-canvas" style={{ height: FRAME_H }}>
        {result?.kind === "page" ? (
          <div className="flex h-full justify-center">
            <iframe title="Preview of the website's front page" srcDoc={result.html} sandbox="" tabIndex={-1}
              style={{ width: logical, height: FRAME_H / scale, transform: `scale(${scale})`, transformOrigin: "top center", border: 0, flex: "none" }} />
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted" role="status">
            {facts === "failed" ? "The preview can’t be shown right now. Your choice can still be saved."
              : result?.kind === "simple" ? "The simple list: the course title, its description, each chapter with links to its pages, and “Made with Alembic” at the end. Choose a template to see it here."
              : result?.kind === "failed" ? `The preview couldn’t be drawn (${result.message}). Publish falls back to the simple list if the website can’t use this front page.`
              : "Drawing the preview…"}
          </div>
        )}
      </div>
      <p className="mt-1 text-xs text-muted">Your course as your next Publish will put it up. Links work on the website.</p>
    </div>
  );
}
