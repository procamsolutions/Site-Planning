// The public API's paths, mapped to handlers. Used by the Vercel function (api/router.ts) and the
// local dev server, so both serve exactly the same routes.
import { handlers, methodNotAllowed, type Context, type HandlerName } from './handlers.js';

export const ROUTES: Record<string, HandlerName> = {
  'auth/signup': 'signup',
  'auth/signin': 'signin',
  'auth/signout': 'signout',
  'auth/me': 'me',
  'auth/verify': 'verifyEmail',
  'auth/resend': 'resendCode',
  'auth/reset-request': 'requestReset',
  'auth/reset': 'resetPassword',
  'auth/rename': 'rename',
  'account/licenses': 'licenses',
  'account/reveal': 'revealKey',
  'account/assign': 'assign',
  'account/remove-device': 'removeDevice',
  'account/portal': 'portal',
  'account/create-key': 'createTeamKey',
  'account/remove-key': 'removeTeamKey',
  'app/trial': 'trial',
  'app/activate': 'activate',
  'app/validate': 'validate',
  'app/deactivate': 'deactivate',
  checkout: 'checkout',
  'checkout-session': 'checkoutSession',
  'stripe-webhook': 'stripeWebhook',
};

/** The route of a request: from the rewrite's ?route= or, failing that, the path after /api/. */
export function routeOf(request: Request): string {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get('route');
  const path = fromQuery ?? url.pathname.replace(/^\/api\//, '');
  return path.replace(/^\/+|\/+$/g, '');
}

const notFound = () =>
  new Response(JSON.stringify({ error: 'not_found', message: 'Not found.' }), {
    status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

/** Runs the request's handler. Non-POST requests are refused before anything is loaded. */
export async function dispatch(request: Request, context: () => Promise<Context | null>): Promise<Response> {
  const name = Object.hasOwn(ROUTES, routeOf(request)) ? ROUTES[routeOf(request)] : undefined;
  if (!name) return notFound();
  if (request.method !== 'POST') return methodNotAllowed();
  return handlers[name](await context(), request);
}
