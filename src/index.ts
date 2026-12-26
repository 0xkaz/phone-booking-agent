import type { ShopConfig } from "./booking/config";

export { Shop } from "./shop";

const PAGE_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  "Permissions-Policy": "microphone=(self)",
  // The link itself is the secret, so it must not leak to other sites or search engines.
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
  "Cache-Control": "no-store",
};

/** Serves each shop's call page at /c/<token>. Other files come from public/. */
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const [, token, action] = /^\/c\/([\w-]{20,64})(?:\/(shop|socket))?$/.exec(url.pathname) ?? [];
    const row = token
      ? await env.DB.prepare("SELECT id, initial_config FROM shops WHERE call_token = ?")
          .bind(token)
          .first<{ id: string; initial_config: string }>()
      : null;
    if (!row) return new Response("Not found", { status: 404 });

    if (!action) {
      const page = await env.ASSETS.fetch(new URL("/call/", url));
      const response = new Response(page.body, page);
      for (const [name, value] of Object.entries(PAGE_HEADERS)) response.headers.set(name, value);
      return response;
    }

    // Other sites must not be able to place calls from their own pages.
    if (action === "socket" && request.headers.get("Origin") !== url.origin) {
      return new Response("Forbidden", { status: 403 });
    }
    const shop = env.SHOP.getByName(row.id);
    const config = await shop.open(JSON.parse(row.initial_config) as ShopConfig);
    if (action === "socket") return shop.fetch(request);
    return Response.json({ name: config.name, phone: config.phone }, { headers: { "Cache-Control": "no-store" } });
  },
} satisfies ExportedHandler<Env>;
