/**
 * age encryption of backup files (age-encryption: the reference TypeScript implementation by age's author; files are
 * the standard age format, so `age -d -i key.txt file.age` or `rage` decrypt them as well). Streams, so a dump is never
 * held in memory whole. The VM holds only the public key (age1…); the private key (AGE-SECRET-KEY-1…) stays with the
 * owner and is used only by the restore drill on the Mac.
 */
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { Decrypter, Encrypter } from "age-encryption";

export const RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;

export function checkRecipient(r: string | undefined): string {
  const v = (r ?? "").trim();
  if (!RECIPIENT.test(v)) throw new Error("BACKUP_AGE_RECIPIENT must be an age public key (age1…, 62 characters); never the private key");
  return v;
}

/** The secret key in an age identity file (comment lines allowed, as age-keygen writes them). */
export function identityFromFile(path: string): string {
  const line = readFileSync(path, "utf8").split(/\r?\n/).map((l) => l.trim()).find((l) => l.startsWith("AGE-SECRET-KEY-1"));
  if (!line) throw new Error(`${path} holds no age secret key (AGE-SECRET-KEY-1…)`);
  return line;
}

export async function encryptFile(input: string, output: string, recipient: string): Promise<void> {
  const e = new Encrypter();
  e.addRecipient(checkRecipient(recipient));
  const out = await e.encrypt(Readable.toWeb(createReadStream(input)) as ReadableStream<Uint8Array>);
  await out.pipeTo(Writable.toWeb(createWriteStream(output, { mode: 0o600 })));
}

export async function decryptFile(input: string, output: string, identity: string): Promise<void> {
  const d = new Decrypter();
  d.addIdentity(identity);
  const out = await d.decrypt(Readable.toWeb(createReadStream(input)) as ReadableStream<Uint8Array>);
  await out.pipeTo(Writable.toWeb(createWriteStream(output, { mode: 0o600 })));
}
