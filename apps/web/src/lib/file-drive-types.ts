/**
 * What the file drive's client and server say to each other (docs/specs/v3/file-drive-v3.md). Plain data only: the
 * client never decides a place, a path or a permission; the server plans every change again at the course's newest
 * version (`lib/file-drive-server.ts`).
 */
import type { DriveItem, DriveVisibility } from "@alembic/package-contract";

export type { DriveItem };

export type DriveOp =
  | { op: "move"; place: string; items: DriveItem[]; to: { place: string; folder: string }; confirmed?: boolean }
  | { op: "rename"; place: string; item: DriveItem; name: string }
  | { op: "delete"; place: string; items: DriveItem[]; /** Only ask whether it may be deleted (before the confirm dialog): nothing is queued. */ check?: boolean };

export interface DriveResult {
  ok: boolean;
  /** What happened, in plain words (UI-3: said next to the selection bar). */
  message: string;
  /** Queued and still on its way: the list follows in a few seconds (UI-4). */
  pending?: boolean;
  /** The queued change (while `pending`): the page watches it land, then reads the course again. */
  syncId?: string;
  /** What to say once it has landed (while `pending`). */
  done?: string;
  /** A move between Private and a public place asks first (D6): the question; sending it again with `confirmed` does it. */
  ask?: { title: string; lines: string[]; confirm: string; /** The way out, it/them right ("Keep it where it is"). */ keep?: string };
}

/** One file as the drive lists it. */
export interface DriveEntry {
  path: string;
  sha: string;
  size: number | null;
  /** When it was added (the upload's own record), if known. */
  at: string | null;
  /** Its download address. */
  href: string;
  /** A picture's preview address (Pictures & media only; never a private file, PF.6). */
  thumb?: string | null;
  /** Words the filter also matches (a picture's description). */
  words?: string;
  /** Its versions (History). */
  history?: string;
  /** Moved or renamed here: its versions from before (History of its old place), if known. */
  before?: string | null;
  /** What `before` was: a move to another folder, or a rename in its folder ("Before the move" / "Before the rename"). */
  beforeWhat?: "move" | "rename";
  /** A short note under its name (e.g. "On 2 pages"). */
  note?: string;
  /**
   * The pages that show or link to it, when the place knows (Pictures & media): a delete is refused at once, naming
   * them, before the confirm dialog (D5). Unknown (undefined): the server checks before the dialog.
   */
  usedBy?: string[];
}

/** A place as the drive shows it, and as a target of Move to… */
export interface DrivePlaceView {
  key: string;
  label: string;
  visibility: DriveVisibility;
  root: string;
  /** Folders are the place's own (This semester's items): never made, renamed, moved or deleted here. */
  fixed: boolean;
  /** Its folders (full paths), with the label to show (an item's title), in order. */
  folders: Array<{ path: string; label: string }>;
  maxDepth: number;
  /**
   * As a target of Move to… from another place: why it would refuse each file of the place moved from (path → the
   * reason, the server's own words; files it takes aren't listed), so the dialog never offers what then refuses (D2).
   */
  refusals?: Record<string, string>;
}
