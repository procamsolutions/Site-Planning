// The one pricing schedule, in integer US cents. The website's pricing cards and calculator and
// the server's checkout all read it, and the server refuses a Stripe team Price that doesn't match it.
//
// Team plans use graduated pricing: each band's rate applies only to the seats inside that band,
// so every extra seat adds to the bill and buying one more never makes the total smaller.

export type Cycle = 'monthly' | 'yearly';
export const CYCLES: readonly Cycle[] = ['monthly', 'yearly'];

export const CURRENCY = 'usd';

/** Individual: one seat. */
export const INDIVIDUAL_CENTS: Readonly<Record<Cycle, number>> = { monthly: 1499, yearly: 13999 };

/** Team purchases: at least 5 seats; above 500, talk to us. */
export const TEAM_MIN_SEATS = 5;
export const TEAM_MAX_SEATS = 500;

export interface TeamTier {
  /** First seat in the band, counted from 1. */
  from: number;
  /** Last seat in the band, or null for no upper end. */
  upTo: number | null;
  /** Price of each seat inside this band. */
  cents: Readonly<Record<Cycle, number>>;
}

/** Seats 1–10, 11–29, 30 and up. Stripe's tier ends are the `upTo` values: 10, 29, unlimited. */
export const TEAM_TIERS: readonly TeamTier[] = [
  { from: 1, upTo: 10, cents: { monthly: 999, yearly: 9999 } },
  { from: 11, upTo: 29, cents: { monthly: 799, yearly: 7999 } },
  { from: 30, upTo: null, cents: { monthly: 599, yearly: 5999 } },
];

export function isCycle(value: unknown): value is Cycle {
  return value === 'monthly' || value === 'yearly';
}

/** A whole number of seats a team checkout accepts. */
export function isValidTeamSeats(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= TEAM_MIN_SEATS && value <= TEAM_MAX_SEATS;
}

export interface TierLine {
  from: number;
  to: number;
  seats: number;
  unitCents: number;
  subtotalCents: number;
}

/** How a team's bill splits across the bands. Throws on a seat count checkout wouldn't accept. */
export function teamBreakdown(seats: number, cycle: Cycle): TierLine[] {
  if (!isValidTeamSeats(seats)) throw new RangeError(`Team plans are for ${TEAM_MIN_SEATS} to ${TEAM_MAX_SEATS} seats.`);
  if (!isCycle(cycle)) throw new RangeError('Choose monthly or yearly.');
  const lines: TierLine[] = [];
  for (const tier of TEAM_TIERS) {
    if (seats < tier.from) break;
    const to = tier.upTo === null ? seats : Math.min(seats, tier.upTo);
    const count = to - tier.from + 1;
    lines.push({ from: tier.from, to, seats: count, unitCents: tier.cents[cycle], subtotalCents: count * tier.cents[cycle] });
  }
  return lines;
}

/** The team's total before tax, in cents. */
export function teamTotalCents(seats: number, cycle: Cycle): number {
  return teamBreakdown(seats, cycle).reduce((sum, line) => sum + line.subtotalCents, 0);
}

/** The tier a seat number falls in. */
export function tierForSeat(seat: number): TeamTier {
  return TEAM_TIERS.find((t) => seat >= t.from && (t.upTo === null || seat <= t.upTo)) ?? TEAM_TIERS[TEAM_TIERS.length - 1];
}

/** "$1,079.89" */
export function formatCents(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  return `${negative ? '-' : ''}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

/** Whole percent saved by paying yearly instead of 12 months, rounded down so it never overstates. */
export function yearlySavingsPercent(monthlyCents: number, yearlyCents: number): number {
  const twelve = monthlyCents * 12;
  return twelve > 0 ? Math.floor(((twelve - yearlyCents) * 100) / twelve) : 0;
}

/** The largest yearly saving any plan or band offers, for an "up to" badge. */
export function maxYearlySavingsPercent(): number {
  return Math.max(
    yearlySavingsPercent(INDIVIDUAL_CENTS.monthly, INDIVIDUAL_CENTS.yearly),
    ...TEAM_TIERS.map((t) => yearlySavingsPercent(t.cents.monthly, t.cents.yearly)),
  );
}

// MARK: Checking a Stripe Price against the schedule

/** The parts of a Stripe Price that decide what a team is charged. */
export interface StripePriceShape {
  id: string;
  active: boolean;
  currency: string;
  type: string;
  interval: string | null;
  intervalCount: number | null;
  usageType: string | null;
  billingScheme: string | null;
  tiersMode: string | null;
  transformQuantity: boolean;
  tiers: { upTo: number | null; unitAmount: number | null; flatAmount: number | null }[];
}

/**
 * What's wrong with a Stripe Price used for team checkout, or [] if it charges exactly the
 * schedule above: recurring, licensed, graduated, tier ends 10 / 29 / unlimited, no flat fees.
 */
export function teamPriceProblems(price: StripePriceShape, cycle: Cycle): string[] {
  const problems: string[] = [];
  if (!price.active) problems.push('price is archived');
  if (price.currency.toLowerCase() !== CURRENCY) problems.push(`currency is ${price.currency}, not ${CURRENCY}`);
  if (price.type !== 'recurring') problems.push('price is not recurring');
  const interval = cycle === 'monthly' ? 'month' : 'year';
  if (price.interval !== interval || (price.intervalCount ?? 1) !== 1) problems.push(`billing interval is not every 1 ${interval}`);
  if (price.usageType !== 'licensed') problems.push('usage type is not licensed (per seat)');
  if (price.billingScheme !== 'tiered') problems.push('price is not tiered');
  if (price.tiersMode !== 'graduated') problems.push(`tiers mode is ${price.tiersMode ?? 'none'}, not graduated`);
  if (price.transformQuantity) problems.push('price transforms the quantity');
  if (price.tiers.length !== TEAM_TIERS.length) {
    problems.push(`has ${price.tiers.length} tiers, expected ${TEAM_TIERS.length}`);
  } else {
    TEAM_TIERS.forEach((tier, i) => {
      const got = price.tiers[i];
      if (got.upTo !== tier.upTo) problems.push(`tier ${i + 1} ends at ${got.upTo ?? 'unlimited'}, expected ${tier.upTo ?? 'unlimited'}`);
      if (got.unitAmount !== tier.cents[cycle]) problems.push(`tier ${i + 1} is ${got.unitAmount} cents per seat, expected ${tier.cents[cycle]}`);
      if (got.flatAmount !== null && got.flatAmount !== 0) problems.push(`tier ${i + 1} has a flat fee`);
    });
  }
  return problems;
}
