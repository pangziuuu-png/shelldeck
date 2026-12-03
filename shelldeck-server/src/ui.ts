import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

/**
 * Admin web UI: static files from <dist>/admin (copied from /admin at build time), served at /admin/.
 * Plain HTML + one script and one stylesheet, no framework, no CDN.
 * CSP allows only same-origin scripts/styles/fetch, so injected markup can't run code or phone home.
 */
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'admin');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function registerAdminUi(app: FastifyInstance) {
  const files = new Map<string, { type: string; body: Buffer }>();
  if (fs.existsSync(DIR)) for (const f of fs.readdirSync(DIR)) {
    const t = TYPES[path.extname(f)];
    if (t) files.set(f, { type: t, body: fs.readFileSync(path.join(DIR, f)) });
  }
  const send = (name: string) => async (_req: unknown, reply: any) => {
    const f = files.get(name);
    if (!f) return reply.code(404).send({ error: { code: 'not_found', message: '管理页面没有打包进来' } });
    return reply.type(f.type)
      .header('Content-Security-Policy', CSP)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Cache-Control', name === 'index.html' ? 'no-store' : 'no-cache')
      .send(f.body);
  };
  app.get('/', async (_req, reply) => reply.redirect('/admin/'));
  app.get('/admin', async (_req, reply) => reply.redirect('/admin/'));
  app.get('/admin/', send('index.html'));
  app.get<{ Params: { file: string } }>('/admin/:file', async (req, reply) => {
    const name = req.params.file;
    if (!files.has(name)) return send('index.html')(req, reply); // client-side routes
    return send(name)(req, reply);
  });
}
