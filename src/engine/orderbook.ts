// Pure price-time-priority matching engine. No storage, no I/O — just data in,
// fills out — so it is fully unit testable. The Durable Object pulls resting
// orders out of SQLite, calls matchOrder(), then applies the resulting fills
// (and any remainder) back to SQLite atomically.

export type Side = "buy" | "sell";

export interface RestingOrder {
  id: number;
  ownerId: string;
  price: number;
  qty: number;
}

export interface Fill {
  restingId: number;
  restingOwnerId: string;
  price: number;
  qty: number;
}

export interface MatchResult {
  fills: Fill[];
  remaining: number;
}

/**
 * Match an incoming order against the opposite side of the book.
 *
 * `resting` MUST already be sorted best-first:
 *   - incoming BUY  -> resting sells ordered by price ASC, then oldest id ASC
 *   - incoming SELL -> resting buys  ordered by price DESC, then oldest id ASC
 *
 * Trades execute at the resting (maker) price. Orders owned by `ownerId` are
 * skipped (self-trade prevention). For a market order pass limitPrice
 * Infinity (buy) or 0 (sell) so every crossable level is taken.
 */
export function matchOrder(
  ownerId: string,
  side: Side,
  limitPrice: number,
  qty: number,
  resting: RestingOrder[],
): MatchResult {
  const fills: Fill[] = [];
  let remaining = Math.floor(qty);

  for (const r of resting) {
    if (remaining <= 0) break;
    if (r.ownerId === ownerId) continue; // never trade with yourself
    const crosses = side === "buy" ? r.price <= limitPrice : r.price >= limitPrice;
    if (!crosses) break; // resting is best-first, so nothing past here crosses either
    const take = Math.min(remaining, r.qty);
    if (take <= 0) continue;
    fills.push({ restingId: r.id, restingOwnerId: r.ownerId, price: r.price, qty: take });
    remaining -= take;
  }

  return { fills, remaining };
}
