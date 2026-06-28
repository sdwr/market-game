// WebSocket message contracts shared between the Durable Object and the browser.
import type {
  ActionDef,
  RecipeDef,
  ResourceDef,
  UpgradeDef,
  BuildingDef,
  EquipSlotDef,
  RarityDef,
  ExpeditionDef,
} from "./config";
import type { GearItem } from "../engine/economy";

export type Side = "buy" | "sell";
export type OrderType = "market" | "limit";

// ---- client -> server ----
export type ClientMsg =
  | { t: "join"; name: string; token?: string }
  | { t: "setAction"; action: string } // ActionId, or "craft:<recipeId>"
  | { t: "claim" }
  | { t: "order"; resource: string; side: Side; orderType: OrderType; price?: number; qty: number }
  | { t: "cancel"; orderId: number }
  | { t: "upgrade"; key: string }
  | { t: "watch"; resource: string | null } // open/close the full order-book popup
  | { t: "building"; key: string }
  | { t: "equip"; itemId: number }
  | { t: "unequip"; slot: string }
  | { t: "scrap"; itemId: number }
  | { t: "dispatch"; slot: number; tier: number }
  | { t: "buyExpSlot" };

// ---- server -> client ----
export interface DepthLevel {
  price: number;
  qty: number;
}

export interface ResourceTick {
  id: string;
  last: number;
  bid: number | null;
  ask: number | null;
  bids: DepthLevel[];
  asks: DepthLevel[];
  history: number[];
}

export interface ActiveEventView {
  kind: string;
  headline: string;
  icon: string;
  resources: string[];
  anchorMult: number;
  endsAt: number;
}

export interface OpenOrderView {
  id: number;
  resource: string;
  side: Side;
  price: number;
  qty: number;
}

export interface BookRow {
  id: number;
  price: number;
  qty: number;
  mine: boolean; // one of the viewer's own resting orders
}

export interface LeaderRow {
  id: string;
  name: string;
  netWorth: number;
}

export type GearView = GearItem & { id: number };
export interface ExpeditionView {
  slot: number;
  tier: number;
  endsAt: number;
}

export type ServerMsg =
  | {
      t: "config";
      playerId: string;
      startGold: number;
      resources: ResourceDef[];
      actions: ActionDef[];
      recipes: RecipeDef[];
      upgrades: UpgradeDef[];
      buildings: BuildingDef[];
      equipSlots: EquipSlotDef[];
      rarities: RarityDef[];
      expeditions: ExpeditionDef[];
    }
  | {
      t: "you";
      gold: number;
      inventory: Record<string, number>;
      upgrades: Record<string, number>;
      currentAction: string | null;
      actionStartedAt: number | null;
      actionDurationMs: number | null;
      orders: OpenOrderView[];
      netWorth: number;
      feeRate: number;
      now: number;
      buildings: Record<string, number>;
      equipment: Record<string, GearView>;
      items: GearView[];
      expeditions: ExpeditionView[];
      expeditionSlots: number;
      ep: number;
      score: number;
      bonuses: Record<string, number>;
    }
  | { t: "market"; resources: ResourceTick[]; events: ActiveEventView[]; now: number }
  | { t: "book"; resource: string; last: number; asks: BookRow[]; bids: BookRow[] }
  | { t: "leaderboard"; rows: LeaderRow[] }
  | { t: "news"; headline: string; icon: string }
  | { t: "error"; message: string };
