import Link from "next/link";
import { redirect } from "next/navigation";
import { can, normalizePath, type Role } from "@alembic/package-contract";
import { pageName } from "@alembic/package-ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { GithubBusy, githubBusy } from "@/lib/github-busy";
import { docLink } from "@/lib/course-section-data";
import { settingsHref } from "@/lib/course-sections";
import { movePlan, type MovePlan } from "@/lib/page-move-server";
import { PrivateMark } from "@/components/course-marks";
import { SubmitButton } from "../../../../submit-button";
import { Outcome, SectionHead, SectionMain } from "../../s/section-ui";
import { moveIntoPrivateAction, moveOutOfPrivateAction } from "../actions";

export const dynamic = "force-dynamic";

const titleOf = (text: string, path: string) => {
  const header = /^\{\{nyml[ \t]*\r?\n([\s\S]*?)\r?\n\}\}/.exec(text)?.[1] ?? "";
  return (/^title:[ \t]*(.+)$/m.exec(header)?.[1]?.trim() || pageName(path)).slice(0, 120);
};
const fileName = (p: string) => p.split("/").pop() ?? p;

/**
 * The other pages that link to it (owner 2026-12-06): how many follow it; public pages that link to a page going into
 * Private (never rewritten: a public page that links into Private can't be published, so their links stop working on
 * the website instead); pages this person can't change.
 */
