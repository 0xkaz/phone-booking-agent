import { env } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { inject } from "vitest";
import { hash } from "../src/admin/auth";
import { sampleShop } from "./sample";

declare module "vitest" {
  interface ProvidedContext {
    migrations: D1Migration[];
  }
}

export const migrateDatabase = () => applyD1Migrations(env.DB, inject("migrations"));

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
