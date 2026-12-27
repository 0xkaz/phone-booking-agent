import { env } from "cloudflare:workers";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { notifyAdmins, publicKey } from "../src/push";
import { migrateDatabase } from "./database";

// The example of RFC 8291, appendix A.
const BROWSER = {
  publicKey: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  privateKey: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const EXAMPLE =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

const text = (value: string) => new TextEncoder().encode(value);
const bytes = (value: string) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const base64Url = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const join = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((part) => [...part]));

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, data));
}

/** Opens a message the way a browser does, following the steps in the RFC. */
async function open(message: Uint8Array): Promise<string> {
  const [salt, sender, sealed] = [message.slice(0, 16), message.slice(21, 86), message.slice(86)];
  const receiver = bytes(BROWSER.publicKey);
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: base64Url(receiver.slice(1, 33)),
    y: base64Url(receiver.slice(33)),
    d: BROWSER.privateKey,
  };
  const own = await crypto.subtle.importKey("jwk", jwk, curve, false, ["deriveBits"]);
  const other = await crypto.subtle.importKey("raw", sender, curve, false, []);
  const agreement = { name: "ECDH", public: other } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const shared = new Uint8Array(await crypto.subtle.deriveBits(agreement, own, 256));

  const one = new Uint8Array([1]);
  const first = await hmac(bytes(BROWSER.auth), shared);
  const secret = await hmac(first, join(text("WebPush: info\0"), receiver, sender, one));
  const second = await hmac(salt, secret);
  const contentKey = (await hmac(second, join(text("Content-Encoding: aes128gcm\0"), one))).slice(0, 16);
  const nonce = (await hmac(second, join(text("Content-Encoding: nonce\0"), one))).slice(0, 12);
  const aes = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aes, sealed));
  expect(plain.at(-1)).toBe(2);
  return new TextDecoder().decode(plain.slice(0, -1));
}

const NOTICE = { title: "Sample Salon", body: "新しい予約", hash: "#today" };
const subscribe = (endpoint: string, email: string) =>
  env.DB.prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth, email) VALUES (?, ?, ?, ?)")
    .bind(endpoint, BROWSER.publicKey, BROWSER.auth, email)
    .run();

beforeAll(async () => {
  await migrateDatabase();
  await env.DB.prepare("INSERT INTO admins (email) VALUES ('owner@example.com')").run();
  await subscribe("https://push.example/current", "owner@example.com");
  await subscribe("https://push.example/gone", "owner@example.com");
  await subscribe("https://push.example/removed-admin", "former@example.com");
});
afterEach(() => vi.restoreAllMocks());

it("opens the example of the standard, so that the next test can be trusted", async () => {
  expect(await open(bytes(EXAMPLE))).toBe("When I grow up, I want to be a watermelon");
});

it("sends admins a signed message that only their browser can read, and forgets browsers that left", async () => {
  const requests = new Map<string, RequestInit>();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    requests.set(String(url), init as RequestInit);
    return new Response(null, { status: String(url).endsWith("gone") ? 410 : 201 });
  });
  await notifyAdmins(NOTICE, env);

  expect([...requests.keys()].sort()).toEqual(["https://push.example/current", "https://push.example/gone"]);
  const { headers, body } = requests.get("https://push.example/current")!;
  expect(JSON.parse(await open(body as Uint8Array))).toEqual(NOTICE);

  const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec((headers as Record<string, string>).Authorization!)!;
  expect(key).toBe(publicKey(env));
  const [head, claims, signature] = token!.split(".") as [string, string, string];
  expect(JSON.parse(atob(claims))).toMatchObject({ aud: "https://push.example" });
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const verifier = await crypto.subtle.importKey("raw", bytes(key!), algorithm, false, ["verify"]);
  const signed = text(`${head}.${claims}`);
  expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifier, bytes(signature), signed)).toBe(true);

  const { results } = await env.DB.prepare("SELECT endpoint FROM push_subscriptions ORDER BY endpoint").all();
  expect(results.map((r) => r.endpoint)).not.toContain("https://push.example/gone");
});
