import { describe, expect, it } from "vitest";
import { assistantReleaseFor, knownAssistantReleases } from "@alembic/package-contract";
import { launchScript, RELEASE_GUIDE } from "./agent-orchestrator";

const SHA = "a".repeat(64);
const pins = JSON.stringify({ "oer-course@1": { version: "stand-in-1", sha256: SHA, bytes: 1234 } });

describe("the course type's release in a job (agent-runtime §20)", () => {
  it("[K1.50] a release is the operator's override, else the pinned one, else none; a malformed one is never used", () => {
    expect(assistantReleaseFor("oer-course@1")?.version).toMatch(/^coursewerk-/); // Coursewerk's pinned job release
    expect(assistantReleaseFor("other-type@1")).toBeNull();
    expect(assistantReleaseFor("oer-course@1", pins)).toEqual({ version: "stand-in-1", sha256: SHA, bytes: 1234 });
    for (const bad of [{ version: "x", sha256: "abc", bytes: 1 }, { version: "x y", sha256: SHA, bytes: 1 }, { version: "x", sha256: SHA, bytes: 0 }, { version: "x", sha256: SHA, bytes: 1e12 }]) {
      expect(assistantReleaseFor("oer-course@1", JSON.stringify({ "oer-course@1": bad })), JSON.stringify(bad)).toBeNull();
    }
    // An override that can't be read is ignored (the pinned one applies); a malformed entry for the type gives none.
    expect(assistantReleaseFor("oer-course@1", "{not json")).toEqual(assistantReleaseFor("oer-course@1"));
    expect(knownAssistantReleases(pins).map((r) => r.sha256)).toContain(SHA);
  });

  it("[K1.50] with a release, the job fetches it with its own headers from a file, checks the checksum, keeps it root-owned and read-only, links it as assistant/, and may run node", () => {
    const s = launchScript("cw_x", "aj-abcdefghijkl", 30, { sha256: SHA, bytes: 1234 });
    expect(s).toContain(`/api/agent/assistant/${SHA}`);
    expect(s).toContain("--max-filesize 1234");
    expect(s).toContain(`echo "${SHA}  $T/release.tgz" | sudo sha256sum -c --quiet -`);
    expect(s).toMatch(/-K "\$T\/curl\.cfg"/); // never the secret on a command line
    expect(s).not.toMatch(/curl[^\n]*-H "x-alembic-job-secret/);
    expect(s).toContain('sudo chown -R root:root "$T/x"');
    expect(s).toContain('sudo chmod -R a-w "$T/x"');
    expect(s).toContain(`ln -s "$C" /home/cw_x/jobs/aj-abcdefghijkl/assistant`);
    expect(s).toContain("Bash(node:*)");
    expect(s).toContain(RELEASE_GUIDE.trim());
    // The secret is still set when the release is fetched, and gone before the task is read.
    expect(s.indexOf("release.tgz")).toBeLessThan(s.indexOf("unset ALEMBIC_JOB_SECRET_VALUE"));
  });

  it("[K1.50] without a release, nothing is fetched and node isn't allowed", () => {
    const s = launchScript("cw_x", "aj-abcdefghijkl", 30, null);
    expect(s).not.toContain("/api/agent/assistant/");
    expect(s).not.toContain("Bash(node:*)");
    expect(s).not.toContain("assistant/");
  });
});

describe("long commands in a job", () => {
  it("[K1.43] a command may run up to 20 minutes (a type package's full check), inside the job's limit", () => {
    const s = launchScript("cw_x", "aj-abcdefghijkl", 30, null);
    expect(s).toContain("BASH_DEFAULT_TIMEOUT_MS=1200000");
    expect(s).toContain("BASH_MAX_TIMEOUT_MS=1200000");
  });
});
