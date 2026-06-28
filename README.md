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

The UI is a left **nav** (switches the center view), a center panel, and a right
panel with **Inventory / Equipment** tabs. The top bar shows the auto-repeating
**action bar**, gold, build score and net worth.

- **Gather**: pick a job — Labor (flat gold) or Forage/Chop/Mine/Fish (a
  resource) — or a **craft** recipe. The action bar **auto-repeats**; yields bank
  every cycle, no clicking. Switch any time.
- **Market**: each resource is a card with last price, sparkline, bid/ask and
  quick **Buy/Sell**. **Order book ▸** opens the full two-sided book (take any
  listing, or post **+ New Sell/Buy Listing** limit orders); it live-updates.
- **Buildings**: spend a resource + gold for **permanent** boosts (Sawmill→speed,
  Mineshaft→yield, Apothecary→crit, Fishery→gold-find, Carpenter→capacity, Guild
  Hall→fees). Reward is linear per level; cost climbs superlinearly.
- **Expeditions**: dispatch an explorer for a timed mission; on success it
  returns **gear**. Buy more explorer slots with gold. Success scales with your
  **Expedition Power** (from equipped gear).
- **Upgrades**: cheap early boosts bought with gold.
- **Inventory / Equipment** (right): gold + resources + loose gear; equip gear
  into 9 slots (head/chest/.../rings) for affixes + Expedition Power. Building and
  gear power are tracked as **Build Score**, separate from the net-worth board.
- **Catalyst events** (*War declared*, *Bumper harvest*, …) push prices around —
  buy low ahead of a spike, sell into it.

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
