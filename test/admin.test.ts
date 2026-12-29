import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { addDays, toLocal, weekday } from "../src/booking/time";
import { CallLog } from "../src/call/log";
import { addShop, prepare, setAdmins } from "./database";
import { hanako, sampleShop } from "./sample";

const ORIGIN = "https://shop.example";
const ADMIN = "owner@example.com";
const today = toLocal(Date.now(), "Asia/Tokyo").slice(0, 10);
const tuesday = addDays(today, 7 + ((9 - weekday(today)) % 7));

const send = (path: string, init: RequestInit = {}) =>
  exports.default.fetch(new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init }));

const cookieOf = (response: Response, name: string) =>
  response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];

/** Goes through the login with a stand-in for Google, which vouches for the given claims. */
async function logIn(claims: Record<string, unknown> = {}, next = "/admin/") {
  const start = await send(`/auth/login?next=${encodeURIComponent(next)}`);
  const google = new URL(start.headers.get("Location")!);
  const payload = {
    iss: "https://accounts.google.com",
    aud: "oauth-client",
    exp: Date.now() / 1000 + 600,
    nonce: google.searchParams.get("nonce"),
    email: ADMIN,
    email_verified: true,
    ...claims,
  };
  const id_token = `h.${btoa(JSON.stringify(payload))}.s`;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ id_token }));
  return send(`/auth/callback?code=c&state=${google.searchParams.get("state")}`, {
    headers: { Cookie: cookieOf(start, "__Host-login")! },
  });
}

