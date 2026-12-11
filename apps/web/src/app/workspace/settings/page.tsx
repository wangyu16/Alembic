import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { setAboutAction, setDisplayNameAction, setEmailEveryAction } from "./actions";
import { creditedByHandle, DISPLAY_NAME_MAX } from "@/lib/display-name";
import { AFFILIATION_MAX, BIO_MAX, isWebsiteProblem, TITLE_MAX, WEBSITE_MAX, WEBSITE_PROBLEMS } from "@/lib/profile-details";
import { PushSwitch } from "./push-switch";
import { SubmitButton } from "../submit-button";

export const dynamic = "force-dynamic";

const OPTIONS = [
  { value: "week", label: "Weekly (Mondays)", hint: "One email a week, even when nothing needs you." },
  { value: "day", label: "Daily", hint: "Only on days when something needs you." },
  { value: "off", label: "Off", hint: "No email. You still see Needs you in each course." },
] as const;

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ name?: string; about?: string; why?: string }> }) {
  const { name: nameSaid, about: aboutSaid, why } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");

  const { data } = await supabase.from("notification_prefs").select("email_every").eq("user_id", user.id).maybeSingle();
  const current = (data?.email_every as string | undefined) ?? "week";
  const { data: me } = await supabase.from("profiles").select("display_name, github_username, title, affiliation, bio, website").eq("id", user.id).maybeSingle();
  const byHandle = creditedByHandle(me as { display_name?: string | null; github_username?: string | null } | null);
  const about = (me ?? {}) as { title?: string | null; affiliation?: string | null; bio?: string | null; website?: string | null };

  return (
    <main className="mx-auto max-w-2xl p-6">
      <p className="text-sm"><Link href="/workspace">← Your courses</Link></p>
      <h1 className="page-title mt-2">Settings</h1>
      <section className="mt-6" id="name" data-testid="your-name">
        <h2 className="text-lg font-medium">Your name</h2>
        <p className="mt-1 text-sm text-muted">
          How your courses credit you: on Discover, on each course’s page, and in copies others adapt.
          {byHandle ? <> Now they show your GitHub name{me?.github_username ? <>, <span className="text-ink">{me.github_username as string}</span></> : null}.</> : null}
        </p>
        <form action={setDisplayNameAction} className="mt-3 flex flex-wrap gap-2">
          <input name="name" maxLength={DISPLAY_NAME_MAX} defaultValue={byHandle ? "" : ((me?.display_name as string | null) ?? "")} placeholder="e.g. Dr. Yu Wang" aria-label="Your name" className="input min-w-0 flex-1 basis-56" />
          <SubmitButton className="btn btn-primary" pending="Saving…">Save</SubmitButton>
        </form>
        <p className="mt-1 text-xs text-muted">Leave it empty to use your GitHub name.</p>
        {nameSaid === "saved" ? <p className="mt-2 text-sm text-ok" role="status">Saved: your courses credit you by this name.</p> : null}
        {nameSaid === "failed" ? <p className="mt-2 text-sm text-danger" role="alert">Your name couldn’t be saved. Please try again.</p> : null}
      </section>
      <section className="mt-8" id="about" data-testid="about-you">
        <h2 className="text-lg font-medium">About you</h2>
        <p className="mt-1 text-sm text-muted">
          Shown with your name on each course’s People page, and on the Discover page of the courses you own. All optional.
        </p>
        <form action={setAboutAction} className="mt-3 flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Title</span>
            <input name="title" maxLength={TITLE_MAX} defaultValue={about.title ?? ""} placeholder="e.g. Associate Professor" className="input" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Where you teach or work</span>
            <input name="affiliation" maxLength={AFFILIATION_MAX} defaultValue={about.affiliation ?? ""} placeholder="e.g. University of Louisiana at Lafayette" className="input" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">A few words about you</span>
            <textarea name="bio" maxLength={BIO_MAX} rows={4} defaultValue={about.bio ?? ""} placeholder="e.g. I teach general chemistry and like to bring lab work into the lecture." className="input" />
            <span className="text-xs text-muted">Plain text, up to {BIO_MAX} characters.</span>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Your web page</span>
            <input name="website" type="url" inputMode="url" pattern="https://.+" title="An address that starts with https://" maxLength={WEBSITE_MAX} defaultValue={about.website ?? ""} placeholder="https://…" className="input" />
          </label>
          <div><SubmitButton className="btn btn-primary" pending="Saving…">Save</SubmitButton></div>
        </form>
        {aboutSaid === "saved" ? <p className="mt-2 text-sm text-ok" role="status">Saved.</p> : null}
        {aboutSaid === "failed" ? <p className="mt-2 text-sm text-danger" role="alert">This couldn’t be saved. Please try again.</p> : null}
        {aboutSaid === "bad-website" ? (
          <p className="mt-2 text-sm text-danger" role="alert">
            Nothing was saved. {isWebsiteProblem(why) ? WEBSITE_PROBLEMS[why] : WEBSITE_PROBLEMS["not-an-address"]}
          </p>
        ) : null}
      </section>
      <section className="mt-8">
        <h2 className="text-lg font-medium">Needs-you email</h2>
        <p className="mt-1 text-sm text-muted">A summary of what is waiting for you in your courses.</p>
        <form action={setEmailEveryAction} className="mt-3 space-y-2">
          {OPTIONS.map((o) => (
            <label key={o.value} className="flex items-start gap-2">
              <input type="radio" name="every" value={o.value} defaultChecked={current === o.value} className="mt-1" />
              <span>
                <span className="font-medium">{o.label}</span>
                <span className="block text-sm text-muted">{o.hint}</span>
              </span>
            </label>
          ))}
          <SubmitButton className="btn btn-primary mt-2" pending="Saving…">Save</SubmitButton>
        </form>
      </section>
      <section className="mt-8">
        <h2 className="text-lg font-medium">Notifications on this device</h2>
        <p className="mt-1 text-sm text-muted">A short note on this computer or phone when something in one of your courses needs you.</p>
        <div className="mt-3">
          <PushSwitch publicKey={process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null} />
        </div>
      </section>
    </main>
  );
}
