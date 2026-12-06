/** Profile details (migration 0105): what a person may say about themselves, cleaned before it is saved. */
import { describe, expect, it } from "vitest";
import { BIO_MAX, cleanBio, cleanLine, cleanWebsite, isWebsiteProblem, titleLine, websiteLabel, WEBSITE_MAX } from "./profile-details";

describe("title and affiliation", () => {
  it("[PD.6] one line, hidden characters and runs of spaces become one space, cut to the limit; empty is none", () => {
    expect(cleanLine("  Associate   Professor ", 100)).toBe("Associate Professor");
    expect(cleanLine("Dean\nof\u202eScience\u200b", 100)).toBe("Dean of Science");
    expect(cleanLine("x".repeat(150), 100)).toHaveLength(100);
    expect(Array.from(cleanLine("😀".repeat(150), 100)!)).toHaveLength(100); // characters, as the database counts
    expect(cleanLine("   ", 100)).toBeNull();
    expect(cleanLine(null, 100)).toBeNull();
  });
});

describe("bio", () => {
  it("[PD.6] keeps line breaks, at most one empty line in a row, other hidden characters become spaces, at most 500", () => {
    expect(cleanBio("I teach chemistry.\r\n\r\n\r\n\r\nI like  plants.\tReally.")).toBe("I teach chemistry.\n\nI like plants. Really.");
    expect(cleanBio("a\u0007b\u202ec")).toBe("a b c");
    expect(cleanBio("  \n\n  ")).toBeNull();
    expect(Array.from(cleanBio("y".repeat(900))!)).toHaveLength(BIO_MAX);
  });
});

describe("web page", () => {
  it("[PD.7] accepts https addresses (written out in full); empty is none; a bare site name gets https://", () => {
    expect(cleanWebsite("")).toEqual({ ok: true, value: null });
    expect(cleanWebsite("  https://chem.example.edu/~wang ")).toEqual({ ok: true, value: "https://chem.example.edu/~wang" });
    expect(cleanWebsite("example.edu/me")).toEqual({ ok: true, value: "https://example.edu/me" });
    expect(cleanWebsite("example.edu:8443/me")).toEqual({ ok: true, value: "https://example.edu:8443/me" });
  });
  it("[PD.7] refuses anything else, with a plain reason", () => {
    expect(cleanWebsite("http://example.edu")).toEqual({ ok: false, problem: "not-https" });
    expect(cleanWebsite("javascript:alert(1)")).toEqual({ ok: false, problem: "not-https" });
    expect(cleanWebsite("mailto:me@example.edu")).toEqual({ ok: false, problem: "not-https" });
    expect(cleanWebsite("https://me:pw@example.edu")).toEqual({ ok: false, problem: "has-password" });
    expect(cleanWebsite("https://exa mple.edu")).toEqual({ ok: false, problem: "not-an-address" });
    expect(cleanWebsite("https://localhost/")).toEqual({ ok: false, problem: "not-an-address" });
    expect(cleanWebsite("https://example.edu/\u202e")).toEqual({ ok: false, problem: "not-an-address" });
    expect(cleanWebsite(`https://example.edu/${"a".repeat(WEBSITE_MAX)}`)).toEqual({ ok: false, problem: "too-long" });
    expect(isWebsiteProblem("not-https")).toBe(true);
    expect(isWebsiteProblem("toString")).toBe(false);
  });
  it("[PD.7] a link shows the site's name only, and nothing for an address that isn't https", () => {
    expect(websiteLabel("https://www.example.edu/people/wang")).toBe("example.edu");
    expect(websiteLabel("javascript:alert(1)")).toBeNull();
    expect(websiteLabel(null)).toBeNull();
    expect(titleLine({ title: "Associate Professor", affiliation: "University of Louisiana at Lafayette" })).toBe(
      "Associate Professor · University of Louisiana at Lafayette",
    );
    expect(titleLine({ title: null, affiliation: null })).toBeNull();
  });
});
