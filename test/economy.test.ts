import { describe, it, expect } from "vitest";
import {
  canClaim,
  computeYield,
  effectiveDuration,
  upgradeCost,
  marketFeeRate,
  parseAction,
} from "../src/engine/economy";
import { ACTIONS, UPGRADES } from "../src/shared/config";

const labor = ACTIONS.find((a) => a.id === "labor")!;
const chop = ACTIONS.find((a) => a.id === "chop")!;

describe("canClaim", () => {
  it("rejects a claim before the action has finished", () => {
    const start = 10_000;
    expect(canClaim(start, 5000, start + 1000)).toBe(false); // way early
    expect(canClaim(start, 5000, start + 4000)).toBe(false); // still early past fudge
  });

  it("allows a claim once the duration has elapsed (with jitter fudge)", () => {
    const start = 10_000;
    expect(canClaim(start, 5000, start + 4800)).toBe(true); // within 250ms fudge
    expect(canClaim(start, 5000, start + 5000)).toBe(true);
    expect(canClaim(start, 5000, start + 9000)).toBe(true);
  });
});

describe("effectiveDuration", () => {
  it("speeds up actions with the speed upgrade", () => {
    expect(effectiveDuration(5000, {})).toBe(5000);
    expect(effectiveDuration(5000, { speed: 1 })).toBe(4600);
    expect(effectiveDuration(5000, { speed: 5 })).toBeLessThan(3400);
  });
});

describe("computeYield", () => {
  it("gives flat gold for labor and scales with yield level", () => {
    const base = computeYield(labor, {}, () => 0.99);
    expect(base).toMatchObject({ gold: 8, qty: 0, crit: false });
    const upg = computeYield(labor, { yield: 2 }, () => 0.99);
    expect(upg.gold).toBe(12); // 8 + 2*2
  });

  it("gives one resource unit per chop, doubled on a crit", () => {
    const normal = computeYield(chop, { crit: 5 }, () => 0.99); // 0.99 > 0.40 -> no crit
    expect(normal).toMatchObject({ resource: "wood", qty: 1, crit: false });
    const crit = computeYield(chop, { crit: 5 }, () => 0.01); // 0.01 < 0.40 -> crit
    expect(crit).toMatchObject({ resource: "wood", qty: 2, crit: true });
  });
});

describe("upgradeCost", () => {
  it("grows geometrically with the level already owned", () => {
    const speed = UPGRADES.find((u) => u.key === "speed")!;
    expect(upgradeCost(speed, 0)).toBe(120);
    expect(upgradeCost(speed, 1)).toBe(216); // 120 * 1.8
  });
});

describe("marketFeeRate", () => {
  it("drops with the fee upgrade but never below the floor", () => {
    expect(marketFeeRate({})).toBeCloseTo(0.03);
    expect(marketFeeRate({ fee: 2 })).toBeCloseTo(0.02);
    expect(marketFeeRate({ fee: 99 })).toBe(0.005);
  });
});

describe("parseAction", () => {
  it("parses gathering actions and craft recipes", () => {
    expect(parseAction("chop")).toMatchObject({ kind: "action" });
    expect(parseAction("craft:plank")).toMatchObject({ kind: "craft" });
    expect(parseAction("craft:nope")).toBeNull();
    expect(parseAction("bogus")).toBeNull();
  });
});
