// The shared pricing schedule: totals, monotonic bills, seat validation, and the check that a
// Stripe Price charges exactly what the website shows.
import { describe, expect, it } from 'vitest';
import {
  CYCLES, INDIVIDUAL_CENTS, TEAM_MAX_SEATS, TEAM_MIN_SEATS, TEAM_TIERS, formatCents, isValidTeamSeats,
  maxYearlySavingsPercent, teamBreakdown, teamPriceProblems, teamTotalCents, yearlySavingsPercent,
  type Cycle, type StripePriceShape,
} from '../shared/pricing.js';
import { stripePriceShape } from '../server/payments.js';
import type Stripe from 'stripe';

const graduated = (cycle: Cycle): StripePriceShape => ({
  id: `price_${cycle}`, active: true, currency: 'usd', type: 'recurring', interval: cycle === 'monthly' ? 'month' : 'year',
  intervalCount: 1, usageType: 'licensed', billingScheme: 'tiered', tiersMode: 'graduated', transformQuantity: false,
  tiers: TEAM_TIERS.map((t) => ({ upTo: t.upTo, unitAmount: t.cents[cycle], flatAmount: null })),
});

describe('the pricing schedule', () => {
  it('keeps Individual at $14.99 a month or $139.99 a year', () => {
    expect(INDIVIDUAL_CENTS).toEqual({ monthly: 1499, yearly: 13999 });
  });

  it('has graduated team bands 1–10, 11–29 and 30+ in integer cents', () => {
    expect(TEAM_TIERS.map((t) => [t.from, t.upTo, t.cents.monthly, t.cents.yearly])).toEqual([
      [1, 10, 999, 9999], [11, 29, 799, 7999], [30, null, 599, 5999],
    ]);
    for (const t of TEAM_TIERS) for (const c of CYCLES) expect(Number.isInteger(t.cents[c])).toBe(true);
  });

  it.each([
    [5, 4995, 49995], [10, 9990, 99990], [11, 10789, 107989], [29, 25171, 251971], [30, 25770, 257970],
  ])('charges %i seats exactly the expected total', (seats, monthly, yearly) => {
    expect(teamTotalCents(seats, 'monthly')).toBe(monthly);
    expect(teamTotalCents(seats, 'yearly')).toBe(yearly);
  });

  it('shows those totals as dollars', () => {
    expect([5, 10, 11, 29, 30].map((n) => [formatCents(teamTotalCents(n, 'monthly')), formatCents(teamTotalCents(n, 'yearly'))])).toEqual([
      ['$49.95', '$499.95'], ['$99.90', '$999.90'], ['$107.89', '$1,079.89'], ['$251.71', '$2,519.71'], ['$257.70', '$2,579.70'],
    ]);
  });

  it('never lowers the bill for an extra seat: the total strictly increases at every valid seat count', () => {
    for (const cycle of CYCLES) {
      for (let seats = TEAM_MIN_SEATS + 1; seats <= TEAM_MAX_SEATS; seats++) {
        const added = teamTotalCents(seats, cycle) - teamTotalCents(seats - 1, cycle);
        expect(added, `${cycle} seat ${seats}`).toBeGreaterThan(0);
        // The extra seat costs its own band's rate, not a re-priced whole team.
        const band = TEAM_TIERS.find((t) => seats >= t.from && (t.upTo === null || seats <= t.upTo))!;
        expect(added, `${cycle} seat ${seats}`).toBe(band.cents[cycle]);
      }
    }
  });

  it('splits the bill by band, and the lines add up to the total', () => {
    expect(teamBreakdown(30, 'monthly')).toEqual([
      { from: 1, to: 10, seats: 10, unitCents: 999, subtotalCents: 9990 },
      { from: 11, to: 29, seats: 19, unitCents: 799, subtotalCents: 15181 },
      { from: 30, to: 30, seats: 1, unitCents: 599, subtotalCents: 599 },
    ]);
    for (const cycle of CYCLES) {
      for (const seats of [5, 10, 11, 29, 30, 137, 500]) {
        const lines = teamBreakdown(seats, cycle);
        expect(lines.reduce((n, l) => n + l.seats, 0)).toBe(seats);
        expect(lines.reduce((n, l) => n + l.subtotalCents, 0)).toBe(teamTotalCents(seats, cycle));
      }
    }
  });

  it('refuses seat counts a team checkout would refuse', () => {
    for (const bad of [4, 0, -5, 501, 5.5, Number.NaN, Number.POSITIVE_INFINITY, '10', null, undefined, [10], {}]) {
      expect(isValidTeamSeats(bad), String(bad)).toBe(false);
      expect(() => teamTotalCents(bad as number, 'monthly'), String(bad)).toThrow(RangeError);
    }
    expect(() => teamTotalCents(10, 'weekly' as Cycle)).toThrow(RangeError);
    expect([5, 500].every(isValidTeamSeats)).toBe(true);
  });

  it('states yearly savings that are true, rounded down', () => {
    // Individual: $179.88 vs $139.99 saves 22.17%. Team bands save about 16.6%.
    expect(yearlySavingsPercent(1499, 13999)).toBe(22);
    expect(TEAM_TIERS.map((t) => yearlySavingsPercent(t.cents.monthly, t.cents.yearly))).toEqual([16, 16, 16]);
    expect(maxYearlySavingsPercent()).toBe(22);
    for (const seats of [5, 11, 30, 500]) {
      expect(yearlySavingsPercent(teamTotalCents(seats, 'monthly'), teamTotalCents(seats, 'yearly'))).toBe(16);
    }
  });
});

