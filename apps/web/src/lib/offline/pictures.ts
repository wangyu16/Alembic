/**
 * A kept course's pictures (Door F stage 2): in the browser's cache, under addresses that exist only on this device,
 * so the offline page can show them. Never fetched by the service worker; read only by the offline page.
 */
export const PICTURE_CACHE = "alembic-offline-pictures";
const PREFIX = "/__offline-pictures/";

export interface PictureCache {
  put(packageId: string, path: string, body: Blob): Promise<void>;
  get(packageId: string, path: string): Promise<Blob | null>;
  /** Every picture of a course. */
  deleteCourse(packageId: string): Promise<void>;
  clear(): Promise<void>;
}

/** The device-only address of a kept picture. */
export const pictureKey = (origin: string, packageId: string, path: string) =>
  `${origin}${PREFIX}${encodeURIComponent(packageId)}/${path.split("/").map(encodeURIComponent).join("/")}`;

/** On the browser's CacheStorage (passed in, so it is tested with a fake). */
export class CachePictureStore implements PictureCache {
  constructor(private readonly caches: CacheStorage, private readonly origin: string) {}
  private open() { return this.caches.open(PICTURE_CACHE); }
  async put(packageId: string, path: string, body: Blob) {
    await (await this.open()).put(pictureKey(this.origin, packageId, path), new Response(body, { headers: { "content-type": body.type || "application/octet-stream" } }));
  }
  async get(packageId: string, path: string) {
    const r = await (await this.open()).match(pictureKey(this.origin, packageId, path));
    return r ? r.blob() : null;
  }
  async deleteCourse(packageId: string) {
    const c = await this.open();
    const start = `${this.origin}${PREFIX}${encodeURIComponent(packageId)}/`;
    for (const req of await c.keys()) if (req.url.startsWith(start)) await c.delete(req);
  }
  async clear() { await this.caches.delete(PICTURE_CACHE); }
}

export class MemoryPictureStore implements PictureCache {
  readonly m = new Map<string, Blob>();
  async put(packageId: string, path: string, body: Blob) { this.m.set(`${packageId}:${path}`, body); }
  async get(packageId: string, path: string) { return this.m.get(`${packageId}:${path}`) ?? null; }
  async deleteCourse(packageId: string) { for (const k of [...this.m.keys()]) if (k.startsWith(`${packageId}:`)) this.m.delete(k); }
  async clear() { this.m.clear(); }
}
