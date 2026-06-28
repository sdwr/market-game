// Catalyst event scheduling. Events temporarily multiply a resource's anchor
// (the price the market mean-reverts toward), which the bot quotes track, so a
// headline visibly drags prices around for everyone — even with no players.
import { EVENTS, type ResourceId } from "../shared/config";

export interface ActiveEvent {
  kind: string;
  headline: string;
  icon: string;
  resources: ResourceId[];
  anchorMult: number;
  endsAt: number;
}

/** Roll for a new event. Returns one to start, or null. `rand` in [0,1). */
export function maybeStartEvent(
  active: ActiveEvent[],
  now: number,
  rand: () => number,
  chance: number,
): ActiveEvent | null {
  if (active.length >= 2) return null; // keep the world legible
  if (rand() >= chance) return null;
  const def = EVENTS[Math.floor(rand() * EVENTS.length)];
  if (!def || active.some((e) => e.kind === def.kind)) return null;
  const resources = Array.isArray(def.resource) ? def.resource : [def.resource];
  return {
    kind: def.kind,
    headline: def.headline,
    icon: def.icon,
    resources,
    anchorMult: def.anchorMult,
    endsAt: now + def.durationMs,
  };
}

/** Anchor for a resource after stacking any active event multipliers. */
export function effectiveAnchor(resource: ResourceId, base: number, active: ActiveEvent[]): number {
  let mult = 1;
  for (const e of active) if (e.resources.includes(resource)) mult *= e.anchorMult;
  return base * mult;
}