describe('checking a Stripe team Price against the schedule', () => {
  it('accepts a graduated Price set up as the guide says, for its own billing period only', () => {
    expect(teamPriceProblems(graduated('monthly'), 'monthly')).toEqual([]);
    expect(teamPriceProblems(graduated('yearly'), 'yearly')).toEqual([]);
    expect(teamPriceProblems(graduated('monthly'), 'yearly')).not.toEqual([]);
    expect(teamPriceProblems(graduated('yearly'), 'monthly')).not.toEqual([]);
  });

  it('refuses a volume Price, which would re-price the whole team at the lower rate', () => {
    expect(teamPriceProblems({ ...graduated('monthly'), tiersMode: 'volume' }, 'monthly').join()).toMatch(/volume, not graduated/);
  });

  it.each<[string, (p: StripePriceShape) => StripePriceShape, RegExp]>([
    ['a per-unit Price', (p) => ({ ...p, billingScheme: 'per_unit', tiersMode: null, tiers: [] }), /not tiered/],
    ['the wrong tier ends', (p) => ({ ...p, tiers: p.tiers.map((t, i) => (i === 1 ? { ...t, upTo: 30 } : t)) }), /tier 2 ends at 30/],
    ['a flat fee', (p) => ({ ...p, tiers: p.tiers.map((t, i) => (i === 0 ? { ...t, flatAmount: 500 } : t)) }), /flat fee/],
    ['a wrong rate', (p) => ({ ...p, tiers: p.tiers.map((t, i) => (i === 2 ? { ...t, unitAmount: 499 } : t)) }), /tier 3 is 499/],
    ['a missing tier', (p) => ({ ...p, tiers: p.tiers.slice(0, 2) }), /2 tiers/],
    ['another currency', (p) => ({ ...p, currency: 'eur' }), /currency/],
    ['an archived Price', (p) => ({ ...p, active: false }), /archived/],
    ['metered usage', (p) => ({ ...p, usageType: 'metered' }), /licensed/],
    ['every 3 months', (p) => ({ ...p, intervalCount: 3 }), /interval/],
    ['a quantity transform', (p) => ({ ...p, transformQuantity: true }), /transforms/],
    ['a one-time Price', (p) => ({ ...p, type: 'one_time', interval: null }), /not recurring/],
  ])('refuses %s', (_name, change, problem) => {
    expect(teamPriceProblems(change(graduated('monthly')), 'monthly').join('; ')).toMatch(problem);
  });

  it('reads Stripe tiers, including amounts Stripe only sends as decimals', () => {
    const fromStripe = {
      id: 'price_x', active: true, currency: 'usd', type: 'recurring', billing_scheme: 'tiered', tiers_mode: 'graduated',
      transform_quantity: null, recurring: { interval: 'year', interval_count: 1, usage_type: 'licensed' },
      tiers: [
        { up_to: 10, unit_amount: 9999, unit_amount_decimal: '9999', flat_amount: null, flat_amount_decimal: null },
        { up_to: 29, unit_amount: null, unit_amount_decimal: '7999', flat_amount: 0, flat_amount_decimal: '0' },
        { up_to: null, unit_amount: 5999, unit_amount_decimal: '5999', flat_amount: null, flat_amount_decimal: null },
      ],
    } as unknown as Stripe.Price;
    const shape = stripePriceShape(fromStripe);
    expect(shape.tiers).toEqual([
      { upTo: 10, unitAmount: 9999, flatAmount: null }, { upTo: 29, unitAmount: 7999, flatAmount: 0 }, { upTo: null, unitAmount: 5999, flatAmount: null },
    ]);
    expect(teamPriceProblems(shape, 'yearly')).toEqual([]);
  });
});
