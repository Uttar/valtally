// Development-only loopback service. Uses the real PWA and synthetic HTTP responses.
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { createBankMock, scenarios } from './bank-mock-api.ts';
const root = fileURLToPath(new URL('..', import.meta.url));
process.chdir(root);
const port = 4318;
let mock = createBankMock();
let activeScenario = 'normal';
const banner =
  () => `<aside style="padding:10px 20px;background:#fff0cd;color:#322300;font:14px system-ui;position:relative;z-index:10">
<strong>SYNTHETIC BANK MOCK · no real bank or Ledger</strong> · Password: demo ·
<label>Scenario <select id="mock-scenario">${scenarios.map((s) => `<option${s === activeScenario ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
<button id="mock-reset">Reset synthetic data</button> · <a href="/settings/bank-connections?locale=ru">RU</a> / <a href="/settings/bank-connections?locale=en">EN</a>
<script type="module">document.querySelector('#mock-reset').onclick=async()=>{await fetch('/__mock/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({scenario:document.querySelector('#mock-scenario').value})});location.href='/settings/bank-connections'+location.search}</script></aside>`;
const server = await createServer({
  root,
  configFile: root + '/vite.config.ts',
  server: { host: '127.0.0.1', port, strictPort: true },
  plugins: [
    {
      name: 'synthetic-bank-api',
      transformIndexHtml: {
        order: 'post',
        handler: (html) => html.replace('<body>', '<body>' + banner()),
      },
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (req.headers.host !== `127.0.0.1:${port}`) {
            res.writeHead(403).end();
            return;
          }
          const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
          if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/__mock/'))
            return next();
          if (req.headers.origin && req.headers.origin !== url.origin) {
            res.writeHead(403).end();
            return;
          }
          try {
            let text = '';
            for await (const chunk of req) {
              text += chunk;
              if (text.length > 65536) {
                res.writeHead(413).end();
                return;
              }
            }
            const body = text ? JSON.parse(text) : {};
            let reply;
            if (
              url.pathname === '/__mock/reset' &&
              req.method === 'POST' &&
              scenarios.includes(body.scenario)
            ) {
              activeScenario = body.scenario;
              mock = createBankMock(body.scenario);
              reply = { status: 200, body: { reset: true } };
            } else if (url.pathname === '/__mock/status')
              reply = { status: 200, body: mock.inspect() };
            else
              reply = mock.request(
                req.method ?? 'GET',
                url,
                body,
                String(req.headers['idempotency-key'] ?? ''),
              );
            res
              .writeHead(reply.status, {
                'content-type': 'application/json',
                'cache-control': 'no-store',
                etag: '"synthetic-v1"',
              })
              .end(reply.status === 204 ? '' : JSON.stringify(reply.body));
          } catch {
            res
              .writeHead(400, { 'content-type': 'application/json' })
              .end(JSON.stringify({ code: 'validation_failed' }));
          }
        });
      },
    },
  ],
});
await server.listen();
console.log(`Synthetic banking UI: http://127.0.0.1:${port}/settings/bank-connections`);
console.log(
  'No real accounts, keys, provider calls or database. State lasts until reset or process restart.',
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, async () => {
    await server.close();
    process.exit(0);
  });
