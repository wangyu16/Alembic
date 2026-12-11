/**
 * The guide's information architecture — one source of truth for the sidebar,
 * the home card hub, and per-page prev/next. Two layers (owner's brief,
 * 2026-10-29): "Start here" (the first hour, and a fast path for people who
 * already know their course) and "Everything in detail" (one page per area).
 * Every page describes only what works today; designed-but-not-built features
 * live on "Coming later".
 */

export type GuideStatus = "live" | "soon";

export interface GuidePage {
  slug: string; // "" for the guide home
  href: string;
  title: string;
  /** One-line summary for the card hub + sidebar tooltip. */
  blurb: string;
  status: GuideStatus;
}

export interface GuideGroup {
  key: string;
  label: string;
  /** A short line under the group heading on the home hub. */
  caption: string;
  pages: GuidePage[];
}

export const GUIDE_GROUPS: GuideGroup[] = [
  {
    key: "start",
    label: "Start here",
    caption: "New to Alembic? Take the first hour. Already know your course? Take the fast path.",
    pages: [
      {
        slug: "start",
        href: "/guide/start",
        title: "Quick start: your first hour",
        blurb: "Sign in, make a course, write your first pages, mark them completed, and publish a course website.",
        status: "live",
      },
      {
        slug: "fast-path",
        href: "/guide/fast-path",
        title: "Fast path for experienced users",
        blurb: "Your whole table of contents in one step, every document started, pages completed, published.",
        status: "live",
      },
    ],
  },
  {
    key: "detail",
    label: "Everything in detail",
    caption: "One page per part of the work. Read them in any order.",
    pages: [
      {
        slug: "courses",
        href: "/guide/courses",
        title: "Courses, chapters and Settings",
        blurb: "The course list on the left, Go to, the course home and its Settings, the course's own pages, and adding, renaming, moving and removing chapters.",
        status: "live",
      },
      {
        slug: "files",
        href: "/guide/files",
        title: "Private, files and pictures",
        blurb: "Only Private is private: private pages, exams and files, moving a page into or out of Private, files in folders, and pictures & media.",
        status: "live",
      },
      {
        slug: "semester",
        href: "/guide/semester",
        title: "This semester",
        blurb: "This term's items for students, switched on or off; your own pages; files for students; upcoming terms and the earlier semesters' archive.",
        status: "live",
      },
      {
        slug: "writing",
        href: "/guide/writing",
        title: "Writing and saving",
        blurb: "The editor and its views, where your words are, saving with every version kept, and two people writing in the same page.",
        status: "live",
      },
      {
        slug: "history",
        href: "/guide/history",
        title: "History, snapshots and restore",
        blurb: "Every saved version of a page, comparing and restoring, two versions that met, the whole course's History, undoing an assistant change, and snapshots.",
        status: "live",
      },
      {
        slug: "together",
        href: "/guide/together",
        title: "Working together",
        blurb: "Owner, deputy and co-author; inviting people; Needs you, and the emails and notifications about it.",
        status: "live",
      },
      {
        slug: "assistant",
        href: "/guide/assistant",
        title: "The assistant and AI credit",
        blurb: "Talk with the assistant, watch its steps, follow up or stop it, keep or discard its changes; ready-made and background tasks; how credit works.",
        status: "live",
      },
      {
        slug: "publish",
        href: "/guide/publish",
        title: "Publishing and your website",
        blurb: "Draft and completed pages, the Publish dialog, what becomes public for the first time, taking a page off the website now, Discover, and your website.",
        status: "live",
      },
      {
        slug: "sharing",
        href: "/guide/sharing",
        title: "Discover, sharing and adapting",
        blurb: "Find courses on Discover, share a figure or a section, adapt a course, suggest changes back and take updates.",
        status: "live",
      },
      {
        slug: "offline",
        href: "/guide/offline",
        title: "Offline and the app",
        blurb: "Install Alembic as an app, keep courses on this device, and keep writing without a connection.",
        status: "live",
      },
      {
        slug: "computer",
        href: "/guide/computer",
        title: "Working on your computer",
        blurb: "Bring in a course you made on your computer, or hand your course to your computer and bring it back.",
        status: "live",
      },
      {
        slug: "download",
        href: "/guide/download",
        title: "Download, present and print",
        blurb: "Take a page with you as one file, show your slides in class, and print.",
        status: "live",
      },
      {
        slug: "github",
        href: "/guide/github",
        title: "Changes made on GitHub",
        blurb: "What happens when someone changes your course on GitHub itself, and how Alembic keeps the course and website safe.",
        status: "live",
      },
      {
        slug: "formats",
        href: "/guide/formats",
        title: "Writing formats",
        blurb: "Headings, tables, math, chemistry, boxes, tabs and slides — with examples.",
        status: "live",
      },
      {
        slug: "try",
        href: "/guide/try",
        title: "Try it without an account",
        blurb: "A sample chapter on any topic in about a minute. Nothing is kept.",
        status: "live",
      },
      {
        slug: "coming-later",
        href: "/guide/coming-later",
        title: "Coming later",
        blurb: "What is planned but not here yet, and what to do in the meantime.",
        status: "live",
      },
      {
        slug: "help",
        href: "/guide/help",
        title: "Help and contact",
        blurb: "Write to us, workshops, and answers to common questions.",
        status: "live",
      },
    ],
  },
];

/** Flattened, in-reading-order list of the LIVE pages — for prev/next. */
export const GUIDE_ORDER: GuidePage[] = GUIDE_GROUPS.flatMap((g) =>
  g.pages.filter((p) => p.status === "live"),
);

/** The prev/next neighbours of a live page, by slug. */
export function guideNeighbours(slug: string): {
  prev: GuidePage | null;
  next: GuidePage | null;
} {
  const i = GUIDE_ORDER.findIndex((p) => p.slug === slug);
  if (i === -1) return { prev: null, next: null };
  return {
    prev: i > 0 ? GUIDE_ORDER[i - 1] : null,
    next: i < GUIDE_ORDER.length - 1 ? GUIDE_ORDER[i + 1] : null,
  };
}
