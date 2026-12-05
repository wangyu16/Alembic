import { knownAssistantReleases } from "@alembic/package-contract";
import { sandboxJob } from "@/lib/agent-endpoint";
import { directDb } from "@/lib/db";
import { createServiceClient } from "@/lib/supabase/service";

export const dynamic = "force-dynamic";

/** The private bucket the releases are kept in (migration 0077). */
const ASSISTANT_BUCKET = "assistant-releases";

const no = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/**
 * A course type's assistant release, for a job starting in a sandbox (agent-runtime §20): only a running job's own
 * sandbox may fetch it, and only a release some site type pins (by checksum). The sandbox checks the checksum again.
 */
export async function GET(req: Request, { params }: { params: Promise<{ sha: string }> }) {
  const { sha } = await params;
  const sql = directDb();
  if (!sql) return no(503, "not available");
  if (!(await sandboxJob(req, sql))) return no(401, "not a running job");
  const release = knownAssistantReleases(process.env["ALEMBIC_ASSISTANT_PINS"]).find((r) => r.sha256 === sha);
  if (!release) return no(404, "no such release");
  const admin = createServiceClient();
  if (!admin) return no(503, "not available");
  const { data, error } = await admin.storage.from(ASSISTANT_BUCKET).download(`${sha}.tar.gz`);
  if (error || !data) return no(404, "the release isn't stored");
  if (data.size !== release.bytes) return no(500, "the stored release has the wrong size");
  return new Response(data.stream(), {
    headers: { "content-type": "application/gzip", "content-length": String(release.bytes), "x-checksum-sha256": sha, "cache-control": "no-store" },
  });
}
