import { DurableObject } from "cloudflare:workers";
import {
  RESOURCES,
  ACTIONS,
  RECIPES,
  UPGRADES,
  BUILDINGS,
  EQUIP_SLOTS,
  RARITIES,
  GEAR_AFFIXES,
  EXPEDITIONS,
  START_GOLD,
  TICK_MS,
  HISTORY_LEN,
  START_EXPEDITION_SLOTS,
  MAX_EXPEDITION_SLOTS,
  buildingCost,
  expeditionSlotCost,
  emptyMods,
  type ResourceId,
  type Mods,
} from "./shared/config";
import type { ClientMsg, ServerMsg, Side } from "./shared/protocol";
import { matchOrder, type Fill, type RestingOrder } from "./engine/orderbook";
import { botQuotes, driftFairValue } from "./engine/bots";
import { maybeStartEvent, effectiveAnchor, type ActiveEvent } from "./engine/events";
import {
  parseAction,
  effectiveDuration,
  canClaim,
  computeYield,
  upgradeCost,
  inventoryCap,
  marketFeeRate,
  modsFromUpgrades,
  addBuilding,
  addStat,
  rollGear,
  expeditionSuccessChance,
  type GearItem,
} from "./engine/economy";

export interface Env {
  MARKET_DO: DurableObjectNamespace<MarketDO>;
  ASSETS: Fetcher;
}

// Bots use two distinct owner ids so they can trade with *each other* (keeping
// the tape alive with zero human players) while self-trade prevention still
// stops a single order from matching itself. BOT_MAKER posts the resting
// liquidity ladder; BOT_TAKER crosses the spread to print trades.
const BOT_MAKER = "BOTMAKER";
const BOT_TAKER = "BOTTAKER";
const isBot = (id: string) => id.startsWith("BOT");
const EVENT_CHANCE = 0.05; // per tick
const BOT_TAKE_CHANCE = 0.33; // per resource per tick

interface PlayerRow {
  id: string;
  name: string;
  gold: number;
  current_action: string | null;
  action_started_at: number | null;
  expedition_slots: number;
  exp_fails: number;
}

/**
 * The whole game world lives in one shared Durable Object instance ("global").
 * It owns the order books, player balances/inventory, the bot + catalyst tick
 * (driven by a 1s alarm), and fans state out to every connected WebSocket. The
 * server is authoritative: the browser only renders what it is told.
 */
