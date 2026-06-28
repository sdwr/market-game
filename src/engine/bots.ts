// Market-maker bots. Each tick the fair value drifts (mean-reverting random
// walk toward the anchor) and bots repost a fresh ladder of limit orders around
// it, guaranteeing the book always has depth — the market is liquid and alive
// with zero human players. Bots also occasionally take liquidity to print a
// trade and move the last price.

export interface BotQuote {
  side: "buy" | "sell";
  price: number;
  qty: number;
}

/** A laddered set of bids/asks around the fair value. */
export function botQuotes(fairValue: number, rand: () => number): BotQuote[] {
  const quotes: BotQuote[] = [];
  const half = Math.max(1, Math.round(fairValue * 0.01));
  const step = Math.max(1, Math.round(fairValue * 0.015));
  for (let i = 0; i < 3; i++) {
    const offset = half + i * step;
    const bid = Math.max(1, Math.round(fairValue - offset));
    const ask = Math.max(bid + 1, Math.round(fairValue + offset));
    quotes.push({ side: "buy", price: bid, qty: 3 + Math.floor(rand() * 13) });
    quotes.push({ side: "sell", price: ask, qty: 3 + Math.floor(rand() * 13) });
  }
  return quotes;
}

/** Ornstein-Uhlenbeck-ish step: pull toward anchor plus a little noise. */
export function driftFairValue(
  fv: number,
  anchor: number,
  rand: () => number,
  theta = 0.12,
  sigma = 0.012,
): number {
  // sum of 4 uniforms - 2 gives a rough mean-0 bell shape in [-2, 2]
  const gauss = (rand() + rand() + rand() + rand() - 2) / 2;
  const next = fv + theta * (anchor - fv) + sigma * anchor * gauss;
  return Math.max(1, next);
}
