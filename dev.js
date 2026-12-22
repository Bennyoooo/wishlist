// Local preview: serves docs/ and the API on one port, storing the list in .data/wishlist.json.
//   OWNER_KEY=dev node dev.js   then open http://localhost:4173/benny#owner=dev

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { createHandler } from './lib/handler.js';

const port = Number(process.env.PORT || 4173);
const ownerKey = process.env.OWNER_KEY || 'dev';
const handle = createHandler({ ownerKey });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/api/wishlist') {
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const response = await handle(
      new Request(url, { method: req.method, headers: req.headers, body: hasBody ? Readable.toWeb(req) : undefined, duplex: 'half' }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    return res.end(Buffer.from(await response.arrayBuffer()));
  }
  // Same addresses as vercel.json: the list is at /benny and the bare domain goes there.
  if (url.pathname === '/') return res.writeHead(307, { location: '/benny' + url.search }).end();
  const path = normalize(url.pathname === '/benny' ? '/index.html' : url.pathname);
  try {
    const file = await readFile(join(import.meta.dirname, 'docs', path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(file);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, () => console.log(`Wishlist at http://localhost:${port}/benny  (owner: http://localhost:${port}/benny#owner=${ownerKey})`));
