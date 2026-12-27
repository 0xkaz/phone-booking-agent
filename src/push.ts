import { adminEmails } from "./admin/admins";

/** Web Push: notifications to a browser that has asked for them, even while it is closed. */

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Notice {
  title: string;
  body: string;
  /** Where a tap leads, inside /admin/. */
  hash: string;
}

const SECONDS_TO_KEEP = 24 * 60 * 60;
const RECORD_SIZE = 4096;
const encoder = new TextEncoder();

export function isSubscription(value: unknown): value is PushSubscription {
  const { endpoint, keys } = (value ?? {}) as Partial<PushSubscription>;
  try {
    return (
      new URL(endpoint!).protocol === "https:" &&
      fromBase64Url(keys!.p256dh).length === 65 &&
      fromBase64Url(keys!.auth).length === 16
    );
  } catch {
    return false;
  }
}

/** The key a browser needs to subscribe, or null if notifications are not set up. */
export function publicKey(env: Env): string | null {
  try {
    const { x, y } = JSON.parse(env.VAPID_KEY) as JsonWebKey;
    return toBase64Url(concat(new Uint8Array([4]), fromBase64Url(x!), fromBase64Url(y!)));
  } catch {
    return null;
  }
}

/** Notifies every admin's subscribed browsers, and forgets those that have unsubscribed. */
export async function notifyAdmins(notice: Notice, env: Env): Promise<void> {
  const [{ results }, admins] = await Promise.all([
    env.DB.prepare("SELECT endpoint, p256dh, auth, email FROM push_subscriptions").all<{
      endpoint: string;
      p256dh: string;
      auth: string;
      email: string;
    }>(),
    adminEmails(env),
  ]);
  await Promise.all(
    results
      .filter(({ email }) => admins.has(email))
      .map(({ endpoint, p256dh, auth }) =>
        push({ endpoint, keys: { p256dh, auth } }, notice, env).catch((error: unknown) =>
          console.error("could not notify", error),
        ),
      ),
  );
}

export async function push(subscription: PushSubscription, notice: Notice, env: Env): Promise<void> {
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: await authorization(new URL(subscription.endpoint).origin, env),
      "Content-Encoding": "aes128gcm",
      TTL: String(SECONDS_TO_KEEP),
      Urgency: "high",
    },
    body: await encrypt(JSON.stringify(notice), subscription.keys),
  });
  if (response.status === 404 || response.status === 410) {
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(subscription.endpoint).run();
  } else if (!response.ok) {
    throw new Error(`push service answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
}

/** Tells the push service who is sending (RFC 8292). */
async function authorization(audience: string, env: Env): Promise<string> {
  const part = (value: unknown) => toBase64Url(encoder.encode(JSON.stringify(value)));
  const claims = { aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: env.PUBLIC_URL };
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const { kty, crv, x, y, d } = JSON.parse(env.VAPID_KEY) as JsonWebKey;
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const key = await crypto.subtle.importKey("jwk", { kty, crv, x, y, d }, algorithm, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(unsigned));
  return `vapid t=${unsigned}.${toBase64Url(new Uint8Array(signature))}, k=${publicKey(env)}`;
}

/** Encrypts a message so that only the subscribed browser can read it (RFC 8291). */
async function encrypt(text: string, keys: PushSubscription["keys"]): Promise<Uint8Array> {
  const receiver = fromBase64Url(keys.p256dh);
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const pair = (await crypto.subtle.generateKey(curve, true, ["deriveBits"])) as CryptoKeyPair;
  const sender = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const receiverKey = await crypto.subtle.importKey("raw", receiver, curve, false, []);
  // The Workers types name this field "$public"; the runtime takes the standard name.
  const agreement = { name: "ECDH", public: receiverKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const shared = new Uint8Array(await crypto.subtle.deriveBits(agreement, pair.privateKey, 256));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const info = concat(encoder.encode("WebPush: info\0"), receiver, sender);
  const secret = await hkdf(fromBase64Url(keys.auth), shared, info, 32);
  const contentKey = await hkdf(salt, secret, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, secret, encoder.encode("Content-Encoding: nonce\0"), 12);

  const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  // The 2 marks the last record.
  const plain = concat(encoder.encode(text), new Uint8Array([2]));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, plain));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, size, new Uint8Array([sender.length]), sender, sealed);
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    whole.set(part, offset);
    offset += part.length;
  }
  return whole;
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}
