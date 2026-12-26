import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, expect, inject, it } from "vitest";
import { sampleShop } from "./sample";

declare module "vitest" {
  interface ProvidedContext {
    migrations: D1Migration[];
  }
}

const TOKEN = "sample-token-0123456789";
const get = (path: string, headers?: HeadersInit) =>
  exports.default.fetch(new Request(`https://shop.example${path}`, { headers }));
const dial = (token: string, origin = "https://shop.example") =>
  get(`/c/${token}/socket`, { Upgrade: "websocket", Origin: origin });

async function addShop(id: string, token: string, config = sampleShop) {
  await env.DB.prepare("INSERT INTO shops (id, call_token, initial_config) VALUES (?, ?, ?)")
    .bind(id, token, JSON.stringify(config))
    .run();
}

/** Waits for the reason the server gives when it ends the call. */
async function endReason(response: Response): Promise<string> {
  const socket = response.webSocket!;
  const ended = new Promise<string>((resolve) => {
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data as string) as { type: string; reason: string };
      if (message.type === "ended") resolve(message.reason);
    });
  });
  socket.accept();
  return ended;
}

beforeAll(async () => {
  await applyD1Migrations(env.DB, inject("migrations"));
  await addShop("page-shop", TOKEN);
  await addShop("full-shop", "full-token-0123456789", { ...sampleShop, maxCallsPerDay: 0 });
});

it("serves the call page only at the shop's link", async () => {
  const page = await get(`/c/${TOKEN}`);
  expect(page.status).toBe(200);
  expect(page.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(page.headers.get("X-Robots-Tag")).toBe("noindex");
  expect(await page.text()).toContain("電話をかける");
  expect((await get("/c/wrong-token-0123456789")).status).toBe(404);
  expect((await get("/")).status).toBe(404);
});

it("tells the page the shop's name and number, and nothing else", async () => {
  expect(await (await get(`/c/${TOKEN}/shop`)).json()).toEqual({ name: "Sample Salon", phone: "03-0000-0000" });
});

it("refuses calls placed from other sites", async () => {
  expect((await dial(TOKEN, "https://elsewhere.example")).status).toBe(403);
});

it("ends the call at once when the shop is out of calls for the day", async () => {
  expect(await endReason(await dial("full-token-0123456789"))).toBe("call_limit");
});

it("ends the call as failed, and records it, when Omnio cannot be reached", async () => {
  expect(await endReason(await dial(TOKEN))).toBe("failed");
  const calls = await env.SHOP.getByName("page-shop").listCalls(5);
  expect(calls).toMatchObject([{ line: "web", endReason: "failed" }]);
});