let session: string;
const api = async (method: string, path: string, body?: unknown) => {
  const response = await send(`/api${path}`, {
    method,
    headers: { Cookie: session, Origin: ORIGIN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: response.status === 204 ? null : ((await response.json()) as any) };
};

beforeAll(async () => {
  await prepare(ADMIN);
  await addShop("salon", "admin-token-0123456789", { ...sampleShop, closedDates: [] });
  session = cookieOf(await logIn(), "__Host-session")!;
  vi.restoreAllMocks();
  await api("GET", "/me"); // Opens the shop with its first settings.
});
afterEach(() => vi.restoreAllMocks());

it("sends people to Google with this site's callback", async () => {
  const google = new URL((await send("/auth/login")).headers.get("Location")!);
  expect(google.host).toBe("accounts.google.com");
  expect(google.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
});

it("lets in an admin, and nobody else", async () => {
  const allowed = await logIn({ email: "Owner@Example.com" });
  expect(allowed.headers.get("Location")).toBe("/admin/");
  expect(cookieOf(allowed, "__Host-session")).toBeTruthy();

  const stranger = await logIn({ email: "stranger@example.com" });
  expect(stranger.headers.get("Location")).toBe("/admin/?login=not_allowed");
  expect(cookieOf(stranger, "__Host-session")).toBeUndefined();
});

it("lets anybody sign in to place calls, without opening the admin screens", async () => {
  const next = "/c/admin-token-0123456789";
  const response = await logIn({ email: "stranger@example.com" }, next);
  expect(response.headers.get("Location")).toBe(next);
  const Cookie = cookieOf(response, "__Host-session")!;
  expect((await send("/api/me", { headers: { Cookie } })).status).toBe(403);
  expect((await send("/api/shops/salon/calls", { headers: { Cookie } })).status).toBe(403);
});

it("does not lead people to other addresses after login", async () => {
  for (const next of ["https://elsewhere.example/", "//elsewhere.example", "/c/x"]) {
    expect((await send(`/auth/login?next=${encodeURIComponent(next)}`)).status).toBe(400);
  }
});

it.each([
  ["another app", { aud: "other-client" }],
  ["another login", { nonce: "other" }],
  ["another issuer", { iss: "https://elsewhere.example" }],
  ["the past", { exp: 1 }],
  ["an unverified address", { email_verified: false }],
])("refuses a token from %s", async (_, claims) => {
  expect((await logIn(claims)).headers.get("Location")).toBe("/admin/?login=failed");
});

it("refuses a callback that this browser did not start", async () => {
  const google = vi.spyOn(globalThis, "fetch");
  const response = await send("/auth/callback?code=c&state=x", { headers: { Cookie: "__Host-login=y.z" } });
  expect(response.headers.get("Location")).toBe("/admin/?login=failed");
  expect(google).not.toHaveBeenCalled();
});

it("keeps data from people who are not signed in, and from other sites", async () => {
  expect((await send("/api/me")).status).toBe(401);
  expect((await send("/api/shops/salon/calls", { headers: { Cookie: "__Host-session=guess" } })).status).toBe(401);
  const elsewhere = { Cookie: session, Origin: "https://elsewhere.example" };
  expect((await send("/api/shops/salon/config", { method: "PUT", headers: elsewhere, body: "{}" })).status).toBe(403);
});

it("ends a session on logout, and closes the screens to a removed admin", async () => {
  await setAdmins(`${ADMIN}, Second@example.com\n`);
  const enter = async () => cookieOf(await logIn({ email: "second@example.com" }), "__Host-session")!;
  const status = async (cookie: string) => (await send("/api/me", { headers: { Cookie: cookie } })).status;

  const first = await enter();
  expect(await status(first)).toBe(200);
  await send("/auth/logout", { method: "POST", headers: { Cookie: first, Origin: ORIGIN } });
  expect(await status(first)).toBe(401);

  const second = await enter();
  await setAdmins(ADMIN);
  expect(await status(second)).toBe(403);
});

it("lists the shops with their call links", async () => {
  expect((await api("GET", "/me")).body).toEqual({
    email: ADMIN,
    shops: [{ id: "salon", name: "Sample Salon", callPath: "/c/admin-token-0123456789" }],
  });
  expect((await api("GET", "/shops/nowhere/config")).status).toBe(404);
});

it("saves settings, and says what is wrong with bad ones", async () => {
  const { body: config } = await api("GET", "/shops/salon/config");
  const questions = [{ question: "カードは使えますか", answer: "使えます。" }];
  expect((await api("PUT", "/shops/salon/config", { ...config, questions })).status).toBe(200);
  expect((await api("GET", "/shops/salon/config")).body.questions).toEqual(questions);

  const bad = await api("PUT", "/shops/salon/config", { ...config, questions: [{ question: "", answer: "x" }] });
  expect(bad).toMatchObject({ status: 409, body: { error: "invalid_config" } });
  expect((await api("PUT", "/shops/salon/config", {})).body.error).toBe("invalid_config");
  expect((await api("GET", "/shops/salon/config")).body.questions).toEqual(questions);
});

it("adds, moves and cancels a booking, and closes time", async () => {
  const at = (time: string) => `${tuesday}T${time}`;
  const day = async () => (await api("GET", `/shops/salon/day?date=${tuesday}`)).body;
  const booked = await api("POST", "/shops/salon/bookings", { menuId: "color", startsAt: at("10:00"), ...hanako });
  expect(booked.body).toMatchObject({ startsAt: at("10:00"), staffName: "Aoki" });
  const path = `/shops/salon/bookings/${booked.body.bookingId}`;

  const block = await api("POST", "/shops/salon/blocks", { staffId: null, startsAt: at("15:00"), endsAt: at("16:00") });
  expect(block.status).toBe(200);
  expect((await api("PATCH", path, { startsAt: at("15:00") })).body.error).toBe("slot_unavailable");
  expect(await day()).toMatchObject({ bookings: [{ startsAt: at("10:00") }], blocks: [{ staffId: null }] });

  // The booking's own time counts as free when it is to be moved.
  const near = (booking: string) =>
    api("GET", `/shops/salon/openings?menu=color&staff=aoki&booking=${booking}&from=${tuesday}&to=${tuesday}&near=10:00`);
  expect((await near(booked.body.bookingId)).body[0].startsAt).toBe(at("10:00"));
  expect((await near("")).body[0].startsAt).not.toBe(at("10:00"));

  const { body: config } = await api("GET", "/shops/salon/config");
  const stranded = await api("POST", "/shops/salon/stranded", { ...config, closedDates: [tuesday] });
  expect(stranded.body).toMatchObject([{ bookingId: booked.body.bookingId }]);
  expect((await api("GET", "/shops/salon/config")).body).toEqual(config);

  const { blockId } = (await day()).blocks[0];
  expect((await api("DELETE", `/shops/salon/blocks/${blockId}`)).status).toBe(200);
  expect((await api("PATCH", path, { startsAt: at("15:00"), staffId: null })).body.startsAt).toBe(at("15:00"));
  expect((await api("DELETE", path)).status).toBe(200);
  expect(await day()).toEqual({ bookings: [], blocks: [] });
  expect((await api("GET", "/shops/salon/day?date=tomorrow")).status).toBe(404);
});

it("shows a call with its transcript and message, and marks the message done", async () => {
  await runInDurableObject(env.SHOP.getByName("salon"), (_shop, state) => {
    const log = new CallLog(state.storage);
    log.start("call-1", "web", null);
    log.add("call-1", "caller", "着付けはできますか");
    log.leaveMessage("call-1", "ヤマダ ハナコ", "09000000001", "着付けの相談");
    log.end("call-1", "completed");
  });
  expect((await api("GET", "/shops/salon/calls")).body).toMatchObject([{ callId: "call-1", bookings: [] }]);
  expect((await api("GET", "/shops/salon/calls/call-1")).body).toMatchObject({
    endReason: "completed",
    entries: [{ speaker: "caller", text: "着付けはできますか" }],
  });
  expect((await api("GET", "/shops/salon/calls/none")).status).toBe(404);

  const [message] = (await api("GET", "/shops/salon/messages")).body;
  expect(message).toMatchObject({ summary: "着付けの相談", doneAt: null });
  await api("PATCH", `/shops/salon/messages/${message.messageId}`, { done: true });
  expect((await api("GET", "/shops/salon/messages")).body[0].doneAt).toBeGreaterThan(0);
});

it("subscribes a browser to notifications only when a first one gets through", async () => {
  const { key } = (await api("GET", "/push")).body;
  expect(key).toHaveLength(87);
  // Any valid public key will do for a browser that is not there.
  const subscription = { endpoint: "https://push.example/a", keys: { p256dh: key, auth: "BTBZMqHH6r4Tts7J_aSIgg" } };
  const count = () => env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first<number>("n");

  expect((await api("POST", "/push", { ...subscription, endpoint: "http://push.example/a" })).status).toBe(400);
  const service = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("no", { status: 403 }));
  expect((await api("POST", "/push", subscription)).status).toBe(502);
  expect(await count()).toBe(0);

  service.mockImplementation(async () => new Response(null, { status: 201 }));
  expect((await api("POST", "/push", subscription)).status).toBe(204);
  expect(await count()).toBe(1);
  expect((await api("DELETE", "/push", { endpoint: subscription.endpoint })).status).toBe(204);
  expect(await count()).toBe(0);
});

it("connects a calendar only for an admin who granted everything, and never at login", async () => {
  const login = new URL((await send("/auth/login")).headers.get("Location")!);
  expect(login.searchParams.get("scope")).toBe("openid email");
  expect(login.searchParams.get("client_id")).toBe("oauth-client");
  expect((await send("/api/shops/salon/calendar/connect")).status).toBe(401);

  const finish = async (answer: Record<string, unknown>, cookie = session) => {
    const start = await send("/api/shops/salon/calendar/connect", { headers: { Cookie: session } });
    const google = new URL(start.headers.get("Location")!);
    expect(google.searchParams.get("client_id")).toBe("oauth-client");
    const claims = {
      iss: "https://accounts.google.com",
      aud: "oauth-client",
      exp: Date.now() / 1000 + 600,
      nonce: google.searchParams.get("nonce"),
      email: "calendars@example.com",
      email_verified: true,
    };
    const tokens = {
      id_token: `h.${btoa(JSON.stringify(claims))}.s`,
      refresh_token: "refresh",
      scope: google.searchParams.get("scope"),
      ...answer,
    };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).endsWith("/token")
        ? Response.json({ ...tokens, access_token: "a", expires_in: 3600 })
        : Response.json({ items: [{ id: "aoki@example.com", summary: "Aoki" }] }),
    );
    const Cookie = `${cookieOf(start, "__Host-login")}; ${cookie}`;
    const end = await send(`/auth/callback?code=c&state=${google.searchParams.get("state")}`, { headers: { Cookie } });
    return end.headers.get("Location");
  };

  expect(await finish({ scope: "openid email" })).toBe("/admin/?calendar=not_granted#settings");
  expect(await finish({}, "")).toBe("/admin/?calendar=failed#settings");
  expect((await api("GET", "/shops/salon/calendar")).body).toEqual({ state: null });

  expect(await finish({})).toBe("/admin/?calendar=connected#settings");
  expect((await api("GET", "/shops/salon/calendar")).body.state).toMatchObject({
    email: "calendars@example.com",
    calendars: [{ id: "aoki@example.com", name: "Aoki" }],
  });
  expect(JSON.stringify((await api("GET", "/shops/salon/calendar")).body)).not.toContain("refresh");

  const link = (links: unknown) => api("PUT", "/shops/salon/calendar", { links });
  expect((await link({ aoki: "other@example.com" })).status).toBe(409);
  expect((await link({ aoki: "aoki@example.com", baba: "" })).status).toBe(200);
  expect((await api("GET", "/shops/salon/calendar")).body.state.links).toEqual({ aoki: "aoki@example.com" });
  expect((await api("DELETE", "/shops/salon/calendar")).status).toBe(204);
  expect((await api("GET", "/shops/salon/calendar")).body).toEqual({ state: null });
});
