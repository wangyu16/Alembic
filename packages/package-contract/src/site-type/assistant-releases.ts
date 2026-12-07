/**
 * The type packages' assistant releases (agent-runtime-v3 §20): for a site type, the release of its own skills and
 * scripts that Alembic places read-only in every job, pinned by checksum. Alembic keeps the bytes (a private storage
 * bucket); this file only pins them. Written by `scripts/type-packages.ts assistant`. Pure.
 */
export interface AssistantRelease {
  /** The type package's release name, e.g. "assistant-1.0.0". */
  readonly version: string;
  /** sha256 of the release archive (.tar.gz), hex. */
  readonly sha256: string;
  readonly bytes: number;
}

/** Pinned releases by site type key (`type@major`). */
export const ASSISTANT_RELEASES: Readonly<Record<string, AssistantRelease>> = {
  // Coursewerk's job release, built by its scripts/pack_job_release.mjs from orz-coursewerk v1.0.6: v1.0.5 with Needs-you
  // questions in the instructor's words and one-click answers (the hand-in adds `digest.remaining`, additive) and every
  // answer of a digest recorded (v1.0.5's apply kept only the first of each digest). Never below v1.0.5 (compact records).
  "oer-course@1": {
    version: "coursewerk-1.4.1",
    sha256: "b1938ab7e54146caf0ea0c46653e3b1bc69bc5da3378bb31f3643f5a1ade9cb4",
    bytes: 10203424,
  },
};

/** The most an archive may be (the job fetches and unpacks it at start). */
export const ASSISTANT_MAX_BYTES = 200 * 1024 * 1024;

function valid(r: unknown): r is AssistantRelease {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return typeof x.version === "string" && /^[A-Za-z0-9._+-]{1,80}$/.test(x.version)
    && typeof x.sha256 === "string" && /^[0-9a-f]{64}$/.test(x.sha256)
    && typeof x.bytes === "number" && Number.isInteger(x.bytes) && x.bytes > 0 && x.bytes <= ASSISTANT_MAX_BYTES;
}

/**
 * The release a site type's jobs get: the operator's override (`ALEMBIC_ASSISTANT_PINS`, JSON by type key, e.g. a
 * stand-in on testing), else the pinned one, else none. A malformed override is ignored, never half-used.
 */
export function assistantReleaseFor(typeKey: string, override: string | undefined = undefined): AssistantRelease | null {
  if (override) {
    try {
      const o = JSON.parse(override) as Record<string, unknown>;
      if (o && typeof o === "object" && typeKey in o) return valid(o[typeKey]) ? (o[typeKey] as AssistantRelease) : null;
    } catch { /* ignored */ }
  }
  const pinned = ASSISTANT_RELEASES[typeKey];
  return pinned && valid(pinned) ? pinned : null;
}

/** Every release some job may fetch (the endpoint serves only these). */
export function knownAssistantReleases(override: string | undefined = undefined): AssistantRelease[] {
  const out = new Map<string, AssistantRelease>();
  for (const r of Object.values(ASSISTANT_RELEASES)) if (valid(r)) out.set(r.sha256, r);
  if (override) {
    try { for (const r of Object.values(JSON.parse(override) as Record<string, unknown>)) if (valid(r)) out.set(r.sha256, r); } catch { /* ignored */ }
  }
  return [...out.values()];
}
