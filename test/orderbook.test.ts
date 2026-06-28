import { describe, it, expect } from "vitest";
import { matchOrder, type RestingOrder } from "../src/engine/orderbook";

// Resting sells sorted best-first for an incoming BUY: price ASC, then id ASC.
const sells: RestingOrder[] = [
  { id: 1, ownerId: "bot", price: 100, qty: 5 },
  { id: 2, ownerId: "bot", price: 100, qty: 5 }, // same price, later id = lower priority
  { id: 3, ownerId: "bot", price: 102, qty: 10 },
];

// Resting buys sorted best-first for an incoming SELL: price DESC, then id ASC.
const buys: RestingOrder[] = [
  { id: 10, ownerId: "bot", price: 99, qty: 4 },
  { id: 11, ownerId: "bot", price: 97, qty: 8 },
];

describe("matchOrder", () => {
  it("fills a marketable buy across price-time priority", () => {
    const r = matchOrder("alice", "buy", 102, 12, sells);
    expect(r.remaining).toBe(0);
    // 5 @100 (id1), 5 @100 (id2), 2 @102 (id3)
    expect(r.fills).toEqual([
      { restingId: 1, restingOwnerId: "bot", price: 100, qty: 5 },
      { restingId: 2, restingOwnerId: "bot", price: 100, qty: 5 },
      { restingId: 3, restingOwnerId: "bot", price: 102, qty: 2 },
    ]);
  });

  it("trades at the maker price, not the taker's limit", () => {
    const r = matchOrder("alice", "buy", 105, 3, sells);
    expect(r.fills[0].price).toBe(100); // got the cheaper resting price
    expect(r.remaining).toBe(0);
  });

  it("stops at the limit price and rests the remainder", () => {
    const r = matchOrder("alice", "buy", 100, 12, sells);
    // only the two 100-priced levels cross; 102 does not
    expect(r.fills.reduce((s, f) => s + f.qty, 0)).toBe(10);
    expect(r.remaining).toBe(2);
  });

  it("partially fills when book is thin", () => {
    const r = matchOrder("alice", "sell", 0, 20, buys); // market sell
    expect(r.fills.reduce((s, f) => s + f.qty, 0)).toBe(12); // 4 + 8
    expect(r.remaining).toBe(8);
  });

  it("matches a sell down the bid ladder best-first", () => {
    const r = matchOrder("alice", "sell", 97, 6, buys);
    expect(r.fills[0]).toEqual({ restingId: 10, restingOwnerId: "bot", price: 99, qty: 4 });
    expect(r.fills[1]).toEqual({ restingId: 11, restingOwnerId: "bot", price: 97, qty: 2 });
    expect(r.remaining).toBe(0);
  });

  it("prevents self-trading and skips own resting orders", () => {
    const mixed: RestingOrder[] = [
      { id: 1, ownerId: "alice", price: 100, qty: 5 }, // own order, must skip
      { id: 2, ownerId: "bot", price: 101, qty: 5 },
    ];
    const r = matchOrder("alice", "buy", 101, 5, mixed);
    expect(r.fills).toEqual([{ restingId: 2, restingOwnerId: "bot", price: 101, qty: 5 }]);
    expect(r.remaining).toBe(0);
  });

  it("returns no fills when nothing crosses", () => {
    const r = matchOrder("alice", "buy", 99, 5, sells); // best ask is 100
    expect(r.fills).toEqual([]);
    expect(r.remaining).toBe(5);
  });
});
