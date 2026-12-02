// Локальный сервер для проверки приложения в браузере без Telegram:
// раздаёт app/ и выполняет функции tgcloud/endpoints/* на локальной копии платформы.
// Запуск: npm run dev → http://localhost:8787/index.html
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { setupDb, call } from './harness.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.csv': 'text/csv', '.json': 'application/json' };

export async function startServer(port = 8787) {
  await setupDb();
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && url.pathname.startsWith('/__call/')) {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const { input, initData } = JSON.parse(raw || '{}');
        const r = await call(url.pathname.slice('/__call/'.length), input, initData);
        if (r.internal) console.error(r.internal);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: r.ok, result: r.result, error: r.error, type: r.type, parameters: r.parameters }));
        return;
      }
      if (url.pathname === '/__telegram.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        res.end(fs.readFileSync(path.join(root, 'dev', 'telegram-stub.js')));
        return;
      }
      const file = path.join(root, 'app', path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
      if (!file.startsWith(path.join(root, 'app')) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file));
    } catch (e) {
      console.error(e);
      res.writeHead(500); res.end(String(e));
    }
  });
  await new Promise((r) => server.listen(port, r));
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startServer();
  console.log('Открыто: http://localhost:8787/index.html (Telegram заменён заглушкой)');
}
