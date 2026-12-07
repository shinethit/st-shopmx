// Loyalty + tiers (v2.7) — PURE helpers only.
//
// No Dexie, no Firebase, no I/O of any kind: tier and earn math is
// computed from stored values alone, on every read, in every
// context (POS totals, customers page, receipts). There is NO
// stored tier field and NO migration — a customer's tier is a
// function of their PEAK spend and the CURRENT settings, so
// retuning thresholds/multipliers in Settings takes effect
// immediately, and a tier can never be stale. "Never downgrade"
// (DQ-3) is implemented by a stored spend watermark: the
// customer's optional peakTotalSpent holds the highest lifetime
// totalSpent ever reached; it is raised ONLY by the paid-sale
// checkout write (in the same write as totalSpent) and NEVER by
// returns, so a return that drops net totalSpent below a
// threshold cannot demote the tier. Callers must pass
// effectiveTierSpend(customer) — never raw totalSpent — into
// tierFor/tierDisplay. Customers without a watermark seed lazily
// (peak ?? totalSpent); pre-return peaks are unrecoverable from
// stored net data and are never estimated.

export interface LoyaltySettings {
  pointsPerAmount: number;
  pointsRedeemValue: number;
  tier2Threshold: number;
  tier3Threshold: number;
  tier1Multiplier: number;
  tier2Multiplier: number;
  tier3Multiplier: number;
}

export const DEFAULT_LOYALTY: LoyaltySettings = {
  pointsPerAmount: 1000,
  pointsRedeemValue: 10,
  tier2Threshold: 500000,
  tier3Threshold: 2000000,
  tier1Multiplier: 1,
  tier2Multiplier: 1.5,
  tier3Multiplier: 2,
};

const positive = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;

// Sanitise any stored/partial settings row into a valid
// LoyaltySettings. Invalid values fall back to the defaults; the
// tier3/tier2 ordering is repaired deterministically (tier3 =
// tier2 x 2) because tierFor requires tier3 > tier2. The Settings
// UI refuses to SAVE an invalid set, so this path only ever sees
// corrupt or legacy rows. Unknown fields are ignored.
export function resolveLoyaltySettings(s: Partial<LoyaltySettings>): LoyaltySettings {
  const tier2 = positive(s.tier2Threshold, DEFAULT_LOYALTY.tier2Threshold);
  let tier3 = positive(s.tier3Threshold, DEFAULT_LOYALTY.tier3Threshold);
  if (!(tier3 > tier2)) tier3 = tier2 * 2;
  return {
    pointsPerAmount: positive(s.pointsPerAmount, DEFAULT_LOYALTY.pointsPerAmount),
    pointsRedeemValue: positive(s.pointsRedeemValue, DEFAULT_LOYALTY.pointsRedeemValue),
    tier2Threshold: tier2,
    tier3Threshold: tier3,
    tier1Multiplier: positive(s.tier1Multiplier, DEFAULT_LOYALTY.tier1Multiplier),
    tier2Multiplier: positive(s.tier2Multiplier, DEFAULT_LOYALTY.tier2Multiplier),
    tier3Multiplier: positive(s.tier3Multiplier, DEFAULT_LOYALTY.tier3Multiplier),
  };
}

// Peak spend for tiers (v2.7 repair, DQ-3 "never downgrade"):
// max(net totalSpent, stored peakTotalSpent watermark). The
// watermark is raised ONLY on paid sales; returns lower the net
// figure but never the watermark, so the tier basis never falls.
// A missing watermark (every pre-repair customer) seeds lazily
// from totalSpent — no migration, no backfill. Pure: no reads.
export function effectiveTierSpend(c: { totalSpent?: number; peakTotalSpent?: number }): number {
  const spent = c.totalSpent || 0;
  const peak = c.peakTotalSpent ?? spent;
  return Math.max(spent, peak);
}

export interface TierInfo {
  tier: 1 | 2 | 3;
  nameMy: string;
  multiplier: number;
  nextNameMy: string | null;
  nextThreshold: number | null;
}

// Tier from an EFFECTIVE spend: callers pass
// effectiveTierSpend(customer), never raw totalSpent, so the
// watermark — not the return-lowered net figure — decides the tier.
export function tierFor(effectiveSpend: number, s: LoyaltySettings): TierInfo {
  if (effectiveSpend >= s.tier3Threshold) return { tier: 3, nameMy: 'ရွှေ', multiplier: s.tier3Multiplier, nextNameMy: null, nextThreshold: null };
  if (effectiveSpend >= s.tier2Threshold) return { tier: 2, nameMy: 'ငွေ', multiplier: s.tier2Multiplier, nextNameMy: 'ရွှေ', nextThreshold: s.tier3Threshold };
  return { tier: 1, nameMy: 'ပုံမှန်', multiplier: s.tier1Multiplier, nextNameMy: 'ငွေ', nextThreshold: s.tier2Threshold };
}

// Full display string for the customers page, e.g.
// "အဆင့်: ငွေ — ရွှေရောက်ရန် 1,200,000 ကျပ်လို" /
// "အဆင့်: ရွှေ — နောက် အဆင့်မရှိ".
export function tierDisplay(effectiveSpend: number, s: LoyaltySettings): string {
  const t = tierFor(effectiveSpend, s);
  if (t.nextThreshold == null || t.nextNameMy == null) return 'အဆင့်: ' + t.nameMy + ' — နောက် အဆင့်မရှိ';
  return 'အဆင့်: ' + t.nameMy + ' — ' + t.nextNameMy + 'ရောက်ရန် ' + Math.max(0, t.nextThreshold - effectiveSpend).toLocaleString() + ' Ksလို';
}

// Exact earn formula (design section 1.2):
// floor(floor(total / rate) x multiplier). Zero for non-positive
// totals; an invalid rate falls back to the default.
export function earnPointsFor(total: number, s: LoyaltySettings, multiplier: number): number {
  if (!(total > 0)) return 0;
  const rate = positive(s.pointsPerAmount, DEFAULT_LOYALTY.pointsPerAmount);
  const m = typeof multiplier === 'number' && Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
  return Math.floor(Math.floor(total / rate) * m);
}
