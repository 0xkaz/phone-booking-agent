import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import { CallLog } from "../src/call/log";
import { addShop, prepare, signIn } from "./database";
import { sampleShop } from "./sample";

const TOKEN = "sample-token-0123456789";
const get = (path: string, headers?: HeadersInit, redirect?: RequestInit["redirect"]) =>
  exports.default.fetch(new Request(`https://shop.example${path}`, { headers, redirect }));
let caller: string;
const dial = (token: string, cookie = caller, origin = "https://shop.example") =>
  get(`/c/${token}/socket`, { Upgrade: "websocket", Origin: origin, Cookie: cookie });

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
  await prepare("admin@example.com");
  caller = await signIn("caller@example.com");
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
  expect(await (await get(`/c/${TOKEN}/shop`)).json()).toEqual({
    name: "Sample Salon",
    phone: "03-0000-0000",
    account: null,
  });
});

it("refuses calls placed from other sites", async () => {
  expect((await dial(TOKEN, caller, "https://elsewhere.example")).status).toBe(403);
});

it("ends the call at once when the shop is out of calls for the day", async () => {
  expect(await endReason(await dial("full-token-0123456789"))).toBe("call_limit");
  const calls = await env.SHOP.getByName("full-shop").listCalls(5);
  expect(calls).toMatchObject([{ account: "caller@example.com", endReason: "call_limit", interactionId: null }]);
});

it("ends the call as failed, and records it, when Omnio cannot be reached", async () => {
  expect(await endReason(await dial(TOKEN))).toBe("failed");
  const calls = await env.SHOP.getByName("page-shop").listCalls(5);
  expect(calls).toMatchObject([{ line: "web", account: "caller@example.com", endReason: "failed" }]);
});

it("places calls only for people who are signed in", async () => {
  expect((await dial(TOKEN, "")).status).toBe(401);
  // Saying who you are is not enough: only the Worker may set this.
  const forged = { Upgrade: "websocket", Origin: "https://shop.example", "X-Caller-Account": "a@example.com" };
  expect((await get(`/c/${TOKEN}/socket`, forged)).status).toBe(401);
});

it("allows an account three served calls a day, and an admin any number", async () => {
  const somebody = await signIn("somebody@example.com");
  const admin = await signIn("admin@example.com");
  const shop = env.SHOP.getByName("page-shop");
  const callsLeft = async (cookie: string) => {
    const page = (await (await get(`/c/${TOKEN}/shop`, { Cookie: cookie })).json()) as { account: { callsLeft: number } };
    return page.account.callsLeft;
  };
  const serve = (account: string, times: number) =>
    runInDurableObject(shop, (_shop, state) => {
      const log = new CallLog(state.storage);
      for (let i = 0; i < times; i++) {
        const id = crypto.randomUUID();
        log.start(id, "web", null, account);
        log.connected(id, "i");
        log.end(id, "completed");
      }
    });

  expect(await endReason(await dial(TOKEN, somebody))).toBe("failed");
  expect(await callsLeft(somebody)).toBe(3);
  await serve("somebody@example.com", 3);
  expect(await callsLeft(somebody)).toBe(0);
  expect(await endReason(await dial(TOKEN, somebody))).toBe("account_limit");
  expect(await shop.listCalls(1)).toMatchObject([{ account: "somebody@example.com", endReason: "account_limit" }]);
  expect(await callsLeft(caller)).toBe(3);

  await serve("admin@example.com", 3);
  expect(await callsLeft(admin)).toBeNull();
  expect(await endReason(await dial(TOKEN, admin))).toBe("failed");
});

it("leads /try to the call page of the public shop", async () => {
  expect((await get("/try")).status).toBe(404);
  await addShop("sample", "open-token-0123456789");
  expect((await get("/try", {}, "manual")).headers.get("Location")).toBe("https://shop.example/c/open-token-0123456789");
});
