import { env } from "cloudflare:workers";
import { adminSecretsStore, applyD1Migrations, type D1Migration } from "cloudflare:test";
import { inject } from "vitest";
import { hash } from "../src/admin/auth";
import { sampleShop } from "./sample";

declare module "vitest" {
  interface ProvidedContext {
    migrations: D1Migration[];
  }
}

/** Creates the tables and the shared keys. */
export async function prepare(admins = ""): Promise<void> {
  await applyD1Migrations(env.DB, inject("migrations"));
  await setAdmins(admins);
  await setSharedKey(env.SHARED_GOOGLE_CLIENT_ID, "login-client");
  await setSharedKey(env.SHARED_GOOGLE_CLIENT_SECRET, "sample");
  await setSharedKey(env.SHARED_SONIOX_API_KEY, "sample");
}

/** Takes the list as it is typed: addresses with commas or line breaks between them. */
export const setAdmins = (list: string) => setSharedKey(env.ADMIN_EMAILS, list);

async function setSharedKey(binding: SecretsStoreSecret, value: string): Promise<void> {
  using store = adminSecretsStore(binding);
  await store.create(value);
}

/** Signs somebody in and returns the cookie to send. */
export async function signIn(email: string): Promise<string> {
  const token = `session of ${email}`;
  await env.DB.prepare("INSERT INTO sessions (token_hash, email, expires_at) VALUES (?, ?, ?)")
    .bind(await hash(token), email, Date.now() + 60_000)
    .run();
  return `__Host-session=${token}`;
}

export async function addShop(id: string, token: string, config = sampleShop) {
  await env.DB.prepare("INSERT INTO shops (id, call_token, initial_config) VALUES (?, ?, ?)")
    .bind(id, token, JSON.stringify(config))
    .run();
}
