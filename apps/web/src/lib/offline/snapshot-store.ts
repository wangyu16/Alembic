/**
 * Where offline courses live in the browser (Door F stage 2): their own database, apart from the changes kept on
 * this device (lib/device-save), so clearing the courses never touches a change that hasn't reached the course.
 */
import { defaultSettings, type CourseSnapshot, type OfflineSettings } from "./policy";

export interface SnapshotStore {
  get(packageId: string): Promise<CourseSnapshot | null>;
  put(s: CourseSnapshot): Promise<void>;
  delete(packageId: string): Promise<void>;
  list(): Promise<CourseSnapshot[]>;
  settings(): Promise<OfflineSettings>;
  putSettings(s: OfflineSettings): Promise<void>;
  /** Everything kept for offline use (signing out). */
  clear(): Promise<void>;
}

const copy = <T>(v: T): T => structuredClone(v);

export class MemorySnapshotStore implements SnapshotStore {
  readonly courses = new Map<string, CourseSnapshot>();
  private s: OfflineSettings | null = null;
  async get(id: string) { const c = this.courses.get(id); return c ? copy(c) : null; }
  async put(c: CourseSnapshot) { this.courses.set(c.packageId, copy(c)); }
  async delete(id: string) { this.courses.delete(id); }
  async list() { return [...this.courses.values()].map(copy); }
  async settings() { return this.s ? copy(this.s) : defaultSettings(); }
  async putSettings(s: OfflineSettings) { this.s = copy(s); }
  async clear() { this.courses.clear(); this.s = null; }
}

export const OFFLINE_DB = "alembic-offline";
const COURSES = "courses";
const SETTINGS = "settings";

export class IndexedDbSnapshotStore implements SnapshotStore {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(OFFLINE_DB, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(COURSES, { keyPath: "packageId" });
        req.result.createObjectStore(SETTINGS, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.db;
  }

  private async tx<T>(name: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const t = db.transaction(name, mode);
      const req = fn(t.objectStore(name));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  async get(id: string) { return ((await this.tx(COURSES, "readonly", (s) => s.get(id))) as CourseSnapshot | undefined) ?? null; }
  async put(c: CourseSnapshot) { await this.tx(COURSES, "readwrite", (s) => s.put(c)); }
  async delete(id: string) { await this.tx(COURSES, "readwrite", (s) => s.delete(id)); }
  async list() { return (await this.tx(COURSES, "readonly", (s) => s.getAll())) as CourseSnapshot[]; }
  async settings() { return ((await this.tx(SETTINGS, "readonly", (s) => s.get("settings"))) as OfflineSettings | undefined) ?? defaultSettings(); }
  async putSettings(v: OfflineSettings) { await this.tx(SETTINGS, "readwrite", (s) => s.put(v)); }
  async clear() {
    await this.tx(COURSES, "readwrite", (s) => s.clear());
    await this.tx(SETTINGS, "readwrite", (s) => s.clear());
  }
}