export class MarketDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private active: ActiveEvent[] = [];
  private history = new Map<string, number[]>();
  private dirty = new Set<string>(); // players whose state changed and need a fresh `you`

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
      this.seedMarkets();
      this.loadEvents();
      for (const r of RESOURCES) this.history.set(r.id, [this.market(r.id).last_price]);
      if ((await ctx.storage.getAlarm()) === null) {
        await ctx.storage.setAlarm(Date.now() + TICK_MS);
      }
    });
  }

  // ---- tiny SQL helpers --------------------------------------------------
  private q<T = any>(sql: string, ...args: any[]): T[] {
    return this.sql.exec(sql, ...args).toArray() as T[];
  }
  private q1<T = any>(sql: string, ...args: any[]): T | undefined {
    return this.q<T>(sql, ...args)[0];
  }

  private initSchema() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, gold REAL NOT NULL,
        current_action TEXT, action_started_at INTEGER, last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inventory (
        player_id TEXT NOT NULL, resource TEXT NOT NULL, qty INTEGER NOT NULL,
        PRIMARY KEY (player_id, resource)
      );
      CREATE TABLE IF NOT EXISTS upgrades (
        player_id TEXT NOT NULL, key TEXT NOT NULL, level INTEGER NOT NULL,
        PRIMARY KEY (player_id, key)
      );
      CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT, resource TEXT NOT NULL, side TEXT NOT NULL,
        price REAL NOT NULL, qty INTEGER NOT NULL, owner_id TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_orders_book ON orders(resource, side, price);
      CREATE INDEX IF NOT EXISTS idx_orders_owner ON orders(owner_id);
      CREATE TABLE IF NOT EXISTS trades (
        id INTEGER PRIMARY KEY AUTOINCREMENT, resource TEXT NOT NULL,
        price REAL NOT NULL, qty INTEGER NOT NULL, ts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS markets (
        resource TEXT PRIMARY KEY, fair_value REAL NOT NULL, last_price REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        kind TEXT NOT NULL, headline TEXT NOT NULL, icon TEXT NOT NULL,
        resources TEXT NOT NULL, anchor_mult REAL NOT NULL, ends_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS buildings (
        player_id TEXT NOT NULL, key TEXT NOT NULL, level INTEGER NOT NULL,
        PRIMARY KEY (player_id, key)
      );
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY AUTOINCREMENT, player_id TEXT NOT NULL,
        slot TEXT NOT NULL, equipped INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_items_owner ON items(player_id);
      CREATE TABLE IF NOT EXISTS expeditions (
        player_id TEXT NOT NULL, slot INTEGER NOT NULL, tier INTEGER NOT NULL,
        ends_at INTEGER NOT NULL, PRIMARY KEY (player_id, slot)
      );
    `);
    // Migrate the players table for installs created before progression existed.
    for (const col of ["expedition_slots INTEGER NOT NULL DEFAULT 1", "exp_fails INTEGER NOT NULL DEFAULT 0"]) {
      try {
        this.sql.exec(`ALTER TABLE players ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
  }

  private seedMarkets() {
    for (const r of RESOURCES) {
      this.sql.exec(
        "INSERT INTO markets (resource, fair_value, last_price) VALUES (?,?,?) ON CONFLICT(resource) DO NOTHING",
        r.id,
        r.basePrice,
        r.basePrice,
      );
    }
  }

  private loadEvents() {
    this.active = this.q<any>("SELECT * FROM events").map((e) => ({
      kind: e.kind,
      headline: e.headline,
      icon: e.icon,
      resources: JSON.parse(e.resources),
      anchorMult: e.anchor_mult,
      endsAt: e.ends_at,
    }));
  }

  // ---- WebSocket lifecycle ----------------------------------------------
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server); // hibernatable
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    try {
      switch (msg.t) {
        case "join": return this.onJoin(ws, msg);
        case "setAction": return this.onSetAction(ws, msg);
        case "claim": return this.onClaim(ws);
        case "order": return this.onOrder(ws, msg);
        case "cancel": return this.onCancel(ws, msg);
        case "upgrade": return this.onUpgrade(ws, msg);
        case "watch": return this.onWatch(ws, msg);
        case "building": return this.onBuilding(ws, msg);
        case "equip": return this.onEquip(ws, msg);
        case "unequip": return this.onUnequip(ws, msg);
        case "scrap": return this.onScrap(ws, msg);
        case "dispatch": return this.onDispatch(ws, msg);
        case "buyExpSlot": return this.onBuyExpSlot(ws);
      }
    } catch (e) {
      this.send(ws, { t: "error", message: (e as Error)?.message ?? String(e) });
    }
  }

  webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code, "bye");
    } catch {
      /* already closing */
    }
  }

  // ---- messaging ---------------------------------------------------------
  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket gone */
    }
  }
  private broadcast(msg: ServerMsg) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(s);
      } catch {
        /* socket gone */
      }
    }
  }
  private pidOf(ws: WebSocket): string | null {
    try {
      return (ws.deserializeAttachment() as { playerId?: string } | null)?.playerId ?? null;
    } catch {
      return null;
    }
  }
  private watchOf(ws: WebSocket): string | null {
    try {
      return (ws.deserializeAttachment() as { watch?: string } | null)?.watch ?? null;
    } catch {
      return null;
    }
  }
  private sendToPlayer(pid: string, msg: ServerMsg) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (this.pidOf(ws) === pid) {
        try {
          ws.send(s);
        } catch {
          /* socket gone */
        }
      }
    }
  }
  private sendYou(pid: string) {
    this.sendToPlayer(pid, this.youSnapshot(pid));
  }
  private requirePlayer(ws: WebSocket): string {
    const pid = this.pidOf(ws);
    if (!pid) throw new Error("join first");
    return pid;
  }

  // ---- player state ------------------------------------------------------
  private player(pid: string): PlayerRow {
    const p = this.q1<PlayerRow>("SELECT * FROM players WHERE id=?", pid);
    if (!p) throw new Error("unknown player");
    return p;
  }
  private getInv(pid: string, res: string): number {
    return this.q1<{ qty: number }>(
      "SELECT qty FROM inventory WHERE player_id=? AND resource=?",
      pid,
      res,
    )?.qty ?? 0;
  }
  private addInv(pid: string, res: string, delta: number, clamp: boolean) {
    let next = this.getInv(pid, res) + delta;
    if (clamp && delta > 0) next = Math.min(next, inventoryCap(this.mods(pid)));
    if (next < 0) next = 0;
    this.sql.exec(
      "INSERT INTO inventory (player_id,resource,qty) VALUES (?,?,?) ON CONFLICT(player_id,resource) DO UPDATE SET qty=?",
      pid,
      res,
      next,
      next,
    );
  }
  private addGold(pid: string, delta: number) {
    this.sql.exec("UPDATE players SET gold=gold+? WHERE id=?", delta, pid);
  }
  private upgrades(pid: string): UpgLevels {
    const out: UpgLevels = {};
    for (const r of this.q<{ key: string; level: number }>(
      "SELECT key, level FROM upgrades WHERE player_id=?",
      pid,
    )) {
      out[r.key] = r.level;
    }
    return out;
  }
  private feeRate(pid: string): number {
    return marketFeeRate(this.mods(pid));
  }
  private buildingLevels(pid: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.q<{ key: string; level: number }>("SELECT key, level FROM buildings WHERE player_id=?", pid)) {
      out[r.key] = r.level;
    }
    return out;
  }
  private equippedGear(pid: string): GearItem[] {
    return this.q<{ data: string }>("SELECT data FROM items WHERE player_id=? AND equipped=1", pid).map((r) => JSON.parse(r.data));
  }
  /** Aggregate every modifier source (gold upgrades + buildings + equipped gear). */
  private mods(pid: string): Mods {
    const m = modsFromUpgrades(this.upgrades(pid));
    const blevels = this.buildingLevels(pid);
    for (const def of BUILDINGS) {
      const lvl = blevels[def.key] ?? 0;
      if (lvl > 0) addBuilding(m, def, lvl);
    }
    for (const item of this.equippedGear(pid)) {
      addStat(m, "ep", item.ep);
      for (const a of item.affixes) addStat(m, a.stat, a.value);
    }
    return m;
  }
  private buildScore(pid: string, m = this.mods(pid)): number {
    const blevels = this.buildingLevels(pid);
    const blvSum = BUILDINGS.reduce((s, d) => s + (blevels[d.key] ?? 0), 0);
    const statSum = m.speedPct + m.yieldPct + m.critChance + m.goldFind + m.feeReduction * 8 + m.capacityBonus / 400;
    return Math.round(m.ep + blvSum * 15 + statSum * 220);
  }

  // ---- market / book helpers --------------------------------------------
  private market(res: string): { fair_value: number; last_price: number } {
    return this.q1("SELECT fair_value, last_price FROM markets WHERE resource=?", res)!;
  }
  private restingOrders(resource: string, side: Side): RestingOrder[] {
    const order = side === "sell" ? "price ASC, id ASC" : "price DESC, id ASC";
    return this.q<RestingOrder>(
      `SELECT id, owner_id AS ownerId, price, qty FROM orders WHERE resource=? AND side=? ORDER BY ${order}`,
      resource,
      side,
    );
  }
  private depth(resource: string, side: Side, levels: number) {
    const order = side === "buy" ? "price DESC" : "price ASC";
    return this.q<{ price: number; qty: number }>(
      `SELECT price, SUM(qty) AS qty FROM orders WHERE resource=? AND side=? GROUP BY price ORDER BY ${order} LIMIT ?`,
      resource,
      side,
      levels,
    );
  }
  private insertOrder(resource: string, side: Side, price: number, qty: number, ownerId: string) {
    this.sql.exec(
      "INSERT INTO orders (resource,side,price,qty,owner_id,created_at) VALUES (?,?,?,?,?,?)",
      resource,
      side,
      price,
      qty,
      ownerId,
      Date.now(),
    );
  }
  private reduceOrder(id: number, qty: number) {
    const row = this.q1<{ qty: number }>("SELECT qty FROM orders WHERE id=?", id);
    if (!row) return;
    const left = row.qty - qty;
    if (left > 0) this.sql.exec("UPDATE orders SET qty=? WHERE id=?", left, id);
    else this.sql.exec("DELETE FROM orders WHERE id=?", id);
  }
  private recordTrade(resource: string, price: number, qty: number) {
    this.sql.exec("INSERT INTO trades (resource,price,qty,ts) VALUES (?,?,?,?)", resource, price, qty, Date.now());
    this.sql.exec("UPDATE markets SET last_price=? WHERE resource=?", price, resource);
  }

  /**
   * Apply a list of fills. The taker is whoever submitted the incoming order;
   * each maker is a resting order owner. Whichever side sells pays the fee
   * (a gold sink). Bot counterparties (id "BOT") have infinite balance, so we
   * simply skip their bookkeeping — they are an always-on market maker.
   */
  private executeFills(resource: string, takerSide: Side, takerId: string, fills: Fill[]) {
    for (const f of fills) {
      this.reduceOrder(f.restingId, f.qty);
      this.recordTrade(resource, f.price, f.qty);
      const notional = f.price * f.qty;
      if (takerSide === "buy") {
        // taker buys (pays gold, receives goods); maker is the seller
        if (!isBot(takerId)) {
          this.addGold(takerId, -notional);
          this.addInv(takerId, resource, f.qty, false);
        }
        if (!isBot(f.restingOwnerId)) {
          this.addGold(f.restingOwnerId, notional * (1 - this.feeRate(f.restingOwnerId)));
        }
      } else {
        // taker sells (receives gold, delivers escrowed goods); maker is the buyer
        if (!isBot(takerId)) {
          this.addGold(takerId, notional * (1 - this.feeRate(takerId)));
        }
        if (!isBot(f.restingOwnerId)) {
          this.addInv(f.restingOwnerId, resource, f.qty, false);
        }
      }
      // any player touched by a fill needs a fresh snapshot pushed to them
      if (!isBot(takerId)) this.dirty.add(takerId);
      if (!isBot(f.restingOwnerId)) this.dirty.add(f.restingOwnerId);
    }
  }

  /** Push a fresh `you` to every player whose state changed since the last flush. */
  private flushDirty() {
    for (const pid of this.dirty) this.sendYou(pid);
    this.dirty.clear();
  }

  // ---- handlers ----------------------------------------------------------
  private onJoin(ws: WebSocket, msg: Extract<ClientMsg, { t: "join" }>) {
    const pid =
      msg.token && /^[A-Za-z0-9_-]{6,40}$/.test(msg.token) && !isBot(msg.token)
        ? msg.token
        : crypto.randomUUID();
    const name = (msg.name || "").trim().slice(0, 16) || "Trader";
    const existing = this.q1("SELECT id FROM players WHERE id=?", pid);
    if (!existing) {
      this.sql.exec(
        "INSERT INTO players (id,name,gold,current_action,action_started_at,last_seen) VALUES (?,?,?,?,?,?)",
        pid,
        name,
        START_GOLD,
        "labor",
        Date.now(),
        Date.now(),
      );
    } else {
      this.sql.exec(
        "UPDATE players SET name=?, last_seen=?, action_started_at=? WHERE id=?",
        name,
        Date.now(),
        Date.now(),
        pid,
      );
    }
    ws.serializeAttachment({ playerId: pid });
    this.send(ws, {
      t: "config",
      playerId: pid,
      startGold: START_GOLD,
      resources: RESOURCES,
      actions: ACTIONS,
      recipes: RECIPES,
      upgrades: UPGRADES,
      buildings: BUILDINGS,
      equipSlots: EQUIP_SLOTS,
      rarities: RARITIES,
      expeditions: EXPEDITIONS,
    });
    this.send(ws, this.youSnapshot(pid));
    this.send(ws, this.marketSnapshot());
    this.send(ws, this.leaderboardMsg());
  }

  private onSetAction(ws: WebSocket, msg: Extract<ClientMsg, { t: "setAction" }>) {
    const pid = this.requirePlayer(ws);
    if (!parseAction(msg.action)) throw new Error("unknown action");
    this.sql.exec(
      "UPDATE players SET current_action=?, action_started_at=? WHERE id=?",
      msg.action,
      Date.now(),
      pid,
    );
    this.sendYou(pid);
  }

  // Actions auto-repeat: the client claims the moment a cycle completes. This
  // handler is tolerant — it never throws for timing/materials, it just resyncs
  // the player (so the client's bar advances) and grants what it can. That keeps
  // the auto-claim loop from spamming errors when, say, a craft runs dry.
  private onClaim(ws: WebSocket) {
    const pid = this.requirePlayer(ws);
    const p = this.player(pid);
    if (!p.current_action || p.action_started_at == null) return this.sendYou(pid);
    const parsed = parseAction(p.current_action);
    if (!parsed) return this.sendYou(pid);
    const m = this.mods(pid);
    const now = Date.now();
    const baseMs = parsed.kind === "action" ? parsed.action.baseDurationMs : parsed.recipe.durationMs;
    if (!canClaim(p.action_started_at, effectiveDuration(baseMs, m), now)) return this.sendYou(pid); // not ready: resync only

    if (parsed.kind === "action") {
      const y = computeYield(parsed.action, m, Math.random);
      if (y.gold) this.addGold(pid, y.gold);
      if (y.resource && y.qty) this.addInv(pid, y.resource, y.qty, true);
    } else if (parsed.recipe.inputs.every((inp) => this.getInv(pid, inp.resource) >= inp.qty)) {
      for (const inp of parsed.recipe.inputs) this.addInv(pid, inp.resource, -inp.qty, false);
      this.addInv(pid, parsed.recipe.output.resource, parsed.recipe.output.qty, true);
    } // craft with missing materials: skip production silently, keep cycling

    this.sql.exec("UPDATE players SET action_started_at=? WHERE id=?", now, pid);
    this.sendYou(pid);
  }

  private onOrder(ws: WebSocket, msg: Extract<ClientMsg, { t: "order" }>) {
    const pid = this.requirePlayer(ws);
    if (!RESOURCES.some((r) => r.id === msg.resource)) throw new Error("bad resource");
    const qty = Math.floor(msg.qty);
    if (!(qty > 0)) throw new Error("bad quantity");
    const isMarket = msg.orderType === "market";
    let limit: number;
    if (isMarket) limit = msg.side === "buy" ? Infinity : 0;
    else {
      limit = Math.round(msg.price ?? 0);
      if (!(limit > 0)) throw new Error("bad price");
    }

    if (msg.side === "buy") {
      const gold = this.player(pid).gold;
      const res = matchOrder(pid, "buy", limit, qty, this.restingOrders(msg.resource, "sell"));
      // pick the affordable subset of fills (caps spend on market buys)
      let left = gold;
      let filled = 0;
      const applied: Fill[] = [];
      for (const f of res.fills) {
        const cost = f.price * f.qty;
        if (cost <= left) {
          applied.push(f);
          left -= cost;
          filled += f.qty;
        } else {
          const units = Math.floor(left / f.price);
          if (units > 0) {
            applied.push({ ...f, qty: units });
            left -= units * f.price;
            filled += units;
          }
          break;
        }
      }
      this.executeFills(msg.resource, "buy", pid, applied);
      const remaining = qty - filled;
      if (!isMarket && remaining > 0) {
        const escrow = limit * remaining;
        if (this.player(pid).gold >= escrow) {
          this.addGold(pid, -escrow);
          this.insertOrder(msg.resource, "buy", limit, remaining, pid);
        }
      }
    } else {
      const have = this.getInv(pid, msg.resource);
      const sellQty = Math.min(qty, have);
      if (sellQty <= 0) throw new Error("nothing to sell");
      this.addInv(pid, msg.resource, -sellQty, false); // escrow goods
      const res = matchOrder(pid, "sell", limit, sellQty, this.restingOrders(msg.resource, "buy"));
      this.executeFills(msg.resource, "sell", pid, res.fills);
      if (res.remaining > 0) {
        if (!isMarket) this.insertOrder(msg.resource, "sell", limit, res.remaining, pid);
        else this.addInv(pid, msg.resource, res.remaining, false); // unfilled market order returns goods
      }
    }

    this.dirty.add(pid); // notify the taker plus any makers their order filled
    this.flushDirty();
    this.broadcastMarket(); // trade may have moved the last price / book
    this.pushBooks(msg.resource);
  }

  private onCancel(ws: WebSocket, msg: Extract<ClientMsg, { t: "cancel" }>) {
    const pid = this.requirePlayer(ws);
    const o = this.q1<{ side: Side; resource: string; price: number; qty: number; owner_id: string }>(
      "SELECT side, resource, price, qty, owner_id FROM orders WHERE id=?",
      msg.orderId,
    );
    if (!o || o.owner_id !== pid) throw new Error("no such order");
    if (o.side === "buy") this.addGold(pid, o.price * o.qty); // refund escrowed gold
    else this.addInv(pid, o.resource, o.qty, false); // refund escrowed goods
    this.sql.exec("DELETE FROM orders WHERE id=?", msg.orderId);
    this.sendYou(pid);
    this.broadcastMarket();
    this.pushBooks(o.resource);
  }

  private onUpgrade(ws: WebSocket, msg: Extract<ClientMsg, { t: "upgrade" }>) {
    const pid = this.requirePlayer(ws);
    const def = UPGRADES.find((u) => u.key === msg.key);
    if (!def) throw new Error("unknown upgrade");
    const level = this.upgrades(pid)[def.key] ?? 0;
    if (level >= def.maxLevel) throw new Error("already maxed");
    const cost = upgradeCost(def, level);
    if (this.player(pid).gold < cost) throw new Error("not enough gold");
    this.addGold(pid, -cost);
    this.sql.exec(
      "INSERT INTO upgrades (player_id,key,level) VALUES (?,?,1) ON CONFLICT(player_id,key) DO UPDATE SET level=level+1",
      pid,
      def.key,
    );
    this.sendYou(pid);
  }

  // ---- buildings ---------------------------------------------------------
  private onBuilding(ws: WebSocket, msg: Extract<ClientMsg, { t: "building" }>) {
    const pid = this.requirePlayer(ws);
    const def = BUILDINGS.find((b) => b.key === msg.key);
    if (!def) throw new Error("unknown building");
    const level = this.buildingLevels(pid)[def.key] ?? 0;
    const cost = buildingCost(def, level);
    if (this.getInv(pid, def.consumes) < cost.resource) throw new Error(`need ${cost.resource} ${def.consumes}`);
    if (this.player(pid).gold < cost.gold) throw new Error("not enough gold");
    this.addInv(pid, def.consumes, -cost.resource, false);
    this.addGold(pid, -cost.gold);
    this.sql.exec(
      "INSERT INTO buildings (player_id,key,level) VALUES (?,?,1) ON CONFLICT(player_id,key) DO UPDATE SET level=level+1",
      pid,
      def.key,
    );
    this.sendYou(pid);
  }

  // ---- equipment ---------------------------------------------------------
  private giveItem(pid: string, item: GearItem) {
    this.sql.exec("INSERT INTO items (player_id, slot, equipped, data) VALUES (?,?,0,?)", pid, item.slot, JSON.stringify(item));
  }
  private onEquip(ws: WebSocket, msg: Extract<ClientMsg, { t: "equip" }>) {
    const pid = this.requirePlayer(ws);
    const row = this.q1<{ slot: string }>("SELECT slot FROM items WHERE id=? AND player_id=?", msg.itemId, pid);
    if (!row) throw new Error("no such item");
    this.sql.exec("UPDATE items SET equipped=0 WHERE player_id=? AND slot=? AND equipped=1", pid, row.slot);
    this.sql.exec("UPDATE items SET equipped=1 WHERE id=?", msg.itemId);
    this.sendYou(pid);
  }
  private onUnequip(ws: WebSocket, msg: Extract<ClientMsg, { t: "unequip" }>) {
    const pid = this.requirePlayer(ws);
    this.sql.exec("UPDATE items SET equipped=0 WHERE player_id=? AND slot=? AND equipped=1", pid, msg.slot);
    this.sendYou(pid);
  }
  private onScrap(ws: WebSocket, msg: Extract<ClientMsg, { t: "scrap" }>) {
    const pid = this.requirePlayer(ws);
    const row = this.q1<{ equipped: number }>("SELECT equipped FROM items WHERE id=? AND player_id=?", msg.itemId, pid);
    if (!row) throw new Error("no such item");
    if (row.equipped) throw new Error("unequip it first");
    this.sql.exec("DELETE FROM items WHERE id=?", msg.itemId);
    this.addGold(pid, 25); // salvage
    this.sendYou(pid);
  }

  // ---- expeditions -------------------------------------------------------
  private onDispatch(ws: WebSocket, msg: Extract<ClientMsg, { t: "dispatch" }>) {
    const pid = this.requirePlayer(ws);
    const def = EXPEDITIONS.find((e) => e.tier === msg.tier);
    if (!def) throw new Error("unknown expedition");
    const slots = this.player(pid).expedition_slots ?? START_EXPEDITION_SLOTS;
    if (!(msg.slot >= 0 && msg.slot < slots)) throw new Error("bad slot");
    if (this.q1("SELECT 1 FROM expeditions WHERE player_id=? AND slot=?", pid, msg.slot)) throw new Error("slot busy");
    for (const s of def.supply) if (this.getInv(pid, s.resource) < s.qty) throw new Error(`need ${s.qty} ${s.resource}`);
    for (const s of def.supply) this.addInv(pid, s.resource, -s.qty, false);
    this.sql.exec(
      "INSERT INTO expeditions (player_id, slot, tier, ends_at) VALUES (?,?,?,?)",
      pid,
      msg.slot,
      def.tier,
      Date.now() + def.durationMs,
    );
    this.sendYou(pid);
  }
  private onBuyExpSlot(ws: WebSocket) {
    const pid = this.requirePlayer(ws);
    const slots = this.player(pid).expedition_slots ?? START_EXPEDITION_SLOTS;
    if (slots >= MAX_EXPEDITION_SLOTS) throw new Error("max slots reached");
    const cost = expeditionSlotCost(slots);
    if (this.player(pid).gold < cost) throw new Error("not enough gold");
    this.addGold(pid, -cost);
    this.sql.exec("UPDATE players SET expedition_slots=expedition_slots+1 WHERE id=?", pid);
    this.sendYou(pid);
  }
  /** Resolve any expeditions whose timer has elapsed (called from the tick). */
  private resolveExpeditions(now: number) {
    const due = this.q<{ player_id: string; slot: number; tier: number }>(
      "SELECT player_id, slot, tier FROM expeditions WHERE ends_at<=?",
      now,
    );
    for (const e of due) {
      const def = EXPEDITIONS.find((d) => d.tier === e.tier)!;
      this.sql.exec("DELETE FROM expeditions WHERE player_id=? AND slot=?", e.player_id, e.slot);
      const m = this.mods(e.player_id);
      const fails = this.player(e.player_id).exp_fails ?? 0;
      const chance = expeditionSuccessChance(m.ep, def);
      const success = Math.random() < chance || fails >= 3; // pity after 3 fails
      if (success) {
        const item = rollGear(def.rarityBoost, Math.random);
        this.giveItem(e.player_id, item);
        this.addGold(e.player_id, def.goldReward);
        this.sql.exec("UPDATE players SET exp_fails=0 WHERE id=?", e.player_id);
        this.sendToPlayer(e.player_id, { t: "news", icon: item.icon, headline: `Expedition success! Recovered a ${item.name}.` });
      } else {
        this.sql.exec("UPDATE players SET exp_fails=exp_fails+1 WHERE id=?", e.player_id);
        this.sendToPlayer(e.player_id, { t: "news", icon: "🧭", headline: `Expedition to ${def.name} failed — supplies lost.` });
      }
      this.dirty.add(e.player_id);
    }
  }

  /** The full-depth order-book popup subscribes to one resource at a time. */
  private onWatch(ws: WebSocket, msg: Extract<ClientMsg, { t: "watch" }>) {
    const att = (ws.deserializeAttachment() as { playerId?: string; watch?: string } | null) ?? {};
    att.watch = msg.resource ?? undefined;
    ws.serializeAttachment(att);
    if (msg.resource && RESOURCES.some((r) => r.id === msg.resource)) {
      this.send(ws, this.bookMsg(msg.resource, att.playerId ?? ""));
    }
  }

  /** Individual resting orders (not aggregated) for the popup, newest-priced first. */
  private bookMsg(resource: string, pid: string): ServerMsg {
    const rows = (side: Side) =>
      this.q<{ id: number; price: number; qty: number; owner_id: string }>(
        `SELECT id, price, qty, owner_id FROM orders WHERE resource=? AND side=? ORDER BY price ${
          side === "sell" ? "ASC" : "DESC"
        }, id ASC LIMIT 40`,
        resource,
        side,
      ).map((o) => ({ id: o.id, price: o.price, qty: o.qty, mine: o.owner_id === pid }));
    return {
      t: "book",
      resource,
      last: Math.round(this.market(resource).last_price * 100) / 100,
      asks: rows("sell"),
      bids: rows("buy"),
    };
  }

  // ---- snapshots ---------------------------------------------------------
  private youSnapshot(pid: string): ServerMsg {
    const p = this.player(pid);
    const upg = this.upgrades(pid);
    const m = this.mods(pid);
    const inventory: Record<string, number> = {};
    for (const r of this.q<{ resource: string; qty: number }>(
      "SELECT resource, qty FROM inventory WHERE player_id=?",
      pid,
    )) {
      inventory[r.resource] = r.qty;
    }
    const orders = this.q(
      "SELECT id, resource, side, price, qty FROM orders WHERE owner_id=? ORDER BY id DESC",
      pid,
    );

    // gear
    const equipment: Record<string, any> = {};
    const items: any[] = [];
    for (const it of this.q<{ id: number; slot: string; equipped: number; data: string }>(
      "SELECT id, slot, equipped, data FROM items WHERE player_id=? ORDER BY id DESC",
      pid,
    )) {
      const entry = { id: it.id, ...JSON.parse(it.data) };
      if (it.equipped) equipment[it.slot] = entry;
      else items.push(entry);
    }
    // expeditions (running)
    const expeditions = this.q<{ slot: number; tier: number; ends_at: number }>(
      "SELECT slot, tier, ends_at FROM expeditions WHERE player_id=?",
      pid,
    ).map((e) => ({ slot: e.slot, tier: e.tier, endsAt: e.ends_at }));

    // effective duration of the current action (server is authoritative on time)
    let actionDurationMs: number | null = null;
    if (p.current_action) {
      const parsed = parseAction(p.current_action);
      if (parsed) {
        const baseMs = parsed.kind === "action" ? parsed.action.baseDurationMs : parsed.recipe.durationMs;
        actionDurationMs = effectiveDuration(baseMs, m);
      }
    }

    return {
      t: "you",
      gold: Math.round(p.gold * 100) / 100,
      inventory,
      upgrades: upg,
      currentAction: p.current_action,
      actionStartedAt: p.action_started_at,
      actionDurationMs,
      orders: orders as any,
      netWorth: this.netWorth(pid),
      feeRate: marketFeeRate(m),
      now: Date.now(),
      buildings: this.buildingLevels(pid),
      equipment,
      items,
      expeditions,
      expeditionSlots: p.expedition_slots ?? START_EXPEDITION_SLOTS,
      ep: m.ep,
      score: this.buildScore(pid, m),
      bonuses: {
        speedPct: m.speedPct,
        yieldPct: m.yieldPct,
        critChance: m.critChance,
        goldFind: m.goldFind,
        feeReduction: m.feeReduction,
        capacityBonus: m.capacityBonus,
      },
    };
  }

  private priceMap(): Record<string, number> {
    const m: Record<string, number> = {};
    for (const r of RESOURCES) m[r.id] = this.market(r.id).last_price;
    return m;
  }
  private netWorth(pid: string, prices = this.priceMap()): number {
    let nw = this.player(pid).gold;
    for (const i of this.q<{ resource: string; qty: number }>(
      "SELECT resource, qty FROM inventory WHERE player_id=?",
      pid,
    )) {
      nw += i.qty * (prices[i.resource] ?? 0);
    }
    for (const o of this.q<{ side: Side; resource: string; price: number; qty: number }>(
      "SELECT side, resource, price, qty FROM orders WHERE owner_id=?",
      pid,
    )) {
      nw += o.side === "buy" ? o.price * o.qty : o.qty * (prices[o.resource] ?? 0);
    }
    return Math.floor(nw);
  }

  private marketSnapshot(): ServerMsg {
    const resources = RESOURCES.map((r) => {
      const m = this.market(r.id);
      const bids = this.depth(r.id, "buy", 6);
      const asks = this.depth(r.id, "sell", 6);
      return {
        id: r.id,
        last: Math.round(m.last_price * 100) / 100,
        bid: bids[0]?.price ?? null,
        ask: asks[0]?.price ?? null,
        bids,
        asks,
        history: this.history.get(r.id) ?? [],
      };
    });
    return {
      t: "market",
      resources,
      events: this.active.map((e) => ({
        kind: e.kind,
        headline: e.headline,
        icon: e.icon,
        resources: e.resources,
        anchorMult: e.anchorMult,
        endsAt: e.endsAt,
      })),
      now: Date.now(),
    };
  }
  private broadcastMarket() {
    this.broadcast(this.marketSnapshot());
  }
  /** Push a fresh order book to every socket that has the popup open (optionally
   * only those watching `resource`). */
  private pushBooks(resource?: string) {
    for (const ws of this.ctx.getWebSockets()) {
      const w = this.watchOf(ws);
      if (w && (!resource || w === resource)) this.send(ws, this.bookMsg(w, this.pidOf(ws) ?? ""));
    }
  }
  private leaderboardMsg(): ServerMsg {
    const prices = this.priceMap();
    const rows = this.q<{ id: string; name: string }>("SELECT id, name FROM players")
      .map((p) => ({ id: p.id, name: p.name, netWorth: this.netWorth(p.id, prices) }))
      .sort((a, b) => b.netWorth - a.netWorth)
      .slice(0, 10);
    return { t: "leaderboard", rows: rows as any };
  }

  // ---- bots / catalyst tick ---------------------------------------------
  private placeBotOrder(resource: string, side: Side, price: number, qty: number) {
    // BOT_MAKER quotes never cross each other (same id => self-trade skip), but
    // they will lift/hit any player order priced through the quote.
    const res = matchOrder(BOT_MAKER, side, price, qty, this.restingOrders(resource, side === "buy" ? "sell" : "buy"));
    this.executeFills(resource, side, BOT_MAKER, res.fills);
    if (res.remaining > 0) this.insertOrder(resource, side, price, res.remaining, BOT_MAKER);
  }
  private botTake(resource: string, side: Side, qty: number) {
    // Bound the take to a sane band around fair value so a bot never lifts an
    // absurdly priced player order; within the band it hits the BOT_MAKER ladder
    // (distinct id) to print a trade and nudge the last price.
    const fv = this.market(resource).fair_value;
    const limit = side === "buy" ? fv * 1.15 : fv * 0.85;
    const res = matchOrder(BOT_TAKER, side, limit, qty, this.restingOrders(resource, side === "buy" ? "sell" : "buy"));
    this.executeFills(resource, side, BOT_TAKER, res.fills);
  }
  private pushHistory(resource: string, price: number) {
    const arr = this.history.get(resource) ?? [];
    arr.push(Math.round(price * 100) / 100);
    while (arr.length > HISTORY_LEN) arr.shift();
    this.history.set(resource, arr);
  }
  private persistEvents() {
    this.sql.exec("DELETE FROM events");
    for (const e of this.active) {
      this.sql.exec(
        "INSERT INTO events (kind,headline,icon,resources,anchor_mult,ends_at) VALUES (?,?,?,?,?,?)",
        e.kind,
        e.headline,
        e.icon,
        JSON.stringify(e.resources),
        e.anchorMult,
        e.endsAt,
      );
    }
  }

  async alarm() {
    const now = Date.now();
    try {
      const before = this.active.length;
      this.active = this.active.filter((e) => e.endsAt > now);
      let eventsChanged = this.active.length !== before;

      const started = maybeStartEvent(this.active, now, Math.random, EVENT_CHANCE);
      if (started) {
        this.active.push(started);
        eventsChanged = true;
        this.broadcast({ t: "news", headline: started.headline, icon: started.icon });
      }
      if (eventsChanged) this.persistEvents();

      for (const r of RESOURCES) {
        const anchor = effectiveAnchor(r.id as ResourceId, r.basePrice, this.active);
        const fv = driftFairValue(this.market(r.id).fair_value, anchor, Math.random);
        this.sql.exec("UPDATE markets SET fair_value=? WHERE resource=?", fv, r.id);
        // refresh bot liquidity: clear and repost a fresh ladder (which also
        // fills any player orders that the new quotes now cross)
        this.sql.exec("DELETE FROM orders WHERE owner_id LIKE 'BOT%' AND resource=?", r.id);
        for (const qte of botQuotes(fv, Math.random)) this.placeBotOrder(r.id, qte.side, qte.price, qte.qty);
        if (Math.random() < BOT_TAKE_CHANCE) {
          this.botTake(r.id, Math.random() < 0.5 ? "buy" : "sell", 1 + Math.floor(Math.random() * 4));
        }
        this.pushHistory(r.id, this.market(r.id).last_price);
      }

      this.sql.exec("DELETE FROM trades WHERE id < (SELECT COALESCE(MAX(id),0) - 500 FROM trades)");
      this.resolveExpeditions(now); // collect any explorers that have returned
      this.broadcastMarket();
      this.pushBooks(); // refresh any open order-book popups
      this.broadcast(this.leaderboardMsg());
      this.flushDirty(); // notify players whose resting orders the bots just filled
    } catch (e) {
      console.error("tick error", e);
    } finally {
      await this.ctx.storage.setAlarm(now + TICK_MS);
    }
  }
}
