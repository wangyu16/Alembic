"use client";
import { dateText } from "@/lib/course-time";
/**
 * The offline page's content (Door F stage 2): the kept course's outline and pages, the same editor with the same
 * device saving (so an edit here is an ordinary change kept on this device, sent when the connection is back), and
 * plain "offline" for what needs a connection.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Lock, MoreHorizontal, PanelLeft } from "lucide-react";
import { newDocId } from "@alembic/package-contract";
import { EmbeddedEditor } from "@/lib/orz-editor/embedded-editor";
import { kindOfPath } from "@/lib/orz-editor/kit";
import { sendSync } from "@/lib/device-save/send-sync";
import { IndexedDbSnapshotStore } from "@/lib/offline/snapshot-store";
import { CachePictureStore } from "@/lib/offline/pictures";
import { confirmPerson, noteKeptLanded, noteKeptVersion, offlineKeeper, sendOwnChanges, signingOut } from "@/lib/offline/browser";
import { formatBytes } from "@/lib/offline/policy";
import { arrivalNotice, keptOutline, offlineHref, openKept, pageLabel, type Opened } from "@/lib/offline/open";
import type { CourseSnapshot } from "@/lib/offline/policy";
import type { OutlineItem } from "@/lib/studio-outline";
import { keepingSessionUser, storedSessionUser } from "@/lib/offline/stored-session";
import { IndexedDbDraftStore, type DeviceDraft } from "@/lib/device-save/store";
import { homeCourses, homeLine, waitingByCourse, waitingWords } from "@/lib/offline/home";
import { SignOutButton, SignOutForm } from "@/components/sign-out-form";
import { StorageNote } from "@/components/storage-note";
import { ownLandedVersionAction, syncStatusAction } from "@/app/workspace/[packageId]/(studio)/doc/[...path]/actions";

/** What needs a connection (offline-v3.md): each says "offline" here. */
const NEEDS_CONNECTION = ["Assistant", "Needs you", "Publish", "Share", "History", "Sources", "People"];

type At = { c: string | null; p: string | null; warm: boolean; n?: string | null; all?: boolean };
function readAt(): At {
  const q = new URLSearchParams(window.location.search);
  return { c: q.get("c"), p: q.get("p"), warm: q.get("warm") === "1", n: q.get("n"), all: q.get("all") === "1" };
}

