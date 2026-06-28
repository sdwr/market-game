// Pure helpers for action timing, yields, upgrade costs and market fees.
// Kept free of storage so the rules are unit testable in isolation.
import {
  ACTIONS,
  RECIPES,
  BASE_FEE,
  BASE_INVENTORY_CAP,
  type ActionDef,
  type RecipeDef,
  type UpgradeDef,
} from "../shared/config";

export type UpgLevels = Record<string, number>;

export function actionById(id: string): ActionDef | undefined {
  return ACTIONS.find((a) => a.id === id);
}

export function recipeById(id: string): RecipeDef | undefined {
  return RECIPES.find((r) => r.id === id);
}

/** Parse a current_action value, which is either an action id or "craft:<id>". */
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

/** Effective action/craft duration after the speed upgrade. */
export function effectiveDuration(baseMs: number, upg: UpgLevels): number {
  return Math.round(baseMs * Math.pow(0.92, lvl(upg, "speed")));
}

/** True once enough real time has elapsed; a small fudge absorbs network jitter. */
export function canClaim(startedAt: number, durationMs: number, now: number, fudgeMs = 250): boolean {
  return now - startedAt >= durationMs - fudgeMs;
}

export interface YieldResult {
  gold: number;
  resource?: string;
  qty: number;
  crit: boolean;
}

/** Resolve what a completed gathering action grants. `rand` in [0,1). */
export function computeYield(action: ActionDef, upg: UpgLevels, rand: () => number): YieldResult {
  const critChance = 0.08 * lvl(upg, "crit");
  const crit = rand() < critChance;
  const mult = crit ? 2 : 1;
  if (action.yieldKind === "gold") {
    return { gold: (action.baseYield + 2 * lvl(upg, "yield")) * mult, qty: 0, crit };
  }
  return { gold: 0, resource: action.resource, qty: (action.baseYield + lvl(upg, "yield")) * mult, crit };
}

/** Gold price to buy the next level of an upgrade given the level already owned. */
export function upgradeCost(def: UpgradeDef, currentLevel: number): number {
  return Math.round(def.baseCost * Math.pow(def.costGrowth, currentLevel));
}

export function inventoryCap(upg: UpgLevels): number {
  return BASE_INVENTORY_CAP + 50 * lvl(upg, "capacity");
}

/** Sell-side fee rate; whoever receives gold from a trade pays it (a gold sink). */
export function marketFeeRate(upg: UpgLevels): number {
  return Math.max(0.005, BASE_FEE - 0.005 * lvl(upg, "fee"));
}
