// ---------------------------------------------------------------------------
// Static game configuration. This is the single source of truth for resources,
// actions, recipes, upgrades and catalyst events. The server ships the whole
// thing to the client on join (the `config` message) so the UI renders from it
// and we never duplicate game data in the browser.
// ---------------------------------------------------------------------------

export type ResourceId = "wood" | "ore" | "herb" | "fish" | "plank" | "ingot";

export interface ResourceDef {
  id: ResourceId;
  name: string;
  tier: 1 | 2;
  basePrice: number; // anchor fair value the market drifts toward
  icon: string;
}

export const RESOURCES: ResourceDef[] = [
  { id: "wood", name: "Wood", tier: 1, basePrice: 100, icon: "🪵" },
  { id: "ore", name: "Ore", tier: 1, basePrice: 140, icon: "🪨" },
  { id: "herb", name: "Herb", tier: 1, basePrice: 80, icon: "🌿" },
  { id: "fish", name: "Fish", tier: 1, basePrice: 90, icon: "🐟" },
  { id: "plank", name: "Plank", tier: 2, basePrice: 280, icon: "🟫" },
  { id: "ingot", name: "Ingot", tier: 2, basePrice: 380, icon: "🔩" },
];

export type ActionId = "labor" | "forage" | "chop" | "mine" | "fish";

export interface ActionDef {
  id: ActionId;
  name: string;
  baseDurationMs: number;
  yieldKind: "gold" | "resource";
  resource?: ResourceId;
  baseYield: number; // gold amount (labor) or resource qty
  icon: string;
  desc: string;
}

export const ACTIONS: ActionDef[] = [
  { id: "labor", name: "Labor", baseDurationMs: 5000, yieldKind: "gold", baseYield: 8, icon: "💪", desc: "Honest work for steady gold. Always pays." },
  { id: "forage", name: "Forage", baseDurationMs: 5000, yieldKind: "resource", resource: "herb", baseYield: 1, icon: "🌿", desc: "Gather herbs from the wild." },
  { id: "chop", name: "Chop", baseDurationMs: 5000, yieldKind: "resource", resource: "wood", baseYield: 1, icon: "🪓", desc: "Fell trees for wood." },
  { id: "mine", name: "Mine", baseDurationMs: 6000, yieldKind: "resource", resource: "ore", baseYield: 1, icon: "⛏️", desc: "Dig ore out of the rock." },
  { id: "fish", name: "Fish", baseDurationMs: 4000, yieldKind: "resource", resource: "fish", baseYield: 1, icon: "🎣", desc: "Catch fish by the river. Quick but cheap." },
];

export interface RecipeDef {
  id: string;
  name: string;
  inputs: { resource: ResourceId; qty: number }[];
  output: { resource: ResourceId; qty: number };
  durationMs: number;
  icon: string;
}

export const RECIPES: RecipeDef[] = [
  { id: "plank", name: "Saw Planks", inputs: [{ resource: "wood", qty: 2 }], output: { resource: "plank", qty: 1 }, durationMs: 5000, icon: "🪚" },
  { id: "ingot", name: "Smelt Ingot", inputs: [{ resource: "ore", qty: 2 }], output: { resource: "ingot", qty: 1 }, durationMs: 6000, icon: "🔥" },
];

export interface UpgradeDef {
  key: string;
  name: string;
  desc: string;
  maxLevel: number;
  baseCost: number;
  costGrowth: number; // cost multiplier per level already owned
  icon: string;
}

export const UPGRADES: UpgradeDef[] = [
  { key: "speed", name: "Swift Hands", desc: "Actions complete 8% faster per level.", maxLevel: 5, baseCost: 120, costGrowth: 1.8, icon: "⚡" },
  { key: "yield", name: "Bountiful", desc: "+1 resource (or +2 gold) per action per level.", maxLevel: 5, baseCost: 160, costGrowth: 2.0, icon: "📦" },
  { key: "crit", name: "Lucky Strike", desc: "+8% chance to double an action's yield per level.", maxLevel: 5, baseCost: 140, costGrowth: 1.9, icon: "🍀" },
  { key: "capacity", name: "Big Pack", desc: "+50 carry capacity per resource per level.", maxLevel: 5, baseCost: 90, costGrowth: 1.7, icon: "🎒" },
  { key: "fee", name: "Guild Member", desc: "-0.5% market sell fee per level.", maxLevel: 5, baseCost: 200, costGrowth: 2.0, icon: "🤝" },
];

export interface EventDef {
  kind: string;
  headline: string;
  resource: ResourceId | ResourceId[];
  anchorMult: number; // >1 pushes the fair value up, <1 down
  durationMs: number;
  icon: string;
}

export const EVENTS: EventDef[] = [
  { kind: "war", headline: "War declared! Armies clamor for ore and ingots.", resource: ["ore", "ingot"], anchorMult: 1.6, durationMs: 45000, icon: "⚔️" },
  { kind: "plague", headline: "Plague spreads! Healers buy every herb in sight.", resource: "herb", anchorMult: 1.7, durationMs: 40000, icon: "☣️" },
  { kind: "mine_collapse", headline: "Mine collapse! Ore supply is crippled.", resource: "ore", anchorMult: 1.8, durationMs: 35000, icon: "🪨" },
  { kind: "harvest", headline: "Bumper harvest! Herbs flood the market.", resource: "herb", anchorMult: 0.55, durationMs: 40000, icon: "🌾" },
  { kind: "fishing_boom", headline: "Fishing boom! Nets overflow and prices sink.", resource: "fish", anchorMult: 0.5, durationMs: 35000, icon: "🐟" },
  { kind: "timber_rush", headline: "Construction boom! Timber and planks climb.", resource: ["wood", "plank"], anchorMult: 1.5, durationMs: 40000, icon: "🏗️" },
];

export const START_GOLD = 200;
export const TICK_MS = 1000;
export const HISTORY_LEN = 48;
export const BASE_INVENTORY_CAP = 100;
export const BASE_FEE = 0.03;
