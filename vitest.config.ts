import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const vapidKey = JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey));

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests never reach the real service: nothing listens on this port.
      miniflare: {
        bindings: {
          OMNIO_URL: "http://127.0.0.1:9",
          SONIOX_API_KEY: "sample",
          GOOGLE_CLIENT_ID: "sample-client",
          GOOGLE_CLIENT_SECRET: "sample",
          VAPID_KEY: vapidKey,
        },
      },
    }),
  ],
  test: { provide: { migrations: await readD1Migrations("migrations") } },
}));
