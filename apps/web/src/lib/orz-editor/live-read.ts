/**
 * Reading a version of an open page that came in live (doc-editor's Realtime listener), so the editor and a form drawn
 * from it never stay on an older text without knowing (This semester two-tab check, 2026-12-08). Pure: the read, the
 * clock and "a newer one came meanwhile" are passed in.
 *
 * Before, a version whose text couldn't be read at once (the course's host busy, the commit just made and not yet
 * readable, a failed request) was dropped: "it arrives with the next one". With no next one, the editor kept the old
 * text for good (40–110 s seen), and a form change made from it was sent from the old version; on a page whose fields
 * share one block the course could not combine the two, and kept this person's whole page on top (the co-author's
 * value only in Needs you). Now the read is tried again for about half a minute, and while a version is known to be on
 * its way the form makes no change (`incoming`).
 */

/** Waits between tries of one version's read (about 30 s in all). */
export const LIVE_READ_DELAYS: readonly number[] = [1000, 2000, 4000, 8000, 15000];

/**
 * The version's text, read again after each delay while it can't be had just now (null, or a failed read); null when
 * it is never to be taken ("skip": an older commit than the editor's, not this version's text), once a newer version came
 * meanwhile (`superseded`: that one is read instead), or when every try failed.
 */
export async function readLive(
  read: () => Promise<{ text: string } | "skip" | null>,
  o: { sleep(ms: number): Promise<void>; superseded(): boolean; delays?: readonly number[] },
): Promise<string | null> {
  const delays = o.delays ?? LIVE_READ_DELAYS;
  for (let k = 0; ; k++) {
    if (o.superseded()) return null;
    const r = await read().catch(() => null);
    if (o.superseded() || r === "skip") return null;
    if (r !== null) return r.text;
    if (k >= delays.length) return null;
    await o.sleep(delays[k]!);
  }
}

/**
 * The order versions of an open page are taken in (2026-12-10, BV12 D2). Versions are announced in the order the course
 * recorded them, but taken when their text is in: our own save's version at once (its text is the one sent), another
 * person's after a read that can take seconds (and is tried again). An older version whose read came back after a newer
 * one was taken was put over it: after both changed, the tab whose text the course kept on top showed the other tab's
 * text, with "Your text is saved on top", and its next save put that text back. Now a version is taken only while no
 * version announced after it is in; one whose read was on its way while this tab's own save was learnt to be in the
 * course (adopted without a live update) is asked again, so the server's older-commit check sees that save's commit.
 */
export interface LiveTicket {
  /** Its place among the versions announced. */
  n: number;
  /** How many own saves had been adopted when it was asked for. */
  adoptions: number;
}

export class LiveOrder {
  private announced = 0;
  private shown = 0;
  private adoptions = 0;
  /** A version is announced (a live update, our own echo included): its ticket. */
  announce(): LiveTicket {
    return { n: ++this.announced, adoptions: this.adoptions };
  }
  /** The same version asked again (its place kept). */
  again(t: LiveTicket): LiveTicket {
    return { n: t.n, adoptions: this.adoptions };
  }
  /** Our own save is in the course, adopted from the save's answer (no live update of it taken). */
  adopted(): void {
    this.adoptions++;
  }
  /**
   * What to do with a version whose text is in: `drop` when a version announced after it is in already; `ask-again`
   * when an own save was adopted since it was asked for; else `take`.
   */
  verdict(t: LiveTicket): "take" | "drop" | "ask-again" {
    if (t.n < this.shown) return "drop";
    if (t.adoptions !== this.adoptions) return "ask-again";
    return "take";
  }
  /** The version is in (taken by the editor). */
  took(t: LiveTicket): void {
    if (t.n > this.shown) this.shown = t.n;
  }
}
