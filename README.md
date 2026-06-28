# ⚖️ Bazaar — live multiplayer market sim

A browser-based, real-time multiplayer trading game. Work an action to gather
resources or gold, trade them on a **live limit-order market** (with a real
price-time-priority matching engine), and spend your earnings on upgrades and
crafting. A bot/catalyst engine keeps the market alive and moving even with zero
human players.

## Run it

```bash
npm install
npm run dev      # wrangler dev on http://127.0.0.1:8787
```

Open the URL, pick a trader name, and play. Open a second browser tab to see the
multiplayer shared world (same market, shared leaderboard).

```bash
npm test         # vitest — order book + economy engine unit tests
npm run deploy   # deploy to Cloudflare (requires `wrangler login`)
```

## How to play

- **Actions** (left): pick a job — Labor (flat gold), Forage/Chop/Mine/Fish
  (gather a resource). The bottom **action bar** fills (~5s) and **auto-repeats**
  — yields are banked every cycle, no clicking required. Switch jobs any time.
- **Crafting** (left): turn raw goods into refined ones (2 Wood → 1 Plank,
  2 Ore → 1 Ingot) — uses the same auto-repeating bar (idles when out of inputs).
- **Market** (center): each resource is a compact card with last price (in
  coins), a sparkline, bid/ask, a quantity box, and quick **Buy**/**Sell**
  (market orders). Hit **Order book ▸** to open the full two-sided book popup —
  browse individual sell/buy listings, take any of them, or post **+ New Sell /
  Buy Listing** (limit orders). The popup live-updates while open.
- **Inventory / Upgrades** (right): **Gold sits at the top of your inventory** as
  an item, followed by your goods; plus open orders (cancellable) and the upgrade
  shop (Speed, Yield, Crit, Capacity, Fee). Net worth on the leaderboard = gold +
  inventory value + escrowed orders.
- **Catalyst events**: headlines like *War declared* or *Bumper harvest*
  temporarily push resource prices up or down — buy low ahead of a spike, sell
  into it.

## Architecture

- **`src/index.ts`** — Worker entry. Serves the static client; upgrades `/ws` to
  the Durable Object.
- **`src/market-do.ts`** — one shared `MarketDO` (Durable Object) is the
  authoritative game world: SQLite storage, WebSocket hibernation fan-out, the
  1-second alarm tick (fair-value drift, bot liquidity, catalyst events), and all
  trade/escrow/upgrade/craft logic. The client only renders what it is told.
- **`src/engine/`** — pure, unit-tested logic: `orderbook.ts` (matching engine),
  `economy.ts` (action timing/yields/costs/fees), `bots.ts` (quotes + price
  drift), `events.ts` (catalyst scheduler).
- **`src/shared/`** — `config.ts` (resources, actions, recipes, upgrades, events,
  shipped to the client on join) and `protocol.ts` (WebSocket message types).
- **`public/`** — the client (vanilla ES modules, no build step). `js/app.js`
  builds the DOM skeleton once from the `config` message, then updates values in
  place on each server push.

### Notable design points

- **Escrow model**: a resting buy locks gold (`price × qty`); a resting sell
  locks the goods. Cancels refund; fills release to the counterparty. The seller
  pays a small fee (a gold sink).
- **Bots are two identities** (`BOTMAKER` posts the resting ladder, `BOTTAKER`
  crosses the spread) so they trade with *each other* — keeping the tape alive
  solo — while self-trade prevention still stops an order matching itself. Bot
  takers are price-bounded to a band around fair value, so they never lift an
  absurdly priced player order.
- **Server-authoritative**: action completion is time-checked server-side; all
  gold/inventory/matching happens in the DO. When a tick fills a player's resting
  order, the owner is pushed a fresh snapshot immediately.
