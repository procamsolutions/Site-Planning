import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

/**
 * Local development only: serves /api/* from server/handlers.ts the way the Vercel functions in
 * /api do, with an in-memory database and email codes printed to the terminal.
 */
function devApi(): Plugin {
  return {
    name: 'auvren-dev-api',
    apply: 'serve',
    configureServer(server) {
      // AUVREN_DEV_SEED=1 adds demo accounts with keys (see server/devSeed.ts).
      if (process.env.AUVREN_DEV_SEED === '1') {
        server.httpServer?.once('listening', async () => {
          const { context } = (await server.ssrLoadModule(resolve(import.meta.dirname, 'server/context.ts'))) as typeof import('./server/context');
          const { seedDemo } = (await server.ssrLoadModule(resolve(import.meta.dirname, 'server/devSeed.ts'))) as typeof import('./server/devSeed');
          const ctx = await context();
          if (ctx) await seedDemo(ctx);
        });
      }
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        try {
          const { dispatch } = (await server.ssrLoadModule(resolve(import.meta.dirname, 'server/routes.ts'))) as typeof import('./server/routes');
          const { context } = (await server.ssrLoadModule(resolve(import.meta.dirname, 'server/context.ts'))) as typeof import('./server/context');
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
          headers.set('x-real-ip', req.socket.remoteAddress ?? 'local');
          const method = req.method ?? 'GET';
          const request = new Request(`http://${req.headers.host}${req.url}`, {
            method, headers, ...(method === 'GET' || method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }),
          });
          const response = await dispatch(request, context);
          res.statusCode = response.status;
          response.headers.forEach((v, k) => res.setHeader(k, v));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (e) {
          res.statusCode = 500;
          res.end();
        }
      });
    },
  };
}

export default defineConfig(({ mode, command }) => {
  // The dev API reads its secrets from .env.local like the host's environment in production.
  if (command === 'serve') Object.assign(process.env, loadEnv(mode, import.meta.dirname, ''), process.env);
  return config;
});

const config = {
  plugins: [react(), devApi()],
  build: {
    chunkSizeWarningLimit: 700,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        report: resolve(import.meta.dirname, 'sample-report.html'),
        account: resolve(import.meta.dirname, 'account.html'),
        purchase: resolve(import.meta.dirname, 'purchase.html'),
        success: resolve(import.meta.dirname, 'purchase-success.html'),
        download: resolve(import.meta.dirname, 'download.html'),
        pricing: resolve(import.meta.dirname, 'pricing.html'),
      },
    },
  },
};
