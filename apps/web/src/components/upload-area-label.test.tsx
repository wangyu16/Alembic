/**
 * Public places say so, every time (course-map-v3 §1 V7): every upload area outside Private carries "Public" with the
 * owner-agreed line; Private's upload areas say "Private: never published." A render test of the label, and a
 * source scan that each named area carries it (and that no new file picker appears without one).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PUBLIC_UPLOAD_LINE, UploadAreaLabel } from "./upload-area-label";

const SRC = join(__dirname, "..");
const STUDIO = "app/workspace/[packageId]/(studio)";
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");
const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");

describe("the upload area label (V7)", () => {
  it("public: the word Public and the owner-agreed line", () => {
    const html = renderToStaticMarkup(<UploadAreaLabel variant="public" />);
    expect(text(html)).toBe(`Public${PUBLIC_UPLOAD_LINE}`);
    expect(PUBLIC_UPLOAD_LINE).toBe("Anyone can download this from your course’s public GitHub repository once it is published.");
    expect(html).toContain('data-upload-label="public"');
  });

  it("private: Private: never published.", () => {
    const html = renderToStaticMarkup(<UploadAreaLabel variant="private" />);
    expect(text(html)).toBe("Private: never published.");
    expect(html).toContain('data-upload-label="private"');
    expect(text(html)).not.toMatch(/public/i);
  });
});

describe("each named upload area carries its label", () => {
  it("Pictures & media: Public (a drive of the public pictures' place, file-drive-v3; it labels itself by its place)", () => {
    expect(read(`${STUDIO}/assets/page.tsx`)).toMatch(/<MediaDrive [^>]*place=\{media\.view\}/);
    expect(read(`${STUDIO}/assets/assets-browser.tsx`)).toMatch(/<FileDrive /);
  });

  it("This semester → Past exams (public): named so, and Public on every term item's upload area (course-map-v3 §5)", () => {
    const src = read(`${STUDIO}/s/semester/page.tsx`);
    expect(src).toContain("Past exams (public)");
    expect(src).toContain('r.kind === "past-exams" ? " (public)"');
    // The item files are a drive (file-drive-v3) whose place is public: the drive labels itself by its place.
    expect(src).toMatch(/<FileDrive [^>]*testId="term-drive"/);
    expect(read("components/file-drive/file-drive.tsx")).toMatch(/<UploadAreaLabel variant=\{place\.visibility\}/);
  });

  it("Private → Files (a drive of the private place) and Private → Exams: Private: never published.", () => {
    const src = read(`${STUDIO}/course/private-panel.tsx`);
    expect(src).toMatch(/<PrivateFilesDrive /);
    expect(read(`${STUDIO}/course/private-files-drive.tsx`)).toMatch(/<FileDrive /);
    const exams = src.slice(src.indexOf("const examsBody"));
    expect(exams.slice(0, 200)).toMatch(/<UploadAreaLabel variant="private"/);
    expect(src).not.toMatch(/<UploadAreaLabel variant="public"/);
  });

  it("no other file picker in the course's pages without a label (whole-course bring-ins and the older course model apart)", () => {
    // Whole-course uploads (a course's zip to bring in or back from a computer) are not a place in the course.
    const APART = new Set([
      `${STUDIO}/course/handout-panel.tsx`,
      "app/workspace/[packageId]/_components/populate-package.tsx",
      // The older course model (ui-response.test.ts OLD_MODEL): v3 courses never reach it.
      "app/workspace/[packageId]/edit/studio-shell.tsx",
      "app/workspace/[packageId]/edit/current-collection-view.tsx",
      "app/workspace/[packageId]/edit/assets-collection-view.tsx",
      "app/workspace/[packageId]/edit/replace-file-button.tsx",
    ]);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith(".tsx") && !name.includes(".test.")) files.push(p);
      }
    };
    walk(join(SRC, "app/workspace/[packageId]"));
    const unlabeled = files.map((f) => relative(SRC, f))
      .filter((rel) => !APART.has(rel) && /type="file"/.test(read(rel)) && !/<UploadAreaLabel variant=/.test(read(rel)));
    expect(unlabeled).toEqual([]);
  });
});
