import { getRenderTheme } from "@/lib/theme";
import { formatExample, type FormatExampleId } from "./format-examples";
import { ResultFrame } from "./result-frame";

const paneHead = "border-b border-edge px-3 py-1.5 text-xs font-medium tracking-wide text-faint";

/** A first height for a live result before its page reports its own: about one line per source line. */
const estimate = (source: string) => 28 + source.split("\n").length * 26;

/**
 * One example on the Writing formats page: what you type, and beside it (below
 * it on a phone) what readers see. Slides put their pictures under the text.
 */
export async function FormatExample({ id, label }: { id: FormatExampleId; label?: string }) {
  const example = formatExample(id)!;
  const look = await getRenderTheme();
  const wide = Boolean(example.slides);

  const typed = (
    <div className="flex min-w-0 flex-col rounded-lg border border-edge bg-surface">
      <div className={paneHead}>You type</div>
      <pre className="whitespace-pre-wrap px-4 py-3 [overflow-wrap:anywhere] font-mono text-[0.85rem] leading-relaxed text-ink">{example.source}</pre>
    </div>
  );

  let seen: React.ReactNode;
  if (example.slides) {
    seen = (
      <div className="grid gap-3 p-3 sm:grid-cols-3">
        {example.slides.map((s) => (
          // Static pictures of the real slides: a plain img keeps them as they are.
          // eslint-disable-next-line @next/next/no-img-element
          <img key={s.src} src={s.src} alt={s.alt} width={s.width} height={s.height} loading="lazy" decoding="async" className="h-auto w-full rounded border border-edge" />
        ))}
      </div>
    );
  } else if (example.picture) {
    const p = example.picture;
    seen = (
      <div className="flex flex-1 items-center justify-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.dark.src} alt={p.alt} width={p.dark.width / 2} height={p.dark.height / 2} loading="lazy" decoding="async" className="block h-auto w-full max-w-[360px] [html[data-theme=light]_&]:hidden" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.light.src} alt={p.alt} width={p.light.width / 2} height={p.light.height / 2} loading="lazy" decoding="async" className="hidden h-auto w-full max-w-[360px] [html[data-theme=light]_&]:block" />
      </div>
    );
  } else {
    seen = <ResultFrame id={example.id} title={label ? `Result: ${label}` : "Result of the example"} look={look} estimate={estimate(example.source)} />;
  }

  const result = (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-edge bg-surface" data-testid="format-result">
      <div className={paneHead}>Readers see</div>
      {seen}
    </div>
  );

  return (
    <figure className="flex flex-col gap-1.5" data-example={example.id}>
      {label && <figcaption className="text-sm text-faint">{label}</figcaption>}
      <div className={wide ? "flex flex-col gap-2" : "grid gap-2 md:grid-cols-2"}>
        {typed}
        {result}
      </div>
    </figure>
  );
}