export function OfflineApp({ nonce }: { nonce?: string }) {
  const [at, setAt] = useState<At | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [online, setOnline] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [room, setRoom] = useState<{ courses: number; used: number; allowance: number } | null>(null);
  useEffect(() => { void offlineKeeper()?.summary(null).then(setRoom).catch(() => setRoom(null)); }, [opened]);

  useEffect(() => { setAt(readAt()); }, []);

  // The person's changes kept on this device (the home counts what waits to go to each course).
  const [drafts, setDrafts] = useState<DeviceDraft[]>([]);
  const [signedOut, setSignedOut] = useState(false);
  const load = useCallback(async (where: { c: string | null; p: string | null; all?: boolean }) => {
    const store = new IndexedDbSnapshotStore();
    const out = signingOut() || storedSessionUser() === null;
    setSignedOut(out);
    try {
      const [all, settings] = await Promise.all([store.list(), store.settings()]);
      setOpened(openKept(all, settings, Date.now(), where, signingOut()));
    } catch {
      setOpened({ kind: "list", courses: [] });
    }
    setDrafts(await new IndexedDbDraftStore().list("").catch(() => []));
  }, []);
  useEffect(() => { if (at && !at.warm) void load(at); }, [at, load]);

  // Back online: a course this person can no longer open is cleared now (the next connection), and the page says so.
  useEffect(() => {
    const f = () => {
      setOnline(navigator.onLine);
      // Back online: confirm who is signed in (clears what they may no longer keep), then send their kept changes in
      // every course (audit round 1 M3); the page open here sends its own.
      if (navigator.onLine && at && !at.warm) {
        void (async () => {
          const who = await confirmPerson();
          await load(at);
          if (!who) return;
          const open = at.c && at.p ? new Set([`${at.c}:${at.p}`]) : new Set<string>();
          await sendOwnChanges(who.userId, undefined, open, (pkg, id) => syncStatusAction(pkg, id)).catch(() => null);
          setDrafts(await new IndexedDbDraftStore().list("").catch(() => []));
        })();
      }
    };
    f();
    window.addEventListener("online", f);
    window.addEventListener("offline", f);
    return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); };
  }, [at, load]);

  // "Courses" (no course) is the list itself, also with one course kept (hands-on check 2026-11-12).
  const go = (c: string | null, p: string | null) => {
    const next: At = { c, p, warm: false, all: !c };
    window.history.pushState(null, "", offlineHref(c, p, !c));
    setAt(next);
    setOutlineOpen(false);
  };
  // Menus behave as in the studio: a click elsewhere, Esc or opening another closes an open one.
  useEffect(() => {
    const close = (inside?: Node | null) => document.querySelectorAll<HTMLDetailsElement>("details[data-popover][open]").forEach((d) => { if (!inside || !d.contains(inside)) d.open = false; });
    const down = (e: PointerEvent) => close(e.target as Node);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); window.removeEventListener("keydown", key); };
  }, []);
  useEffect(() => {
    const pop = () => setAt(readAt());
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);

  if (!at || at.warm) return null;
  if (!opened) return <main className="p-6 text-muted">Opening…</main>;

  const course = opened.kind === "course" ? opened.course : null;
  /** Signed out, no course kept: the menu offers only signing in (and what the device holds). */
  const nothingHere = signedOut && !(course || (opened.kind !== "course" && opened.courses.length));
  const back = course ? (opened.kind === "course" && opened.page ? `/workspace/${encodeURIComponent(course.packageId)}/doc/${opened.page.path.split("/").map(encodeURIComponent).join("/")}` : `/workspace/${encodeURIComponent(course.packageId)}/course`) : "/workspace";

  return (
    <div className="fixed inset-0 flex flex-col bg-canvas" data-testid="offline-page">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-edge bg-surface px-2 text-sm sm:gap-3 sm:px-3">
        {course ? (
          <button type="button" onClick={() => setOutlineOpen((v) => !v)} aria-pressed={outlineOpen} className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-ink md:hidden" title="The course list">
            <PanelLeft aria-hidden className="size-[18px]" /><span className="sr-only">The course list</span>
          </button>
        ) : null}
        <nav aria-label="Where you are" className="flex min-w-0 flex-1 items-center gap-1 text-muted">
          <button type="button" onClick={() => go(null, null)} className="shrink-0 hover:text-ink">Courses</button>
          {course ? <><ChevronRight aria-hidden className="size-3.5 shrink-0" /><button type="button" onClick={() => go(course.packageId, null)} className="min-w-0 truncate font-serif text-[15px] text-ink hover:text-accent">{course.title}</button></> : null}
          {course && opened.kind === "course" && opened.page ? <><ChevronRight aria-hidden className="hidden size-3.5 shrink-0 sm:block" /><span className="hidden truncate text-ink sm:inline">{pageLabel(course, opened.page.path)}</span></> : null}
        </nav>
        {/* The bar says Offline once, plainly; back online, it offers the course itself. */}
        {online ? (
          // Signed out, the page itself offers Sign in.
          signedOut && !course ? null : <a href={back} className="btn btn-primary btn-sm shrink-0" data-testid="offline-back-online">{course ? "Back online: open the course" : "Back online: open your courses"}</a>
        ) : (
          <span className="shrink-0 text-xs font-medium text-warn" data-testid="offline-label" title="You're offline. Changes are kept on this device and go to the course when you're back online.">Offline</span>
        )}
        <div id="studio-page-bar" className="flex min-w-0 shrink items-center gap-1.5" />
        <details className="relative shrink-0" data-popover data-testid="offline-more">
          <summary className="btn btn-ghost btn-sm cursor-pointer list-none [&::-webkit-details-marker]:hidden" title="More">
            <MoreHorizontal aria-hidden className="size-4" /><span className="sr-only">More</span>
          </summary>
          <div className="panel absolute right-0 z-50 mt-1 flex w-64 flex-col gap-0.5 p-1.5 text-sm shadow-lg">
            {/* What is kept and the room it takes, offline too (blind check F4). */}
            {room ? <p className="border-b border-edge-soft px-2 pb-1.5 pt-1 text-xs text-muted" data-testid="offline-room-line">On this device: {room.courses === 1 ? "1 course" : `${room.courses} courses`}, {formatBytes(room.used)} of {formatBytes(room.allowance)}</p> : null}
            {/* A course's actions that need a connection, only inside a course (hands-on check: not on the list, not signed out). */}
            {course ? NEEDS_CONNECTION.map((label) => (
              <span key={label} className="flex justify-between rounded-md px-2 py-1.5 text-muted" aria-disabled="true">{label}<span className="text-xs">offline</span></span>
            )) : null}
            {/* The installed app on a shared device: signing out works here too; unsent changes stay for their owner. */}
            {/* Hidden only when there is nothing to sign out of (audit 1 F5: courses kept without a stored sign-in still offer it). */}
            {nothingHere ? (
              online
                ? <a href="/signin" className="rounded-md px-2 py-1.5 text-ink hover:bg-elevated" data-testid="offline-signin">Sign in</a>
                : <p className="px-2 py-1.5 text-muted" data-testid="offline-signin">Sign in when you’re back online.</p>
            ) : (
              <SignOutForm className={course ? "border-t border-edge-soft pt-1" : ""}>
                <SignOutButton className="w-full rounded-md px-2 py-1.5 text-left text-ink hover:bg-elevated" testId="offline-signout">Sign out</SignOutButton>
              </SignOutForm>
            )}
          </div>
        </details>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {course ? (
          <aside className={`${outlineOpen ? "absolute inset-y-0 left-0 z-30 flex shadow-lg" : "hidden"} w-72 max-w-[85vw] shrink-0 flex-col border-r border-edge bg-surface md:static md:flex md:shadow-none`} aria-label="The course list">
            <KeptOutline course={course} current={opened.kind === "course" && opened.page ? opened.page.path : null} onOpen={(p) => go(course.packageId, p)} />
          </aside>
        ) : null}
        <main className="flex min-w-0 flex-1 flex-col overflow-auto">
          {/* A refusal to keep Alembic's storage, said once, wherever the person is first (hands-on re-check). */}
          {opened.kind === "course" && opened.page !== null
            ? <StorageNote bar />
            : <div className="mx-auto max-w-xl px-6 pt-4 empty:hidden"><StorageNote /></div>}
          {/* Arrived from a section that needs a connection (a bookmark, a link): say so, once (blind re-check F2). */}
          {arrivalNotice(at.n, opened.kind === "course" && opened.page !== null) ? (
            <p className="notice notice-warn rounded-none border-x-0 border-t-0 px-3 py-1.5 text-sm" role="status" data-testid="offline-arrival">{arrivalNotice(at.n, opened.kind === "course" && opened.page !== null)}</p>
          ) : null}
          {opened.kind === "list" || opened.kind === "not-kept" ? (
            <CourseList opened={opened} online={online} drafts={drafts} signedOut={signedOut} onOpen={(c) => go(c, null)} />
          ) : opened.page === null ? (
            <div className="mx-auto max-w-xl p-6 text-sm">
              <h1 className="font-serif text-2xl text-ink">{opened.course.title}</h1>
              <p className="mt-2 text-muted">As it was when you last opened it online, on {dateText(opened.course.savedAt)}. Choose a page from the outline: you can read it, change it and preview it here. Your changes are kept on this device and go to the course when you're back online.</p>
              {waitingWords(waitingByCourse(drafts, opened.course.userId).get(opened.course.packageId) ?? 0) ? (
                <p className="mt-2 text-warn" data-testid="offline-course-waiting">{waitingWords(waitingByCourse(drafts, opened.course.userId).get(opened.course.packageId) ?? 0)}.</p>
              ) : null}
            </div>
          ) : opened.page.kept === null || !kindOfPath(opened.page.path) ? (
            <div className="mx-auto max-w-xl p-6 text-sm text-muted">
              <p>This page isn't kept on this device{opened.page.path.startsWith("private/") ? " (private pages are kept only when that is turned on for the course, in its More menu)" : ""}. It opens when you're back online.</p>
            </div>
          ) : (
            // The editor fills what the notes above it leave (G9 critic 4: a note pushed it past the bottom).
            <div className="min-h-0 flex-1"><KeptPageEditor key={`${opened.course.packageId}:${opened.page.path}`} course={opened.course} path={opened.page.path} nonce={nonce} userId={opened.course.userId} /></div>
          )}
        </main>
      </div>
    </div>
  );
}

