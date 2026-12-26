export { Shop } from "./shop";

// No public routes yet: the booking engine is reachable only through the SHOP binding.
export default {
  fetch(): Response {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
