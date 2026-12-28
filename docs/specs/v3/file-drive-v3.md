# File drive (v3) — one way to keep files, in every place that holds them

**Status:** draft 3, 2026-12-10 (§5 "Polish": the second browser check); draft 2, 2026-12-10 (§5: fixes after the browser check); draft 1, 2026-12-10 (owner request 2026-12-10: "Private Files is like a mini cloud storage … essential
operations convenient … avoid complex operations, only needed ones; same in other places where users add multiple types
of files and organize them"). Built on `phase5/workspace-v3`; not deployed. No database migration. *(Note 2026-12-27: live on production since; the
lines above are as written.)*

Mechanism only (CLAUDE.md): a file is public or private by **where it is**; the drive never reads a file to decide
anything (the one exception, as for an upload: a file moved from Private into Pictures & media has its bytes checked as
the picture its name says, by the committer). Every change goes through the one write path (`enqueueSync` → committer).

## 1. Places

| Place | Root | Shown as | Folders | What it holds |
| --- | --- | --- | --- | --- |
| Private → Files | `private/files/` | **Private** | free, nested (≤ 6 deep) | any file (≤ "Largest private file", default 25 MB); pages Alembic edits are listed under Pages, not here (they move with their folder) |
| Pictures & media | the type's public asset place (`assets/`) | **Public** | free, nested (≤ 6 deep) | pictures (PNG, JPEG, GIF, WebP, SVG; ≤ 4 MB), each with its description (`.about.json`), which travels with it |
| Pictures of private pages | the type's private asset place (`private/instructor/figures/`) | **Private** | free, nested (≤ 6 deep) | as above; on the Pictures & media page, for people who may see Private |
| This semester → files | `current/<term>/files/` | **Public** | fixed: one folder per item (`files/<item id>/`), the item binding | the kinds the course-website add-on hands to students (≤ 10 MB) |

Each place says Public or Private on itself every time (V7, `UploadAreaLabel`).

## 2. Operations (the agreed list; nothing else)

- **Upload:** a button and dropping files from the computer onto the list (the folder open) or onto a folder; several
  at once; each with its own progress line; the size limit shown; a refusal is said per file, in words.
- **Folders:** New folder, open, a breadcrumb path to go up. A folder exists while a file is in it (the course keeps
  files, not folders): a **new empty folder is kept on this device** until a file goes into it, and says so. Term
  item folders are the items: they are made and named on This semester, never here.
- **Select:** a checkbox per row, select all, shift-click for a range; a selection bar with the count and the actions.
- **Move:** drag selected rows onto a folder or a breadcrumb (mouse); **Move to…** (a folder picker; keyboard and touch
  do everything with it, no drag needed).
- **Rename:** a file or a folder. A file's ending stays (its kind). A folder's rename moves its files.
- **Delete:** asks first; says the files can be brought back from History (they can: every version is kept).
- **Download:** one file; a selection as one zip, made on the server as it is sent (≤ 500 files, ≤ 200 MB).
- **Sort** (name, date, size) and a **filter** box (names, and a picture's description, across the whole place).
- The course type's file tasks (the **Assistant…** menu, e.g. "Use as a source") stay on each private file and folder.

## 3. Rules

- **D1. One change per operation.** A move, rename or delete of any number of files is ONE queued change, ONE commit,
  ONE History entry ("Moved 5 files to Exams / 2025", "Renamed the folder Exams to Tests (12 files)", "Deleted 3 files").
  Each file goes by the committer's move (`movedFrom` + the version seen, `baseBlob`): the same bytes at the new place,
  the old place removed, in one commit; a file changed meanwhile refuses the whole change.
- **D2. Kind.** A move keeps a file's ending. It keeps its kind, or — only between two kinds kept as they are (a
  private or term file and a picture), never text — the committer checks the bytes as the new kind, as an upload's
  (write-path-v3 §4, kind rule). A place takes only what it may hold (§1): anything else is refused before anything is
  queued, by name.
- **D3. Names.** A new name (rename, new folder): at most 120 characters; never `/`, `\`, `..`, a control or invisible
  character, a leading dot, or `: * ? " < > | %`. Compared without letter case. A name already taken in the folder:
  a **rename is refused** ("A file named … is already here"); a **move** gives the file "name (2)" and says so; a
  **folder** moved where a folder (or file) of that name is goes as "Week 1 (2)", said (never merged; 2026-12-10). A
  rename that leaves the ending out keeps it ("beta" → "beta.txt"); only another ending is refused.
- **D4. Folders.** Never moved into itself or one of its own folders; never deeper than 6 folders below the place;
  a folder and a file never share a name in one folder.