function CourseList({ opened, online, drafts, signedOut, onOpen }: { opened: Extract<Opened, { kind: "list" | "not-kept" }>; online: boolean; drafts: readonly DeviceDraft[]; signedOut: boolean; onOpen: (c: string) => void }) {
  // The offline home (Door F, the installed app's cold launch): the courses kept here, what waits to be sent, plainly.
  const courses = homeCourses(opened.courses, drafts, opened.courses[0]?.userId ?? null);
  const waiting = courses.reduce((n, c) => n + c.waiting, 0);
  if (signedOut && !courses.length) {
    return (
      <div className="mx-auto max-w-xl p-6 text-sm" data-testid="offline-home">
        <h1 className="font-serif text-2xl text-ink">{online ? "Signed out on this device" : "You're offline and signed out"}</h1>
        <p className="mt-2 text-muted">Sign in {online ? "" : "when you're back online "}to see your courses. Changes someone made here that haven’t reached their course stay on this device for them, and go when they sign in here again.</p>
        {online ? <a href="/signin" className="btn btn-primary btn-sm mt-4 inline-flex">Sign in</a> : null}
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-xl p-6 text-sm" data-testid="offline-home">
      <h1 className="font-serif text-2xl text-ink">{online ? "Courses kept on this device" : "You're offline"}</h1>
      {opened.kind === "not-kept" ? <p className="mt-2 text-muted" role="status">That course isn’t kept on this device, so it opens only with a connection.</p> : null}
      <p className="mt-2 text-muted" data-testid="offline-home-line">{homeLine({ online, courses: courses.length, waiting })}</p>
      {courses.length ? (
        <ul className="mt-4 flex flex-col gap-1">
          {courses.map((s) => (
            <li key={s.packageId}>
              <button type="button" onClick={() => onOpen(s.packageId)} className="flex w-full items-baseline justify-between gap-3 rounded-md border border-edge px-3 py-2 text-left hover:bg-elevated">
                <span className="min-w-0 truncate font-serif text-base text-ink">{s.title}</span>
                <span className="shrink-0 text-xs text-muted">
                  {s.waiting ? <span className="mr-2 text-warn">{s.waiting === 1 ? "1 change waiting" : `${s.waiting} changes waiting`}</span> : null}
                  {dateText(s.savedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function KeptOutline({ course, current, onOpen }: { course: CourseSnapshot; current: string | null; onOpen: (path: string) => void }) {
  const o = useMemo(() => keptOutline(course), [course]);
  const unitOf = current && o ? o.units.find((u) => u.items.some((i) => i.path === current))?.slug ?? null : null;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(unitOf ? [unitOf] : []));
  const item = (i: OutlineItem) => (
    <button key={i.path} type="button" onClick={() => onOpen(i.path)} aria-current={i.path === current ? "page" : undefined}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left ${i.path === current ? "bg-[var(--accent-soft)] text-accent" : "text-ink hover:bg-elevated"}`}>
      <span className="min-w-0 flex-1 truncate">{i.label}</span>
      {i.private ? <Lock aria-label="private" className="size-3 shrink-0 text-muted" /> : null}
    </button>
  );
  // An outline from before it was kept: the pages by name.
  const flat = Object.keys(course.pages).sort();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 text-sm">
      {!o ? flat.map((p) => item({ label: pageLabel(course, p), path: p, state: null })) : (
        <>
          {o.course.length ? <Group label="Course">{o.course.map(item)}</Group> : null}
          {o.units.length ? (
            <Group label={o.unitsLabel}>
              {o.units.map((u, k) => (
                <div key={u.slug}>
                  <button type="button" aria-expanded={expanded.has(u.slug)} onClick={() => setExpanded((s) => { const n = new Set(s); if (n.has(u.slug)) n.delete(u.slug); else n.add(u.slug); return n; })}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-ink hover:bg-elevated">
                    {expanded.has(u.slug) ? <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted" />}
                    <span className="w-5 shrink-0 text-right text-xs tabular-nums text-muted">{k + 1}</span>
                    <span className="min-w-0 flex-1 truncate">{u.title}</span>
                  </button>
                  {expanded.has(u.slug) ? <div className="ml-6 border-l border-edge-soft pl-1">{u.items.map(item)}</div> : null}
                </div>
              ))}
            </Group>
          ) : null}
          {o.semester?.items.length ? <Group label={o.semester.title ? `This semester · ${o.semester.title}` : "This semester"}>{o.semester.items.map(item)}</Group> : null}
          {o.private.length ? <Group label="Private">{o.private.map(item)}</Group> : null}
        </>
      )}
    </div>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <h2 className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</h2>
      {children}
    </div>
  );
}

/**
 * Who may keep text here, from the stored sign-in only: never the network (blind check F1). No stored sign-in, or the
 * sign-in being signed out in any window, is nobody (Door F audit 1 F1: "can't tell" kept the next person's typing as
 * the old owner's). `undefined` only when the stored sign-in can't be read.
 */
async function offlineSessionUser(): Promise<string | null | undefined> {
  return keepingSessionUser();
}

/** One kept page in the same editor as online, with the same saving on this device. */
function KeptPageEditor({ course, path, nonce, userId }: { course: CourseSnapshot; path: string; nonce?: string | undefined; userId: string }) {
  const kept = course.pages[path]!;
  const kind = kindOfPath(path)!;
  const [assets, setAssets] = useState<Map<string, string> | null>(null);
  // The course's kept pictures, for the preview (a picture not kept shows its description).
  useEffect(() => {
    let gone = false;
    const urls: string[] = [];
    void (async () => {
      const m = new Map<string, string>();
      if (course.pictures.kept && typeof caches !== "undefined") {
        const pics = new CachePictureStore(caches, window.location.origin);
        await Promise.all(Object.keys(course.pictures.paths).map(async (p) => {
          const b = await pics.get(course.packageId, p).catch(() => null);
          if (b) { const u = URL.createObjectURL(b); urls.push(u); m.set(p, u); }
        }));
      }
      if (!gone) setAssets(m);
    })();
    return () => { gone = true; urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [course]);
  if (!assets) return <p className="p-4 text-sm text-muted">Opening…</p>;
  return (
    <div className="h-full">
      <h1 className="sr-only">{pageLabel(course, path)}</h1>
      <EmbeddedEditor
        kind={kind}
        packageId={course.packageId}
        docPath={path}
        text={kept.text}
        baseVersion={kept.version}
        isPrivate={kept.private}
        fromDevice
        userId={userId}
        onLanded={(t, own) => { if (own) noteKeptVersion(course.packageId, path, t, own.version); else noteKeptLanded(course.packageId, path, t); }}
        sessionUser={offlineSessionUser}
        {...(nonce ? { nonce } : {})}
        assetUrls={assets}
        savedAt={null}
        readCourseText={async (p) => course.pages[p]?.text ?? null}
        syncStatus={(id) => (navigator.onLine ? syncStatusAction(course.packageId, id) : Promise.reject(new Error("offline")))}
        // This page has no live updates: the version its own saves leave in the course is the only way it moves on, so a
        // second save from here is never sent from the version before the first (2026-11-12).
        ownLanded={(id) => (navigator.onLine ? ownLandedVersionAction(course.packageId, id, path) : Promise.resolve(null))}
        mintUid={async () => newDocId()}
        sync={(a) => sendSync(a)}
      />
    </div>
  );
}
