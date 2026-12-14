// /api/account/remove-device on Vercel. See server/handlers.ts.
import { context } from '../../server/context.js';
import { handlers, methodNotAllowed } from '../../server/handlers.js';

export async function POST(request: Request): Promise<Response> {
  return handlers.removeDevice(await context(), request);
}

/** Every other method is refused (405) without touching any data. */
export const GET = methodNotAllowed, PUT = methodNotAllowed, PATCH = methodNotAllowed, DELETE = methodNotAllowed;