function LinkFollowers({ packageId, f }: { packageId: string; f: MovePlan["followers"] }) {
  if (!f.rewrite.length && !f.publicLinkers.length && !f.notYours.length) return null;
  const list = (paths: string[]) => (
    <ul className="mt-1 list-disc pl-5">{paths.slice(0, 20).map((p) => <li key={p}><a className="underline [overflow-wrap:anywhere]" href={docLink(packageId, p)}>{pageName(p)}</a></li>)}{paths.length > 20 ? <li>and {paths.length - 20} more</li> : null}</ul>
  );
  return (
    <section className="panel p-4 text-sm" data-testid="move-links">
      <h2 className="font-medium">Pages that link to it</h2>
      {f.rewrite.length ? <p className="mt-1 text-muted" data-testid="move-links-follow">{f.rewrite.length === 1 ? "1 page links" : `${f.rewrite.length} pages link`} to it; {f.rewrite.length === 1 ? "its link is" : "their links are"} updated for its new place in the same change.</p> : null}
      {f.publicLinkers.length ? (
        <div className="mt-2" data-testid="move-links-public">
          <p>These pages link to it; their links will stop working on the website. They aren&rsquo;t changed: a public page that links into Private can&rsquo;t be published, so edit or remove those links.</p>
          {list(f.publicLinkers)}
        </div>
      ) : null}
      {f.notYours.length ? (
        <div className="mt-2" data-testid="move-links-not-yours">
          <p className="text-muted">These pages link to it too, but you can&rsquo;t change them, so their links stay as they are:</p>
          {list(f.notYours)}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Move a page into or out of Private (course-map-v3 V6, step 2b): what happens, the pictures only it uses (offered to
 * move with it), and for a page on the website now, "Take it off the website now" (owner or deputy). Out of Private
 * (owner or deputy): where it goes. Opened from the page's status menu; the move itself is the action's.
 */
async function MovePageInner({ params, searchParams }: { params: Promise<{ packageId: string; path: string[] }>; searchParams: Promise<{ m?: string; place?: string }> }) {
  const { packageId, path: parts } = await params;
  const { m: message, place } = await searchParams;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  let path: string;
  try { path = normalizePath(parts.map(decodeURIComponent).join("/")); } catch { redirect(`/workspace/${packageId}/course`); }
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/move/${path}`)}`);
  const { data: roleRaw } = await supabase.rpc("course_role", { p: packageId });
  if (!roleRaw) redirect("/workspace");
  const role = roleRaw as Role;
  const direction = path.startsWith("private/") ? "out" : "in";
  const plan = await movePlan(packageId, path, direction, role, place);
  if (!plan) return <SectionMain><Outcome message={message} /><p className="text-sm">That page isn&rsquo;t in the course any more (it may have moved). <Link prefetch={false} className="underline" href={`/workspace/${packageId}/course`}>Back to the course</Link></p></SectionMain>;
  const title = titleOf(plan.text, path);
  const back = docLink(packageId, path);
  const lead = can(role, "publish.later");
  const { data: pubRow } = direction === "in" ? await supabase.from("published_files").select("path").eq("package_id", packageId).eq("path", path).maybeSingle() : { data: null };
  const live = !!pubRow;

  if (plan.refusal) {
    return (
      <SectionMain>
        <SectionHead title={direction === "in" ? <>Move &ldquo;{title}&rdquo; into Private</> : <>Move &ldquo;{title}&rdquo; out of Private</>} />
        <Outcome message={message} />
        <p className="notice text-sm" role="status" data-testid="move-refused">{plan.refusal}</p>
        <p className="mt-4"><a className="btn btn-ghost btn-sm" href={back}>Back to the page</a></p>
      </SectionMain>
    );
  }

  if (direction === "in") {
    return (
      <SectionMain>
        <SectionHead title={<>Move &ldquo;{title}&rdquo; into Private</>} lead="Private is never published: only the people working on this course see it. It goes to Private → Pages; its links are updated for its new place, and so are private pages’ links to it." />
        <Outcome message={message} />
        <form action={moveIntoPrivateAction.bind(null, packageId, path)} className="space-y-4" data-testid="move-in">
          {live ? (
            <section className="panel p-4 text-sm" data-testid="move-live">
              <h2 className="font-medium">It is on the website now</h2>
              {lead ? (
                <label className="mt-2 flex items-start gap-2">
                  <input type="checkbox" name="removeNow" defaultChecked className="mt-1 size-4" />
                  <span>Take it off the website now<span className="block text-xs text-muted">Removes only this page (and the pictures that move with it) from the public copy. Earlier published versions stay in your course&rsquo;s public history on GitHub.</span></span>
                </label>
              ) : <p className="mt-1 text-muted">It leaves the website at the next Publish (only the owner or deputy can take it off now). Earlier published versions stay in your course&rsquo;s public history on GitHub.</p>}
            </section>
          ) : null}
          <LinkFollowers packageId={packageId} f={plan.followers} />
          {plan.only.length ? (
            <fieldset className="panel p-4 text-sm" data-testid="move-files">
              <legend className="sr-only">Pictures only this page uses</legend>
              <h2 className="font-medium">Pictures only this page uses</h2>
              <p className="text-muted">Move them to Private with it, so they aren&rsquo;t published either.</p>
              <ul className="mt-2 space-y-1">
                {plan.only.map((f) => (
                  <li key={f.path}><label className="flex items-center gap-2"><input type="checkbox" name="file" value={f.path} defaultChecked className="size-4" />{fileName(f.path)}</label></li>
                ))}
              </ul>
            </fieldset>
          ) : null}
          {plan.shared.length ? (
            <p className="text-sm text-muted" data-testid="move-shared">
              {plan.shared.length === 1 ? "1 picture it shows is" : `${plan.shared.length} pictures it shows are`} used by other pages too (or can&rsquo;t be checked now), so {plan.shared.length === 1 ? "it stays" : "they stay"} in Pictures &amp; media, public: {plan.shared.map(fileName).join(", ")}.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <SubmitButton className="btn btn-primary" pending="Moving…">Move to Private</SubmitButton>
            <a className="btn btn-ghost" href={back}>Cancel</a>
          </div>
        </form>
      </SectionMain>
    );
  }

  return (
    <SectionMain>
      <SectionHead title={<>Move &ldquo;{title}&rdquo; out of Private <PrivateMark /></>} lead="Out of Private, it is public: it arrives as a draft, and once someone marks it completed it is published at the next Publish, marked “came out of Private”. Its links, and other pages’ links to it, are updated for its new place." />
      <Outcome message={message} />
      <form action={moveOutOfPrivateAction.bind(null, packageId, path)} className="space-y-4" data-testid="move-out">
        <fieldset className="panel p-4 text-sm">
          <legend className="font-medium">Where it goes</legend>
          <ul className="mt-2 space-y-1">
            {plan.places.map((p, k) => (
              <li key={p.id}><label className="flex items-center gap-2"><input type="radio" name="place" value={p.id} defaultChecked={plan.to === p.path || (!plan.places.some((x) => x.path === plan.to) && k === 0)} className="size-4" />{p.label}</label></li>
            ))}
          </ul>
          {plan.places.length < 2 && !plan.places.some((p) => p.id === "term") ? <p className="mt-2 text-xs text-muted">With semester pages on (<Link prefetch={false} className="underline" href={settingsHref(packageId, "website")}>Settings → Website</Link>), it can also go to This semester.</p> : null}
        </fieldset>
        <LinkFollowers packageId={packageId} f={plan.followers} />
        {plan.only.length ? (
          <fieldset className="panel p-4 text-sm" data-testid="move-files">
            <legend className="sr-only">Private pictures only this page uses</legend>
            <h2 className="font-medium">Private pictures only this page uses</h2>
            <p className="text-muted">Move them out with it: they become public too. A page that shows a private picture can&rsquo;t be published.</p>
            <ul className="mt-2 space-y-1">
              {plan.only.map((f) => (
                <li key={f.path}><label className="flex items-center gap-2"><input type="checkbox" name="file" value={f.path} defaultChecked className="size-4" />{fileName(f.path)}</label></li>
              ))}
            </ul>
          </fieldset>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton className="btn btn-primary" pending="Moving…">Move out of Private</SubmitButton>
          <a className="btn btn-ghost" href={back}>Cancel</a>
        </div>
      </form>
    </SectionMain>
  );
}

export default async function MovePage(props: Parameters<typeof MovePageInner>[0]) {
  try {
    return await MovePageInner(props);
  } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}
