import { MarketDO, type Env } from "./market-do";

// The Worker is thin: WebSocket upgrades go to the single shared MarketDO; every
// other request is served from static assets (the ./public client). Static
// assets that match a path are served before the Worker even runs, so in
// practice this handler only sees /ws (and any non-asset fallthrough).
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("expected websocket", { status: 426 });
      }
      return env.MARKET_DO.getByName("global").fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

export { MarketDO };
