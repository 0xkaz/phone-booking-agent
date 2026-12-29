import type { ShopConfig } from "../booking/config";
import type { ChangeRequest, NewBlock, OpeningsQuery, Result } from "../booking/types";
import type { Shop } from "../shop";
import { isSubscription, publicKey, push } from "../push";
import { finishLogin, logOut, signedIn, startCalendar, startLogin } from "./auth";

const LIST_LIMIT = 200;

interface ShopRow {
  id: string;
  call_token: string;
  initial_config: string;
}

/** Everything the admin screens use: /auth/* to sign in and /api/* for data. */
export async function handleAdmin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/auth/login") return startLogin(url, env);
  if (url.pathname === "/auth/callback") return finishLogin(request, env);

  const reading = request.method === "GET";
  // Together with the SameSite cookie, this keeps other sites from acting as the admin.
  if (!reading && request.headers.get("Origin") !== url.origin) return problem(403, "forbidden");
  if (url.pathname === "/auth/logout" && request.method === "POST") return logOut(request, env);

  const user = await signedIn(request, env);
  if (!user) return problem(401, "signed_out");
  if (!user.admin) return problem(403, "not_allowed");
  if (url.pathname === "/api/me" && reading) return Response.json({ email: user.email, shops: await listShops(env) }, NO_STORE);

  if (url.pathname === "/api/push") return handlePush(request, user.email, env);

  const [, shopId, resource, id] = /^\/api\/shops\/([\w-]+)\/(\w+)(?:\/([\w-]+))?$/.exec(url.pathname) ?? [];
  if (!shopId) return problem(404, "not_found");
  const row = await env.DB.prepare("SELECT * FROM shops WHERE id = ?").bind(shopId).first<ShopRow>();
  if (!row) return problem(404, "not_found");
  if (resource === "calendar" && id === "connect" && reading) return startCalendar(url, row.id, env);
  const shop = env.SHOP.getByName(row.id);

  const body = reading || request.method === "DELETE" ? null : await bodyOf(request);
  if (body === undefined) return problem(400, "invalid_input");
  return route(`${request.method} ${resource}${id ? "/id" : ""}`, shop, id ?? "", body, url.searchParams);
}

/** Notifications: the key to subscribe with, and subscribing and unsubscribing a browser. */
async function handlePush(request: Request, email: string, env: Env): Promise<Response> {
  if (request.method === "GET") return Response.json({ key: publicKey(env) }, NO_STORE);
  const body = await bodyOf(request);
  if (request.method === "DELETE") {
    const endpoint = String((body as { endpoint?: unknown } | undefined)?.endpoint);
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
    return new Response(null, { status: 204 });
  }
  if (request.method !== "POST" || !isSubscription(body)) return problem(400, "invalid_input");
  try {
    await push(body, { title: "通知を始めました", body: "予約や折り返しが入ると、このように届きます。", hash: "#today" }, env);
  } catch (error) {
    console.error("could not send the first notification", error);
    return problem(502, "push_failed");
  }
  await env.DB.prepare("INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth, email) VALUES (?, ?, ?, ?)")
    .bind(body.endpoint, body.keys.p256dh, body.keys.auth, email)
    .run();
  return new Response(null, { status: 204 });
}

/** The JSON object in the request, or undefined. */
async function bodyOf(request: Request): Promise<object | undefined> {
  const body: unknown = await request.json().catch(() => undefined);
  return typeof body === "object" && body !== null ? body : undefined;
}

async function route(
  action: string,
  shop: DurableObjectStub<Shop>,
  id: string,
  body: unknown,
  query: URLSearchParams,
): Promise<Response> {
  switch (action) {
    case "GET config":
      return found(await shop.getConfig());
    case "PUT config":
      return outcome(await shop.configure(body as ShopConfig));
    case "POST stranded":
      return outcome(await shop.strandedBy(body as ShopConfig));
    case "GET openings":
      return outcome(await shop.openingsForShop(openingsQuery(query)));
    case "GET day":
      return found(await shop.getDay(query.get("date") ?? ""));
    case "GET calls":
      return found(await shop.listCalls(LIST_LIMIT));
    case "GET calls/id":
      return found(await shop.getCall(id));
    case "GET messages":
      return found(await shop.listMessages(LIST_LIMIT));
    case "PATCH messages/id":
      await shop.setMessageDone(id, (body as { done?: unknown }).done === true);
      return new Response(null, { status: 204 });
    case "POST bookings":
      return outcome(await shop.addBooking(body as Parameters<Shop["addBooking"]>[0]));
    case "PATCH bookings/id":
      return outcome(await shop.change({ ...(body as Omit<ChangeRequest, "bookingId">), bookingId: id }));
    case "DELETE bookings/id":
      return outcome(await shop.cancel(id));
    case "POST blocks":
      return outcome(await shop.addBlock(body as NewBlock));
    case "DELETE blocks/id":
      return outcome(await shop.removeBlock(id));
    case "GET calendar":
      return Response.json({ state: await shop.getCalendar() }, NO_STORE);
    case "PUT calendar":
      return outcome(await shop.linkCalendars((body as { links?: unknown }).links));
    case "POST calendar/id":
      return Response.json(await shop.syncCalendar(), NO_STORE);
    case "DELETE calendar":
      await shop.disconnectCalendar();
      return new Response(null, { status: 204 });
    default:
      return problem(404, "not_found");
  }
}

function openingsQuery(query: URLSearchParams): OpeningsQuery {
  const text = (key: string) => query.get(key) || undefined;
  return {
    menuId: text("menu") ?? "",
    staffId: text("staff"),
    bookingId: text("booking"),
    fromDate: text("from") ?? "",
    toDate: text("to"),
    near: text("near"),
    limit: 3,
  };
}

async function listShops(env: Env) {
  const { results } = await env.DB.prepare("SELECT * FROM shops ORDER BY id").all<ShopRow>();
  return Promise.all(
    results.map(async (row) => {
      const config = await env.SHOP.getByName(row.id).open(JSON.parse(row.initial_config) as ShopConfig);
      return { id: row.id, name: config.name, callPath: `/c/${row.call_token}` };
    }),
  );
}

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

function found(value: unknown): Response {
  return value === null ? problem(404, "not_found") : Response.json(value, NO_STORE);
}

function outcome(result: Result<unknown>): Response {
  return result.ok ? Response.json(result.value, NO_STORE) : problem(409, result.error, result.detail);
}

function problem(status: number, error: string, detail?: string): Response {
  return Response.json({ error, detail }, { status, ...NO_STORE });
}
