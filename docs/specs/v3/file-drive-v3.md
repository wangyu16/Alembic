# File drive (v3) — one way to keep files, in every place that holds them

**Status:** draft 1, 2026-12-10 (owner request 2026-12-10: "Private Files is like a mini cloud storage … essential
operations convenient … avoid complex operations, only needed ones; same in other places where users add multiple types
of files and organize them"). Built on `phase5/workspace-v3`; not deployed. No database migration.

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
  ONE History entry ("Moved 5 files to Exams/2025", "Renamed the folder Exams to Tests (12 files)", "Deleted 3 files").
  Each file goes by the committer's move (`movedFrom` + the version seen, `baseBlob`): the same bytes at the new place,
  the old place removed, in one commit; a file changed meanwhile refuses the whole change.
- **D2. Kind.** A move keeps a file's ending. It keeps its kind, or — only between two kinds kept as they are (a
  private or term file and a picture), never text — the committer checks the bytes as the new kind, as an upload's
  (write-path-v3 §4, kind rule). A place takes only what it may hold (§1): anything else is refused before anything is
  queued, by name.
- **D3. Names.** A new name (rename, new folder): at most 120 characters; never `/`, `\`, `..`, a control or invisible
  character, a leading dot, or `: * ? " < > | %`. Compared without letter case. A name already taken in the folder:
  a **rename is refused** ("A file named … is already here"); a **move** gives the file "name (2)" and says so; a
  **folder** moved where a folder of that name is: refused (no merging).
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

## 5. Deliberately left out

Copy/duplicate; merging folders; undo other than History; trash separate from History; sharing links; previews of
private files (never shown in the browser, PF.6); version-by-version views inside the drive (History has them); empty
folders kept in the course (no marker files: a folder is where files are); nested folders inside a term item (the item
binding is one folder); dragging between Private and a public place; drag on touch (Move to… instead); uploading
whole folders from the computer (choose the files inside).
