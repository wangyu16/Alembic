/**
 * The installed app's manifest (Door F, offline-v3.md "The installed app", claim I0): what Chrome, Edge and Android
 * require to offer installing, and that every icon named is a real file of the size it says.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "./manifest";

const PUBLIC = resolve(__dirname, "../../public");
/** A PNG's width and height, from its header. */
function pngSize(path: string): [number, number] {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString("ascii")).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe("I0: the manifest makes Alembic installable", () => {
  const m = manifest();
  it("has a name, a short name, a start page inside its scope, standalone display and colours", () => {
    expect(m.name).toBe("Alembic");
    expect(m.short_name).toBe("Alembic");
    expect(m.id).toBe("/workspace");
    expect(m.start_url).toBe("/workspace");
    expect(m.start_url!.startsWith(m.scope!)).toBe(true);
    expect(m.display).toBe("standalone");
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect((m as { prefer_related_applications?: boolean }).prefer_related_applications).not.toBe(true);
  });
  it("has 192 and 512 PNG icons, maskable ones too, each a real file of its size", () => {
    const icons = m.icons ?? [];
    for (const size of ["192x192", "512x512"]) {
      expect(icons.some((i) => i.sizes === size && i.type === "image/png" && (i.purpose ?? "any") === "any")).toBe(true);
      expect(icons.some((i) => i.sizes === size && i.type === "image/png" && i.purpose === "maskable")).toBe(true);
    }
    for (const i of icons) {
      const file = resolve(PUBLIC, `.${i.src}`);
      const svgIcon = i.src === "/icon.svg";
      expect(svgIcon || existsSync(file), i.src).toBe(true);
      if (i.type === "image/png") {
        const [w, h] = pngSize(file);
        expect(`${w}x${h}`).toBe(i.sizes);
      }
    }
    expect(pngSize(resolve(PUBLIC, "icons/apple-touch-icon.png"))).toEqual([180, 180]);
  });
  it("its shortcuts stay inside the app, and one opens the courses on this device without a connection", () => {
    const urls = (m.shortcuts ?? []).map((s) => s.url);
    for (const u of urls) expect(u.startsWith("/")).toBe(true);
    expect(urls).toContain("/offline");
  });
});
