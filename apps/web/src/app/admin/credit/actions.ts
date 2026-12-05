"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin";
import { cookies } from "next/headers";
import { isGithubLogin } from "@/lib/invitations";
import { newWorkshopCode, normalizeWorkshopCode, workshopCodeHash } from "@/lib/try/workshop";
import { NEW_WORKSHOP_COOKIE, type AdminCreditMessage } from "./messages";
import { MAX_JOB_MINUTES, MIN_JOB_CREDITS, MIN_JOB_MINUTES } from "@alembic/package-ops";
import { PRIVATE_FILE_HARD_MAX_MB } from "@alembic/package-contract";

// Only fixed message codes travel in the URL, so a crafted link can't show a false status.
const back = (msg: AdminCreditMessage) => redirect(`/admin/credit?msg=${msg}`);
const failure = (e: { message: string }): AdminCreditMessage => {
  console.error("admin/credit:", e.message);
  return /expiry date has passed/.test(e.message) ? "past-expiry" : "failed";
};
const amountOf = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 1_000_000 ? n : null;
};
const expiryOf = (v: FormDataEntryValue | null) => {
  const s = String(v ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59Z` : null;
};

/** One profile per GitHub name, or null (no match or more than one: names aren't unique). */
async function userByLogin(service: NonNullable<Awaited<ReturnType<typeof requireAdmin>>["service"]>, raw: string) {
  const login = raw.trim().replace(/^@/, "");
  if (!isGithubLogin(login)) return null; // GitHub names have no wildcard characters
  const { data } = await service.from("profiles").select("id").ilike("github_username", login).limit(2);
  return data && data.length === 1 ? (data[0]!.id as string) : null;
}

export async function grantUserAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  if (!service) back("no-service");
  const amount = amountOf(formData.get("amount"));
  if (!amount) back("bad-amount");
  const user = await userByLogin(service!, String(formData.get("login") ?? ""));
  if (!user) back("no-user");
  const { error } = await service!.rpc("ledger_grant", {
    p_actor: userId, p_user: user, p_amount: amount, p_expires: expiryOf(formData.get("expires")), p_note: String(formData.get("note") ?? "").slice(0, 200) || null,
  });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "granted");
}

export async function createCohortAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  const name = String(formData.get("name") ?? "").trim().slice(0, 100);
  if (!service || !name) back("no-name");
  const { error } = await service!.from("cohorts").insert({ name, created_by: userId });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "group-created");
}

export async function addToCohortAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  if (!service) back("no-service");
  const user = await userByLogin(service!, String(formData.get("login") ?? ""));
  if (!user) back("no-user");
  const { error } = await service!.rpc("ledger_cohort_add", { p_actor: userId, p_cohort: String(formData.get("cohort") ?? ""), p_user: user });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "member-added");
}

export async function grantCohortAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  const amount = amountOf(formData.get("amount"));
  if (!service || !amount) back("bad-amount");
  const { error } = await service!.rpc("ledger_cohort_grant", {
    p_actor: userId, p_cohort: String(formData.get("cohort") ?? ""), p_amount: amount, p_expires: expiryOf(formData.get("expires")), p_note: String(formData.get("note") ?? "").slice(0, 200) || null,
  });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "group-granted");
}

export async function endGrantAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  if (!service) back("no-service");
  const { error } = await service!.rpc("ledger_end_grant", { p_actor: userId, p_grant: String(formData.get("grant") ?? "") });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "grant-ended");
}

export async function setPriceAction(formData: FormData): Promise<void> {
  const { service } = await requireAdmin();
  const usd = Number(formData.get("usd"));
  if (!service || !Number.isFinite(usd) || usd <= 0 || usd > 100) back("bad-price");
  const { error } = await service!.from("credit_prices").insert({ usd_per_credit: usd });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "price-set");
}

/**
 * The largest single assistant job (owner 2026-12-01, one meter, one rule; migration 0109): every assistant job sets
 * aside at most this, or the person's free credit when lower. Versioned like the price: a new row, newest in force.
 */
export async function setJobCeilingAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  const n = Number(formData.get("credits"));
  if (!service || !Number.isInteger(n) || n < MIN_JOB_CREDITS || n > 100_000) back("bad-ceiling");
  const { error } = await service!.from("credit_settings").insert({ max_job_credits: n, set_by: userId });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "ceiling-set");
}

/**
 * The longest single assistant job, in minutes (owner 2026-12-01; migration 0110): a job is stopped past it (its
 * launch's timeout and the orchestrator's overdue rule); conversations keep their own limits, each capped by it. A new
 * row that sets only the time: the newest row that sets each setting is in force.
 */
export async function setJobMinutesAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  const n = Number(formData.get("minutes"));
  if (!service || !Number.isInteger(n) || n < MIN_JOB_MINUTES || n > MAX_JOB_MINUTES) back("bad-minutes");
  const { error } = await service!.from("credit_settings").insert({ max_job_minutes: n, set_by: userId });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "minutes-set");
}

/**
 * The largest private file, in MB (owner 2026-12-03; migration 0111): the most one file added in a course's Private tab
 * may be (1–95; GitHub refuses a file over 100 MB). A new row that sets only it, as the time limit.
 */
export async function setPrivateFileMbAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  const n = Number(formData.get("mb"));
  if (!service || !Number.isInteger(n) || n < 1 || n > PRIVATE_FILE_HARD_MAX_MB) back("bad-file-size");
  const { error } = await service!.from("credit_settings").insert({ max_private_file_mb: n, set_by: userId });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "file-size-set");
}

/** Create a workshop code for try mode, with its own credit (design §11.5). */
export async function createWorkshopAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  if (!service) back("no-service");
  const secret = process.env["RATE_LIMIT_SECRET"];
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const amount = amountOf(formData.get("amount"));
  const days = Number(formData.get("days"));
  const perBrowser = Number(formData.get("perBrowser") ?? 5);
  if (!secret || !name || !amount || !Number.isInteger(days) || days < 1 || days > 90 || !Number.isInteger(perBrowser) || perBrowser < 1 || perBrowser > 50) back("bad-workshop");
  const code = newWorkshopCode();
  const { error } = await service!.rpc("workshop_create", {
    p_actor: userId, p_name: name, p_code_hash: workshopCodeHash(normalizeWorkshopCode(code)!, secret!), p_amount: amount,
    p_expires: new Date(Date.now() + days * 86_400_000).toISOString(), p_per_browser: perBrowser,
  });
  if (error) back(failure(error));
  (await cookies()).set(NEW_WORKSHOP_COOKIE, `${name.slice(0, 60)}|${code}`, { httpOnly: true, secure: true, sameSite: "strict", maxAge: 120, path: "/admin/credit" });
  revalidatePath("/admin/credit");
  back("workshop-created");
}

export async function endWorkshopAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  if (!service) back("no-service");
  const { error } = await service!.rpc("workshop_end", { p_actor: userId, p_id: String(formData.get("workshop") ?? "") });
  revalidatePath("/admin/credit");
  back(error ? failure(error) : "workshop-ended");
}

/**
 * Fund try mode's budget for a month (ledger_demo_fund, migration 0051): credit that expires at that month's end. With
 * no budget for the current month try mode rests and shows the ready-made sample (blind round G9, C1).
 */
export async function fundDemoAction(formData: FormData): Promise<void> {
  const { userId, service } = await requireAdmin();
  if (!service) back("no-service");
  const amount = amountOf(formData.get("amount"));
  const month = String(formData.get("month") ?? "");
  if (!amount || !/^\d{4}-\d{2}$/.test(month)) back("bad-demo");
  const { error } = await service!.rpc("ledger_demo_fund", { p_actor: userId, p_month: `${month}-01`, p_amount: amount });
  revalidatePath("/admin/credit");
  back(error ? (/month has ended|bad amount/.test(error.message) ? "bad-demo" : failure(error)) : "demo-funded");
}
