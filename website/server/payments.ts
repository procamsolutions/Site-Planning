// The payment provider, behind a small interface so the licensing code never depends on
// request data for anything about money. Stripe is the provider; tests use a fake.
import Stripe from 'stripe';

export interface CheckoutInfo {
  sessionId: string;
  /** Stripe says the checkout finished and the first payment went through. */
  complete: boolean;
  paid: boolean;
  customerId: string | null;
  subscriptionId: string | null;
  /** The price the customer is subscribed to (decides the plan, never the browser). */
  priceId: string | null;
  subscriptionStatus: string | null;
  periodEnd: number | null;
  email: string | null;
  /** When the checkout session was created, Unix seconds. */
  created: number;
  /** The buyer's account, as the server attached it when it created the checkout. */
  accountId: string | null;
  /** How many people the subscription is for (1 for individual plans). */
  quantity: number;
}

export interface SubscriptionInfo {
  subscriptionId: string;
  status: string;
  priceId: string | null;
  periodEnd: number;
  quantity: number;
}

export type PaymentEvent =
  | { id: string; type: 'checkout.completed'; checkout: CheckoutInfo }
  | { id: string; type: 'subscription.changed'; subscription: SubscriptionInfo }
  | { id: string; type: 'ignored' };

export interface Payments {
  /** `accountId` goes on the checkout as Stripe's client_reference_id, set by the server only. */
  createCheckout(priceId: string, successUrl: string, cancelUrl: string, accountId: string, email: string, quantity?: number): Promise<{ url: string }>;
  /** Straight from the provider's API, or null if there is no such session. */
  checkout(sessionId: string): Promise<CheckoutInfo | null>;
  /** Throws unless the body carries a valid signature from the provider. */
  parseWebhook(rawBody: string, signature: string | null): Promise<PaymentEvent>;
  portalUrl(customerId: string, returnUrl: string): Promise<string>;
}

type Sub = { id: string; status: string; items: { data: { price: { id: string }; quantity?: number; current_period_end?: number }[] }; current_period_end?: number };

/** Price and period end, from the item (current API) or the subscription (older API versions). */
function subscriptionInfo(subscription: Sub): SubscriptionInfo {
  const item = subscription.items.data[0];
  return {
    subscriptionId: subscription.id,
    status: subscription.status,
    priceId: item?.price.id ?? null,
    periodEnd: item?.current_period_end ?? subscription.current_period_end ?? 0,
    quantity: item?.quantity ?? 1,
  };
}

export class StripePayments implements Payments {
  private stripe: Stripe;

  constructor(secretKey: string, private webhookSecret: string) {
    this.stripe = new Stripe(secretKey);
  }

  async createCheckout(priceId: string, successUrl: string, cancelUrl: string, accountId: string, email: string, quantity = 1) {
    const session = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      client_reference_id: accountId,
      customer_email: email,
      line_items: [{ price: priceId, quantity }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      allow_promotion_codes: true,
      billing_address_collection: 'auto',
    });
    if (!session.url) throw new Error('Stripe returned no checkout URL');
    return { url: session.url };
  }

  async checkout(sessionId: string): Promise<CheckoutInfo | null> {
    let session: Stripe.Checkout.Session;
    try {
      session = await this.stripe.checkout.sessions.retrieve(sessionId, { expand: ['subscription'] });
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return null;
      throw error;
    }
    const subscription = typeof session.subscription === 'object' && session.subscription
      ? subscriptionInfo(session.subscription as unknown as Sub) : null;
    return {
      sessionId: session.id,
      complete: session.status === 'complete',
      paid: session.payment_status === 'paid',
      customerId: typeof session.customer === 'string' ? session.customer : session.customer?.id ?? null,
      subscriptionId: subscription?.subscriptionId ?? null,
      priceId: subscription?.priceId ?? null,
      subscriptionStatus: subscription?.status ?? null,
      periodEnd: subscription?.periodEnd ?? null,
      email: session.customer_details?.email ?? null,
      created: session.created,
      accountId: session.client_reference_id ?? null,
      quantity: subscription?.quantity ?? 1,
    };
  }

  async parseWebhook(rawBody: string, signature: string | null): Promise<PaymentEvent> {
    if (!signature) throw new Error('Missing Stripe-Signature');
    const event = await this.stripe.webhooks.constructEventAsync(rawBody, signature, this.webhookSecret);
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        // Re-read the session from Stripe instead of trusting the event's copy.
        const checkout = await this.checkout((event.data.object as { id: string }).id);
        return checkout ? { id: event.id, type: 'checkout.completed', checkout } : { id: event.id, type: 'ignored' };
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed': {
        const fresh = await this.stripe.subscriptions.retrieve((event.data.object as { id: string }).id);
        return { id: event.id, type: 'subscription.changed', subscription: subscriptionInfo(fresh as unknown as Sub) };
      }
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const invoice = event.data.object as { parent?: { subscription_details?: { subscription?: string | { id: string } } } };
        const ref = invoice.parent?.subscription_details?.subscription;
        const id = typeof ref === 'string' ? ref : ref?.id;
        if (!id) return { id: event.id, type: 'ignored' };
        const fresh = await this.stripe.subscriptions.retrieve(id);
        return { id: event.id, type: 'subscription.changed', subscription: subscriptionInfo(fresh as unknown as Sub) };
      }
      default:
        return { id: event.id, type: 'ignored' };
    }
  }

  async portalUrl(customerId: string, returnUrl: string): Promise<string> {
    const session = await this.stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl });
    return session.url;
  }
}