- **D5. Links follow.** A moved or renamed file that pages link to: the links in those pages are rewritten in the same
  change (the page move's link rewrite, `retargetLinks`), and a moved page's own links too. Refused, naming the pages,
  when a page using it can't be changed by this person. **Delete** of a file a page uses is refused, naming the pages
  (take it out of the page first), as Pictures & media's remove always was.
- **D6. Between Private and a public place** (Private → Files ↔ Pictures & media, ↔ This semester's item folders):
  only through **Move to…**, never by dragging. It asks first and names what becomes public ("Anyone can download
  these from your course's public GitHub repository once it is published") or private. Out of Private: the owner or
  deputy (V5; the Publish dialog marks them "came out of Private" by the same move record). Into Private: a file a
  **public page uses is refused**, naming the pages (V6: never silently private).
- **D7. Bounds.** ≤ 500 files per operation (a folder counts its files); ≤ 6 folder levels; names ≤ 120 characters;
  zip ≤ 500 files and ≤ 200 MB. The write path takes up to 1000 entries in one change when all but 50 of them carry no
  bytes (moves and deletes: `MAX_SYNC_TREE_ENTRIES`), so a 500-file move is one change.
- **D8. Sources.** A folder named as a source covers its subfolders (as Coursewerk's register reads it: every file
  under it, any depth); `filesScopePath` takes a nested folder. Alembic never writes the register: moving or renaming
  a source says that it will show as missing until it is named again.
- **D9. Every control answers at once** (UI-1…4): each action shows its busy words at once and can't run twice; the
  outcome is said next to the selection bar; the list follows without a reload (and refreshes until a queued change
  lands).

## 4. As built

Pure: `packages/package-contract/src/file-drive.ts` (names, folders, move/rename/delete plans; `file-drive.test.ts`
incl. adversarial). Committer: the kind rule's byte check (`course-committer.ts`), the tree-entry bound
(`sync-entry.ts`). Web: `lib/file-drive-server.ts` (places, the plan at the course's newest version, links, the one
queued change), `(studio)/drive-actions.ts`, `/api/drive/<course>/file/…` and `/api/drive/<course>/zip`,
`components/file-drive/` (the client), used by Private → Files, Pictures & media and This semester.

## 5. Fixes after the browser check (2026-12-10, of `25153169` on testing)

- **Drop target.** The target is the element under the pointer at the drop (`data-drop`; `dropTargetOf`), never a
  highlight left from before; empty folders (kept on this device) take drops; a file row is no target for rows (nothing
  moves). Dragging never changes the selection (the bar appearing pushed the list under the pointer: the root cause).
- **Deleted files** come from the course's own delete rows (`deletesOfRow`, `deletedList`): a move or rename is never a
  deletion (its old place goes by `movedFrom`; a compacted row's result says so); a folder's delete lists each file; a
  file whose bytes are in the course under another name is not listed, and History's Restore of a removed file refuses
  then. Never the upload ledger's old paths.
- **Bring them back.** History's line of a drive delete offers "Bring them back" ("Bring it back"): every file it
  deleted, back in its folder, as ONE restore change (`bringBack`, `planDriveBringBack`): each blob from the commit before
  the delete (`restoreOf`); **a name taken now gets "name (2)"**, said (the committer's `restoreFrom`, allowed only in the
  same folder with the same ending, so never across Private and public); a file already in the course under another name
  is left as it is, said; a picture's description comes back beside it. Who may: whoever may add files there.
- **Upload names** are checked against the folder as it is now: the tree as the changes still on their way leave it
  (`queued-paths`), never the ledger's paths of the last hour (a file moved away kept its name taken).
- **New files appear when they land.** A file sent is listed at once as "Adding…"; the drive watches its queue row
  (`use-landing.ts`: status only, the columns members may read) and reads the page once when it lands. The same for a
  change that answers pending, and for Replace.
- **Rename.** The refusal's reason is the committer's (`result.reason`), said in words (`plainRefusal`). An operation
  waits (≤ 12 s) for earlier file changes of the course still on their way before it plans (planning around them was
  the intermittent refusal). The action no longer calls `revalidatePath` (it re-rendered the whole section page inside
  the answer); the drive refreshes after the change lands. Measured by calls in `file-drive-server.test.ts`.
- **Messages.** A rename's refusal is said in its dialog only and cleared on every dialog's opening and closing; the
  outcome line clears on a folder change; an upload's line goes once its file is listed (a failure has Dismiss).
- **Address.** The open folder is `?folder=…` (Pictures of private pages: `?private-folder=…`): a reload keeps it; each
  folder opened is a browser step (Back goes up; a deep link builds its parents' steps); never outside the place.
- **Move to…** opens with nothing chosen; "Move here" waits for a choice. Focus returns to the control that opened a
  dialog (or the list, when that control is gone).
- **Delete** a page uses is refused before the confirm dialog: Pictures & media from its usage at once; other places by
  asking the server first (`check: true`; nothing is queued).
- **Words.** "1 file here"; "links updated" once; "Will become public:" / "Will become private:" with it/them right; an
  item folder without files says "no files yet"; History names files exactly as they are (`namePaths` re-names only
  `.md` pages, never inside “…”); a file's History goes "Back to the files" and says "the current version". The sort is
  kept per place on the device. File links are at least 24 px tall.
- **Polish (second check, of `c2e4d9eb`).** A folder moved on its own is named as the folder ("Moved the folder “Week 1”
  to … as “Week 1 (2)” (3 files)"). Success is said only once the list shows it: the busy words stay until the page's
  next reading of the files (≤ 10 s). Folders by their real path ("to Week 2 / Week 1", "from Week 2"), the place named
  only for its root or between places; an item folder by its item's title. The outcome line clears on the next action
  (upload, selection, folder); an upload's line shows in its own folder only; a new folder's hint goes once a file is in
  it. Move to… shows each destination that would refuse disabled, with the reason (the place's own rule, per file, from
  the server; the term's root; folders into items; too deep). Focus returns to the opening button (waited for while it is
  busy; once gone, the selection bar). Rename's obvious refusals are said as typed (the server checks again). "Before the
  rename" for a rename, "Before the move" for a move; Versions on its own row, ≥ 24 px (44 with a finger). Bring them
  back says where a file left out is now ("in the course again", "as “…”"), never guesses "moved or renamed".

## 6. Deliberately left out

Copy/duplicate; merging folders; undo other than History; trash separate from History; sharing links; previews of
private files (never shown in the browser, PF.6); version-by-version views inside the drive (History has them); empty
folders kept in the course (no marker files: a folder is where files are); nested folders inside a term item (the item
binding is one folder); dragging between Private and a public place; drag on touch (Move to… instead); uploading
whole folders from the computer (choose the files inside).
