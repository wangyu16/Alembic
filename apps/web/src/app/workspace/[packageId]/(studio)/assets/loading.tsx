/** The first look reads every page once (to find where each asset is used); later looks are quick. */
export default function Loading() {
  return <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6"><h1 className="page-title">Assets</h1><p className="mt-2 text-sm text-muted">Gathering the course&apos;s assets and where they are used…</p></main>;
}
