import { handleAdmin } from "./admin/api";
import { signedIn } from "./admin/auth";
import type { ShopConfig } from "./booking/config";
import { customerView } from "./booking/customer";

import { CALLER_ACCOUNT, CALLER_IS_ADMIN } from "./shop";

export { Shop } from "./shop";

const PAGE_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  // A call link is itself the secret, so it must not leak to other sites or search engines.
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "no-store",
};

/** Serves each shop's call page at /c/<token> and the data of the admin screens. Other files come from dist/. */
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (/^\/(api|auth)\//.test(url.pathname)) return handleAdmin(request, env);
    if (url.pathname.startsWith("/admin")) return page(await env.ASSETS.fetch(request));
    if (url.pathname === "/try") return publicShop(url, env);
    const [, token, action] = /^\/c\/([\w-]{20,64})(?:\/(shop|socket|cancel))?$/.exec(url.pathname) ?? [];
    const row = token
      ? await env.DB.prepare("SELECT id, initial_config FROM shops WHERE call_token = ?")
          .bind(token)
          .first<{ id: string; initial_config: string }>()
      : null;
    if (!row) return new Response("Not found", { status: 404 });

    if (!action) {
      return page(await env.ASSETS.fetch(new URL("/call/", url)));
    }

    // Other sites must not be able to place calls or cancel bookings from their own pages.
    if (action !== "shop" && request.headers.get("Origin") !== url.origin) {
      return new Response("Forbidden", { status: 403 });
    }
    const shop = env.SHOP.getByName(row.id);
    const config = await shop.open(JSON.parse(row.initial_config) as ShopConfig);
    // Every call costs money, so only people who are signed in can place one.
    const caller = await signedIn(request, env);
    if (action === "socket") {
      if (!caller) return new Response("Sign in first", { status: 401 });
      const headers = new Headers(request.headers);
      headers.set(CALLER_ACCOUNT, caller.email);
      headers.set(CALLER_IS_ADMIN, caller.admin ? "yes" : "no");
      return shop.fetch(new Request(request, { headers }));
    }
    if (action === "cancel") {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (!caller) return new Response("Sign in first", { status: 401 });
      const result = await shop.cancelForAccount(caller.email, (await request.text()).slice(0, 64));
      return new Response(null, { status: result.ok ? 204 : 409 });
    }
    const account = caller && {
      email: caller.email,
      /** null: not limited. */
      callsLeft: caller.admin ? null : await shop.callsLeft(caller.email),
      bookings: (await shop.bookingsOfAccount(caller.email)).map(customerView),
    };
    return Response.json(
      { name: config.name, phone: config.phone, trial: row.id === env.PUBLIC_SHOP, account },
      { headers: { "Cache-Control": "no-store" } },
    );
  },
} satisfies ExportedHandler<Env>;

/** A public address for one shop's call page, so that its link need not be written anywhere. */
async function publicShop(url: URL, env: Env): Promise<Response> {
  const token = await env.DB.prepare("SELECT call_token FROM shops WHERE id = ?")
    .bind(env.PUBLIC_SHOP)
    .first<string>("call_token");
  if (!token) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: `${url.origin}/c/${token}`, "Cache-Control": "no-store" } });
}

function page(asset: Response): Response {
  const response = new Response(asset.body, asset);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) response.headers.set(name, value);
  return response;
}
