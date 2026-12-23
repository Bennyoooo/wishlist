// Local preview: the same addresses and headers as on Vercel, with lists stored in .data/.
//   npm run dev   then open http://localhost:4173

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { createHandler, createListsHandler } from './lib/handler.js';
import { createPageHandler } from './lib/page.js';

const port = Number(process.env.PORT || 4173);
const ownerKey = process.env.OWNER_KEY || 'dev';
const wishlist = createHandler({ ownerKey });
const lists = createListsHandler();
const page = createPageHandler();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const config = JSON.parse(await readFile(join(import.meta.dirname, 'vercel.json'), 'utf8'));
const HEADERS = Object.fromEntries(config.headers[0].headers.map(({ key, value }) => [key.toLowerCase(), value]));

function handlerFor(path) {
  if (path === '/api/wishlist') return wishlist;
  if (path === '/api/lists') return lists;
  return /^\/[^/.]+$/.test(path) ? page : null;
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const handle = handlerFor(url.pathname);
  if (handle) {
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const response = await handle(
      new Request(url, { method: req.method, headers: req.headers, body: hasBody ? Readable.toWeb(req) : undefined, duplex: 'half' }),
    );
    res.writeHead(response.status, { ...HEADERS, ...Object.fromEntries(response.headers) });
    return res.end(Buffer.from(await response.arrayBuffer()));
  }
  const path = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
  try {
    const file = await readFile(join(import.meta.dirname, 'site', path));
    res.writeHead(200, { ...HEADERS, 'content-type': TYPES[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(file);
  } catch {
    res.writeHead(404, HEADERS).end('Not found');
  }
}).listen(port, () => console.log(`Wishlists at http://localhost:${port}  (first list: http://localhost:${port}/benny#owner=${ownerKey})`));
