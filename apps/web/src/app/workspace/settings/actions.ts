"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { cleanDisplayName } from "@/lib/display-name";
import { discoveryChanged } from "@/lib/discovery-cache";
import { AFFILIATION_MAX, cleanBio, cleanLine, cleanWebsite, TITLE_MAX } from "@/lib/profile-details";

const CHOICES = ["week", "day", "off"] as const;

export async function setEmailEveryAction(formData: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  const every = String(formData.get("every") ?? "");
  if (!(CHOICES as readonly string[]).includes(every)) return;
  const { error } = await supabase.rpc("set_email_every", { p_every: every });
  if (error) throw new Error("Couldn't save the setting. Please try again.");
  revalidatePath("/workspace/settings");
}

/**
 * The name courses credit the person by (G9 critic 4): on Discover, on course pages and in adapted copies. Only their own
 * row's display name (the one column a person may set, migration 0016); Discover's listing follows by itself (0096's
 * profile trigger). Empty goes back to the GitHub name.
 */
export async function setDisplayNameAction(formData: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  const { data: me } = await supabase.from("profiles").select("github_username").eq("id", user.id).maybeSingle();
  const name = cleanDisplayName(formData.get("name")) ?? ((me?.github_username as string | null) ?? null);
  const { error } = await supabase.from("profiles").update({ display_name: name }).eq("id", user.id);
  if (error) redirect("/workspace/settings?name=failed");
  revalidatePath("/workspace/settings");
  redirect("/workspace/settings?name=saved");
}

/**
 * A few words about the person (migration 0105): title, affiliation, bio, web page. Shown with their name on their
 * courses' People page and on their listed courses' pages. Only their own row (RLS + the column grant); a web page that
 * isn't a safe https address saves nothing and says why. Empty fields clear.
 */
export async function setAboutAction(formData: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/signin");
  const website = cleanWebsite(formData.get("website"));
  if (!website.ok) redirect(`/workspace/settings?about=bad-website&why=${website.problem}#about`);
  const { error } = await supabase
    .from("profiles")
    .update({
      title: cleanLine(formData.get("title"), TITLE_MAX),
      affiliation: cleanLine(formData.get("affiliation"), AFFILIATION_MAX),
      bio: cleanBio(formData.get("bio")),
      website: website.value,
    })
    .eq("id", user.id);
  if (error) redirect("/workspace/settings?about=failed#about");
  // The course pages show them: drop their cached copies.
  discoveryChanged();
  revalidatePath("/workspace/settings");
  redirect("/workspace/settings?about=saved#about");
}
