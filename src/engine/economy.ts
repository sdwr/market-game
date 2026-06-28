// Pure helpers for action timing, yields, costs, fees, gear rolls and
// expedition odds. No storage — all unit testable. A player's gold upgrades,
// buildings and equipped gear are all aggregated into one `Mods` struct, which
// these functions consume.
import {
  ACTIONS,
  RECIPES,
  RARITIES,
  GEAR_AFFIXES,
  EQUIP_SLOTS,
  BASE_FEE,
  BASE_INVENTORY_CAP,
  emptyMods,
  type ActionDef,
  type RecipeDef,
  type UpgradeDef,
  type Mods,
  type ModStat,
  type BuildingDef,
  type ExpeditionDef,
} from "../shared/config";

export type UpgLevels = Record<string, number>;

export function actionById(id: string): ActionDef | undefined {
  return ACTIONS.find((a) => a.id === id);
}
export function recipeById(id: string): RecipeDef | undefined {
  return RECIPES.find((r) => r.id === id);
}
export function parseAction(
  current: string,
): { kind: "action"; action: ActionDef } | { kind: "craft"; recipe: RecipeDef } | null {
  if (current.startsWith("craft:")) {
    const recipe = recipeById(current.slice(6));
    return recipe ? { kind: "craft", recipe } : null;
  }
  const action = actionById(current);
  return action ? { kind: "action", action } : null;
}

const lvl = (upg: UpgLevels, key: string) => upg[key] ?? 0;

// ---- modifier aggregation ----------------------------------------------
export function modsFromUpgrades(upg: UpgLevels): Mods {
  const m = emptyMods();
  m.speedPct += 0.08 * lvl(upg, "speed");
  m.flatYield += lvl(upg, "yield");
  m.critChance += 0.08 * lvl(upg, "crit");
  m.capacityBonus += 50 * lvl(upg, "capacity");
  m.feeReduction += 0.005 * lvl(upg, "fee");
  return m;
}
export function addBuilding(m: Mods, def: BuildingDef, level: number): void {
  (m[def.stat] as number) += def.perLevel * level;
}
export function addStat(m: Mods, stat: ModStat | "ep", value: number): void {
  (m[stat] as number) += value;
}

// ---- action timing & yields --------------------------------------------
export function effectiveDuration(baseMs: number, mods: Mods): number {
  const s = Math.min(mods.speedPct, 9); // cap at 10x so nothing goes sub-tick
  return Math.max(400, Math.round(baseMs / (1 + s)));
}
export function canClaim(startedAt: number, durationMs: number, now: number, fudgeMs = 250): boolean {
  return now - startedAt >= durationMs - fudgeMs;
}

export interface YieldResult {
  gold: number;
  resource?: string;
  qty: number;
  crit: boolean;
}
export function computeYield(action: ActionDef, mods: Mods, rand: () => number): YieldResult {
  const crit = rand() < Math.min(mods.critChance, 0.9);
  const mult = crit ? 2 : 1;
  if (action.yieldKind === "gold") {
    const gold = Math.round((action.baseYield + 2 * mods.flatYield) * (1 + mods.yieldPct + mods.goldFind)) * mult;
    return { gold, qty: 0, crit };
  }
  const qty = Math.max(1, Math.round((action.baseYield + mods.flatYield) * (1 + mods.yieldPct))) * mult;
  return { gold: 0, resource: action.resource, qty, crit };
}

export function upgradeCost(def: UpgradeDef, currentLevel: number): number {
  return Math.round(def.baseCost * Math.pow(def.costGrowth, currentLevel));
}
export function inventoryCap(mods: Mods): number {
  return BASE_INVENTORY_CAP + mods.capacityBonus;
}
export function marketFeeRate(mods: Mods): number {
  return Math.max(0.005, BASE_FEE - mods.feeReduction);
}

// ---- gear rolls & expeditions ------------------------------------------
export interface GearAffixInstance {
  stat: ModStat;
  name: string;
  value: number;
  isPct: boolean;
}
export interface GearItem {
  name: string;
  slot: string;
  rarity: string;
  icon: string;
  affixes: GearAffixInstance[];
  ep: number;
}

function weightedRarityIndex(rand: () => number): number {
  const total = RARITIES.reduce((s, r) => s + r.weight, 0);
  let roll = rand() * total;
  for (let i = 0; i < RARITIES.length; i++) {
    roll -= RARITIES[i].weight;
    if (roll <= 0) return i;
  }
  return 0;
}

/** Roll a gear drop. `rarityBoost` nudges the rarity upward (higher tiers). */
export function rollGear(rarityBoost: number, rand: () => number): GearItem {
  let idx = weightedRarityIndex(rand);
  for (let i = 0; i < rarityBoost; i++) if (rand() < 0.5 && idx < RARITIES.length - 1) idx++;
  const rarity = RARITIES[idx];
  const slot = EQUIP_SLOTS[Math.floor(rand() * EQUIP_SLOTS.length)];

  const pool = [...GEAR_AFFIXES];
  const affixes: GearAffixInstance[] = [];
  for (let i = 0; i < rarity.affixCount && pool.length; i++) {
    const a = pool.splice(Math.floor(rand() * pool.length), 1)[0];
    const raw = a.base * rarity.mult * (0.8 + 0.4 * rand());
    affixes.push({ stat: a.stat, name: a.name, isPct: a.isPct, value: a.isPct ? Math.round(raw * 1e4) / 1e4 : Math.round(raw) });
  }
  return {
    name: `${rarity.name} ${slot.name}`,
    slot: slot.key,
    rarity: rarity.key,
    icon: slot.icon,
    affixes,
    ep: Math.round(rarity.epBase * (0.8 + 0.4 * rand())),
  };
}

export function expeditionSuccessChance(ep: number, def: ExpeditionDef): number {
  const denom = Math.max(60, def.epReq);
  const c = def.baseSuccess + 0.5 * ((ep - def.epReq) / denom);
  return Math.max(0.05, Math.min(0.97, c));
}
