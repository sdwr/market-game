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

// ---------------------------------------------------------------------------
// Progression: buildings (deterministic sink), equipment + expeditions (loot).
// ---------------------------------------------------------------------------

// Aggregate stat modifiers a player accumulates from gold upgrades, buildings,
// and equipped gear. Everything funnels into this one struct.
export type ModStat =
  | "speedPct"
  | "yieldPct"
  | "critChance"
  | "feeReduction"
  | "goldFind"
  | "capacityBonus";

export interface Mods {
  speedPct: number; // additive; actions run at baseMs / (1 + speedPct)
  yieldPct: number; // additive multiplier on yields
  flatYield: number; // flat +units (from the gold "yield" upgrade)
  critChance: number; // chance to double a yield
  feeReduction: number; // subtracted from the base market fee
  goldFind: number; // additive multiplier on gold income
  capacityBonus: number; // +carry capacity per resource
  ep: number; // expedition power (gear only)
}
export function emptyMods(): Mods {
  return { speedPct: 0, yieldPct: 0, flatYield: 0, critChance: 0, feeReduction: 0, goldFind: 0, capacityBonus: 0, ep: 0 };
}

// Buildings: linear reward per level, superlinear cost. One per resource so
// maxing everything pulls demand across the whole market.
export interface BuildingDef {
  key: string;
  name: string;
  icon: string;
  consumes: ResourceId;
  stat: ModStat;
  perLevel: number; // stat gained per level (fraction, or flat for capacity)
  isPct: boolean;
  costBase: number; // resource cost coefficient
  goldBase: number; // gold cost coefficient
  costExp: number; // superlinear exponent
  desc: string;
}
export const BUILDINGS: BuildingDef[] = [
  { key: "sawmill", name: "Sawmill", icon: "🏭", consumes: "wood", stat: "speedPct", perLevel: 0.04, isPct: true, costBase: 25, goldBase: 40, costExp: 2.0, desc: "Speeds up every action." },
  { key: "mineshaft", name: "Mineshaft", icon: "⛰️", consumes: "ore", stat: "yieldPct", perLevel: 0.04, isPct: true, costBase: 25, goldBase: 40, costExp: 2.0, desc: "Larger gathering yields." },
  { key: "apothecary", name: "Apothecary", icon: "⚗️", consumes: "herb", stat: "critChance", perLevel: 0.03, isPct: true, costBase: 30, goldBase: 40, costExp: 2.0, desc: "Chance to double a yield." },
  { key: "fishery", name: "Fishery", icon: "🛶", consumes: "fish", stat: "goldFind", perLevel: 0.05, isPct: true, costBase: 30, goldBase: 40, costExp: 2.0, desc: "More gold from labor & sales." },
  { key: "carpenter", name: "Carpenter's Hall", icon: "🪛", consumes: "plank", stat: "capacityBonus", perLevel: 30, isPct: false, costBase: 8, goldBase: 80, costExp: 2.0, desc: "Carry more of each good." },
  { key: "guildhall", name: "Guild Hall", icon: "🏛️", consumes: "ingot", stat: "feeReduction", perLevel: 0.003, isPct: true, costBase: 6, goldBase: 120, costExp: 2.0, desc: "Cheaper market trades." },
];
/** Cost to take a building from `level` to `level+1`. */
export function buildingCost(def: BuildingDef, level: number): { resource: number; gold: number } {
  const L = level + 1;
  return { resource: Math.ceil(def.costBase * Math.pow(L, def.costExp)), gold: Math.ceil(def.goldBase * Math.pow(L, def.costExp)) };
}

// Equipment slots (one shared loadout on your Trader).
export interface EquipSlotDef {
  key: string;
  name: string;
  icon: string;
}
export const EQUIP_SLOTS: EquipSlotDef[] = [
  { key: "head", name: "Head", icon: "🪖" },
  { key: "chest", name: "Chest", icon: "🧥" },
  { key: "hands", name: "Hands", icon: "🧤" },
  { key: "boots", name: "Boots", icon: "🥾" },
  { key: "mainhand", name: "Main Hand", icon: "⚔️" },
  { key: "offhand", name: "Off Hand", icon: "🛡️" },
  { key: "amulet", name: "Amulet", icon: "📿" },
  { key: "ring1", name: "Ring I", icon: "💍" },
  { key: "ring2", name: "Ring II", icon: "💍" },
];

