import { describe, it, expect } from "vitest";
import {
  canClaim,
  computeYield,
  effectiveDuration,
  upgradeCost,
  marketFeeRate,
  inventoryCap,
  modsFromUpgrades,
  parseAction,
  rollGear,
  expeditionSuccessChance,
} from "../src/engine/economy";
import { ACTIONS, UPGRADES, EXPEDITIONS, RARITIES, EQUIP_SLOTS, emptyMods } from "../src/shared/config";

const labor = ACTIONS.find((a) => a.id === "labor")!;
const chop = ACTIONS.find((a) => a.id === "chop")!;
const mods = (over: Partial<ReturnType<typeof emptyMods>> = {}) => ({ ...emptyMods(), ...over });

describe("canClaim", () => {
  it("rejects early and allows once finished (with jitter fudge)", () => {
    const start = 10_000;
    expect(canClaim(start, 5000, start + 1000)).toBe(false);
    expect(canClaim(start, 5000, start + 4800)).toBe(true);
    expect(canClaim(start, 5000, start + 5000)).toBe(true);
  });
});

describe("effectiveDuration", () => {
  it("speeds up with speedPct and never goes sub-floor", () => {
    expect(effectiveDuration(5000, emptyMods())).toBe(5000);
    expect(effectiveDuration(5000, mods({ speedPct: 1 }))).toBe(2500); // 2x
    expect(effectiveDuration(5000, mods({ speedPct: 100 }))).toBe(500); // capped at 10x => 500
  });
});

describe("computeYield", () => {
  it("gold scales with flatYield, yieldPct and goldFind; crit doubles", () => {
    expect(computeYield(labor, emptyMods(), () => 0.99)).toMatchObject({ gold: 8, crit: false });
    expect(computeYield(labor, mods({ flatYield: 2 }), () => 0.99).gold).toBe(12); // 8 + 2*2
    expect(computeYield(labor, mods({ goldFind: 0.5 }), () => 0.99).gold).toBe(12); // 8 * 1.5
    expect(computeYield(labor, mods({ critChance: 1 }), () => 0.01).gold).toBe(16); // doubled
  });
  it("resource yield scales with yieldPct and crits", () => {
    expect(computeYield(chop, emptyMods(), () => 0.99)).toMatchObject({ resource: "wood", qty: 1 });
    expect(computeYield(chop, mods({ yieldPct: 1 }), () => 0.99).qty).toBe(2); // 1 * 2
    expect(computeYield(chop, mods({ critChance: 1 }), () => 0.01)).toMatchObject({ qty: 2, crit: true });
  });
});

describe("fees, capacity, costs", () => {
  it("fee drops with reduction but never below floor", () => {
    expect(marketFeeRate(emptyMods())).toBeCloseTo(0.03);
    expect(marketFeeRate(mods({ feeReduction: 0.01 }))).toBeCloseTo(0.02);
    expect(marketFeeRate(mods({ feeReduction: 1 }))).toBe(0.005);
  });
  it("capacity adds to the base", () => {
    expect(inventoryCap(emptyMods())).toBe(100);
    expect(inventoryCap(mods({ capacityBonus: 150 }))).toBe(250);
  });
  it("upgrade cost grows geometrically", () => {
    const speed = UPGRADES.find((u) => u.key === "speed")!;
    expect(upgradeCost(speed, 0)).toBe(120);
    expect(upgradeCost(speed, 1)).toBe(216);
  });
});

describe("modsFromUpgrades", () => {
  it("maps gold-upgrade levels into the mods struct", () => {
    const m = modsFromUpgrades({ speed: 2, yield: 1, crit: 1, capacity: 1, fee: 2 });
    expect(m.speedPct).toBeCloseTo(0.16);
    expect(m.flatYield).toBe(1);
    expect(m.critChance).toBeCloseTo(0.08);
    expect(m.capacityBonus).toBe(50);
    expect(m.feeReduction).toBeCloseTo(0.01);
  });
});

describe("parseAction", () => {
  it("parses actions and craft recipes", () => {
    expect(parseAction("chop")).toMatchObject({ kind: "action" });
    expect(parseAction("craft:plank")).toMatchObject({ kind: "craft" });
    expect(parseAction("craft:nope")).toBeNull();
    expect(parseAction("bogus")).toBeNull();
  });
});

describe("rollGear", () => {
  it("is deterministic with a fixed rng (lowest rarity)", () => {
    const g = rollGear(0, () => 0);
    expect(g).toMatchObject({ rarity: "common", slot: "head", ep: 4 });
    expect(g.affixes).toHaveLength(1);
    expect(g.affixes[0].value).toBeGreaterThan(0);
  });
  it("always returns a structurally valid item", () => {
    const slots = new Set(EQUIP_SLOTS.map((s) => s.key));
    const rarities = new Map(RARITIES.map((r) => [r.key, r.affixCount]));
    for (let i = 0; i < 300; i++) {
      const g = rollGear(2, Math.random);
      expect(slots.has(g.slot)).toBe(true);
      expect(rarities.has(g.rarity)).toBe(true);
      expect(g.affixes).toHaveLength(rarities.get(g.rarity)!);
      expect(g.ep).toBeGreaterThan(0);
    }
  });
});

describe("expeditionSuccessChance", () => {
  const t1 = EXPEDITIONS[0]; // epReq 0, base 0.9
  const t4 = EXPEDITIONS[3]; // epReq 300, base 0.45
  it("rises with EP and clamps to [0.05, 0.97]", () => {
    expect(expeditionSuccessChance(0, t1)).toBeCloseTo(0.9);
    expect(expeditionSuccessChance(1000, t1)).toBe(0.97); // capped
    expect(expeditionSuccessChance(0, t4)).toBe(0.05); // far under-geared => floored
    expect(expeditionSuccessChance(300, t4)).toBeCloseTo(0.45);
  });
});
