// Every /api/* request on Vercel, in one function (the Hobby plan allows 12 per deployment).
// vercel.json rewrites /api/<route> here with ?route=<route>; the route picks the handler from
// server/handlers.ts, and anything not listed is a 404. See server/routes.ts.
import { context } from '../server/context.js';
import { dispatch } from '../server/routes.js';

const handle = async (request: Request): Promise<Response> => dispatch(request, context);

export const GET = handle, POST = handle, PUT = handle, PATCH = handle, DELETE = handle;
