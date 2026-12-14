// Local development only (loaded by vite.config.ts's dev server, never by api/router.ts):
// demo accounts with keys, so the signed-in pages and the apps can be tried without Stripe.
import { randomUUID } from 'node:crypto';
import { hashPassword } from './accounts.js';
import type { Context } from './handlers.js';

export const DEMO_PASSWORD = 'demo password 123';

export async function seedDemo(ctx: Context): Promise<void> {
  if (await ctx.store.accountByEmail('demo@auvren.test')) return;
  const now = ctx.now();
  const hash = await hashPassword(DEMO_PASSWORD);
  const owner = { id: randomUUID(), publicID: 'E-DEMO01', name: 'Demo Owner', email: 'demo@auvren.test', passwordHash: hash, verified: true, createdAt: now };
  const worker = { id: randomUUID(), publicID: 'E-WREN02', name: 'Wren Worker', email: 'wren@auvren.test', passwordHash: hash, verified: true, createdAt: now };
  await ctx.store.createAccount(owner);
  await ctx.store.createAccount(worker);
  // As if Stripe had reported these checkouts paid; the plan follows each price.
  const prices = { monthly: 'price_demo_month', yearly: 'price_demo_year' } as const;
  (ctx.licensing as unknown as { prices: Record<string, string> }).prices = { price_demo_month: 'monthly', price_demo_year: 'yearly' };
  const checkouts = [
    { plan: 'yearly' as const, days: 365, assign: null },
    { plan: 'monthly' as const, days: 30, assign: worker.email },
  ];
  for (const [i, c] of checkouts.entries()) {
    const result = await ctx.licensing.fulfil({
      sessionId: `cs_test_demo${i}${'0'.repeat(20)}`, complete: true, paid: true, customerId: `cus_demo${i}`,
      subscriptionId: `sub_demo${i}`, priceId: prices[c.plan], subscriptionStatus: 'active', periodEnd: now + c.days * 86400,
      email: owner.email, created: now, accountId: owner.id, quantity: 1,
    });
    if (result.ok && c.assign) await ctx.store.assign(result.value.license.id, owner.id, c.assign);
  }
  // A team plan for 8 people with two employees' keys.
  const teamCheckout = {
    sessionId: `cs_test_demoteam${'0'.repeat(20)}`, complete: true, paid: true, customerId: 'cus_demoteam',
    subscriptionId: 'sub_demoteam', priceId: 'price_demo_team_month', subscriptionStatus: 'active', periodEnd: now + 30 * 86400,
    email: owner.email, created: now, accountId: owner.id, quantity: 8,
  };
  (ctx.licensing as unknown as { teamPrices: Record<string, string> }).teamPrices = { price_demo_team_month: 'monthly' };
  const team = await ctx.licensing.fulfil(teamCheckout);
  if (team.ok) {
    for (const email of [worker.email, 'sam@auvren.test']) await ctx.licensing.createTeamKey(owner, team.value.license.id, email);
  }
  console.log(`\n[dev] Demo accounts ready: demo@auvren.test (owner) and wren@auvren.test (employee), password "${DEMO_PASSWORD}"\n`);
}