export interface RarityDef {
  key: string;
  name: string;
  color: string;
  weight: number; // base drop weight
  affixCount: number;
  mult: number; // affix magnitude multiplier
  epBase: number; // expedition power granted
}
export const RARITIES: RarityDef[] = [
  { key: "common", name: "Common", color: "#9aa6b2", weight: 60, affixCount: 1, mult: 1, epBase: 5 },
  { key: "uncommon", name: "Uncommon", color: "#3fb950", weight: 26, affixCount: 1, mult: 1.6, epBase: 10 },
  { key: "rare", name: "Rare", color: "#58a6ff", weight: 10, affixCount: 2, mult: 2.4, epBase: 20 },
  { key: "epic", name: "Epic", color: "#bc8cff", weight: 3.4, affixCount: 2, mult: 3.6, epBase: 38 },
  { key: "legendary", name: "Legendary", color: "#f5c451", weight: 0.6, affixCount: 3, mult: 5.5, epBase: 70 },
];

// Gear affix pool — leans toward treasure/market stats so gear feels distinct
// from the industry stats buildings provide.
export interface AffixDef {
  stat: ModStat;
  name: string;
  base: number;
  isPct: boolean;
}
export const GEAR_AFFIXES: AffixDef[] = [
  { stat: "goldFind", name: "Gold Find", base: 0.04, isPct: true },
  { stat: "feeReduction", name: "Market Savvy", base: 0.004, isPct: true },
  { stat: "critChance", name: "Fortune", base: 0.03, isPct: true },
  { stat: "yieldPct", name: "Bounty", base: 0.03, isPct: true },
  { stat: "speedPct", name: "Haste", base: 0.03, isPct: true },
  { stat: "capacityBonus", name: "Satchel", base: 20, isPct: false },
];

// Expeditions: dispatch an explorer, wait, collect loot on success.
export interface ExpeditionDef {
  tier: number;
  name: string;
  icon: string;
  durationMs: number;
  epReq: number;
  baseSuccess: number;
  rarityBoost: number; // shifts the rarity roll upward
  supply: { resource: ResourceId; qty: number }[];
  goldReward: number;
}
export const EXPEDITIONS: ExpeditionDef[] = [
  { tier: 1, name: "Town Outskirts", icon: "🌳", durationMs: 60_000, epReq: 0, baseSuccess: 0.9, rarityBoost: 0, supply: [{ resource: "fish", qty: 5 }], goldReward: 60 },
  { tier: 2, name: "Old Mineworks", icon: "⛏️", durationMs: 300_000, epReq: 40, baseSuccess: 0.75, rarityBoost: 1, supply: [{ resource: "herb", qty: 8 }, { resource: "plank", qty: 2 }], goldReward: 250 },
  { tier: 3, name: "Sunken Ruins", icon: "🏛️", durationMs: 900_000, epReq: 120, baseSuccess: 0.6, rarityBoost: 2, supply: [{ resource: "ingot", qty: 5 }], goldReward: 900 },
  { tier: 4, name: "Dragon's Hoard", icon: "🐉", durationMs: 1_800_000, epReq: 300, baseSuccess: 0.45, rarityBoost: 3, supply: [{ resource: "ingot", qty: 15 }, { resource: "plank", qty: 15 }], goldReward: 3500 },
];

export const START_EXPEDITION_SLOTS = 1;
export const MAX_EXPEDITION_SLOTS = 5;
/** Gold cost to buy the slot that takes you from `slots` to `slots+1`. */
export function expeditionSlotCost(slots: number): number {
  return Math.ceil(2000 * Math.pow(slots, 2.2));
}
