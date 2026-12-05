import { LocalDate } from "@/lib/local-time";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { titleLine, websiteLabel } from "@/lib/profile-details";
import { endDeputyAction, leaveCourseAction, nameDeputyAction, removeMemberAction, revokeInvitationAction } from "./actions";
import { InviteForm } from "./invite-form";
import { SubmitButton } from "../../../submit-button";

export const dynamic = "force-dynamic";

const ROLE: Record<string, string> = { owner: "Owner", "co-author": "Co-author" };

export default async function PeoplePage({ params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/people`)}`);

  const { data: members } = await supabase.rpc("course_member_profiles", { p: packageId });
  const list = (members ?? []) as Array<{ user_id: string; role: string; deputy_until: string | null; github_username: string | null; display_name: string | null;
    title?: string | null; affiliation?: string | null; bio?: string | null; website?: string | null }>;
  if (list.length === 0) redirect("/workspace");
  const isOwner = list.some((m) => m.user_id === user.id && m.role === "owner");
  const { data: invites } = isOwner ? await supabase.rpc("course_open_invitations", { p: packageId }) : { data: [] };
  const open = (invites ?? []) as Array<{ id: string; invitee_login: string; expires_at: string }>;
  const { data: course } = await supabase.from("packages").select("title").eq("id", packageId).maybeSingle();
  const today = new Date().toISOString().slice(0, 10);
  const sixMonths = new Date(Date.now() + 182 * 86_400_000).toISOString().slice(0, 10);

  return (
    <main className="mx-auto max-w-2xl p-6">
      <p className="studio-hide text-sm"><Link href={`/workspace/${packageId}`}>← {(course?.title as string | undefined) ?? "Course"}</Link></p>
      <h1 className="page-title mt-2">People</h1>
      <p className="studio-hide mt-1 text-sm"><Link className="underline" href={`/workspace/${packageId}/needs-you`}>Needs you</Link></p>
      <ul className="mt-4 divide-y rounded border">
        {list.map((m) => {
          const deputy = m.deputy_until && new Date(m.deputy_until) > new Date();
          return (
            <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3">
              <span className="min-w-0 max-w-full">
                <span className="font-medium">{m.display_name || m.github_username || "Someone"}</span>
                {m.github_username ? <span className="ml-2 text-sm text-muted">@{m.github_username}</span> : null}
                <span className="ml-2 text-sm">
                  {ROLE[m.role] ?? m.role}
                  {deputy ? <> · deputy until <LocalDate at={m.deputy_until!} /></> : ""}
                </span>
                <MemberAbout m={m} />
              </span>
              {isOwner && m.role !== "owner" ? (
                <span className="flex flex-wrap items-center gap-3">
                  {deputy ? (
                    <form action={endDeputyAction}>
                      <input type="hidden" name="packageId" value={packageId} />
                      <input type="hidden" name="userId" value={m.user_id} />
                      <SubmitButton className="btn btn-ghost btn-sm" pending="Ending…">End deputy</SubmitButton>
                    </form>
                  ) : (
                    <form action={nameDeputyAction} className="flex flex-wrap items-center gap-2 text-sm">
                      <input type="hidden" name="packageId" value={packageId} />
                      <input type="hidden" name="userId" value={m.user_id} />
                      <label className="text-muted" htmlFor={`until-${m.user_id}`}>Deputy until</label>
                      <input id={`until-${m.user_id}`} type="date" name="until" required min={today} max={sixMonths} className="input py-1" />
                      <SubmitButton className="btn btn-ghost btn-sm" title="While you're away, a deputy can approve and publish in your place." pending="Saving…">Make deputy</SubmitButton>
                    </form>
                  )}
                  <form action={removeMemberAction}>
                    <input type="hidden" name="packageId" value={packageId} />
                    <input type="hidden" name="userId" value={m.user_id} />
                    <SubmitButton className="btn btn-ghost btn-sm text-danger" pending="Removing…">Remove</SubmitButton>
                  </form>
                </span>
              ) : !isOwner && m.user_id === user.id ? (
                <form action={leaveCourseAction}>
                  <input type="hidden" name="packageId" value={packageId} />
                  <SubmitButton className="btn btn-ghost btn-sm" pending="Leaving…">Leave this course</SubmitButton>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>

      {isOwner ? (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Invite a co-author</h2>
          <p className="mt-1 text-sm text-muted">Co-authors edit the course with you. You keep approving and publishing; while you’re away, a deputy can do both until the date you choose.</p>
          <div className="mt-3"><InviteForm packageId={packageId} /></div>
          {open.length > 0 ? (
            <>
              <h3 className="mt-6 font-medium">Waiting to be accepted</h3>
              <ul className="mt-2 divide-y rounded border">
                {open.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3 text-sm">
                    <span>@{i.invitee_login} · until <LocalDate at={i.expires_at} /></span>
                    <form action={revokeInvitationAction}>
                      <input type="hidden" name="packageId" value={packageId} />
                      <input type="hidden" name="id" value={i.id} />
                      <SubmitButton className="btn btn-ghost btn-sm text-danger" pending="Cancelling…">Cancel</SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}

/** What a member says about themselves (Settings → About you): title · affiliation, a short bio, their web page. */
function MemberAbout({ m }: { m: { title?: string | null; affiliation?: string | null; bio?: string | null; website?: string | null } }) {
  const line = titleLine(m);
  const site = websiteLabel(m.website);
  if (!line && !m.bio && !site) return null;
  return (
    <span className="mt-1 block max-w-prose text-sm text-muted">
      {line ? <span className="block">{line}</span> : null}
      {m.bio ? <span className="block truncate" title={m.bio}>{m.bio}</span> : null}
      {site ? (
        <a className="block w-fit underline" href={m.website!} target="_blank" rel="noopener noreferrer nofollow ugc">
          {site}<span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : null}
    </span>
  );
}
