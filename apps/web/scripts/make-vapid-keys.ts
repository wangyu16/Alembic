/**
 * Prints a new VAPID key pair for web push (docs/specs/v3/web-push-v3.md): one pair per
 * environment. It only prints; put the values where that environment's secrets live.
 *
 *   node --experimental-strip-types apps/web/scripts/make-vapid-keys.ts
 *
 * VAPID_PUBLIC_KEY and NEXT_PUBLIC_VAPID_PUBLIC_KEY are the same value (the web app
 * hands it to browsers; the worker signs with the pair). VAPID_PRIVATE_KEY is a secret.
 */
import { generateKeyPairSync } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pub = publicKey.export({ format: "jwk" });
const priv = privateKey.export({ format: "jwk" });
// The public key as browsers want it: the uncompressed point (0x04 ‖ x ‖ y), base64url.
const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x!, "base64url"), Buffer.from(pub.y!, "base64url")]);

console.log(`VAPID_PUBLIC_KEY=${raw.toString("base64url")}`);
console.log(`NEXT_PUBLIC_VAPID_PUBLIC_KEY=${raw.toString("base64url")}`);
console.log(`VAPID_PRIVATE_KEY=${priv.d}`);
console.log("VAPID_SUBJECT=mailto:<the contact address for this site>");
