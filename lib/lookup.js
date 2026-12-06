// Best-effort "what is this product?" for the owner's add form: name, picture and price.
// Owner-only, but it still refuses to fetch private addresses.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_BYTES = 1_500_000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function isPrivate(address) {
  if (address.includes(':')) {
    const a = address.toLowerCase();
    if (a.startsWith('::ffff:')) return isPrivate(a.slice(7));
    return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
  }
  const [a, b] = address.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

async function assertPublic(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not http');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivate(a.address))) throw new Error('private address');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });

/** Every <meta property|name=... content=...> on the page, first value wins. */
function metaTags(html) {
  const found = new Map();
  for (const meta of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = meta.match(/\b(?:property|name|itemprop)\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase();
    const content = meta.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const value = decode(content?.[1] ?? content?.[2] ?? '').replace(/\s+/g, ' ').trim();
    if (key && value && !found.has(key)) found.set(key, value);
  }
  return found;
}

function formatPrice(amount, currency) {
  const number = Number(String(amount).replace(/,/g, ''));
  if (!Number.isFinite(number) || number <= 0) return '';
  const shown = Number.isInteger(number) ? String(number) : number.toFixed(2);
  const code = String(currency || '').toUpperCase();
  return !code || code === 'USD' ? `$${shown}` : `${shown} ${code}`;
}

/** Pulls what a product page says about itself: { title, image, price }, each '' when missing. */
export function readPage(html, baseUrl) {
  const meta = metaTags(html);
  const pick = (...keys) => keys.map((key) => meta.get(key)).find(Boolean) ?? '';

  const plain = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = (pick('og:title', 'twitter:title') || (plain ? decode(plain).replace(/\s+/g, ' ').trim() : '')).slice(0, 200);

  let image = pick('og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src');
  try {
    image = image ? new URL(image, baseUrl).href : '';
    if (!/^https?:/.test(image)) image = '';
  } catch {
    image = '';
  }

  // Shops state the price in meta tags or in their schema.org JSON; take the first that parses.
  let price = formatPrice(
    pick('product:price:amount', 'og:price:amount', 'price'),
    pick('product:price:currency', 'og:price:currency', 'pricecurrency'),
  );
  if (!price) {
    const amount = html.match(/"price"\s*:\s*"?(\d[\d,]*(?:\.\d+)?)"?/)?.[1];
    if (amount) price = formatPrice(amount, html.match(/"priceCurrency"\s*:\s*"([A-Za-z]{3})"/)?.[1]);
  }
  return { title, image, price };
}

/** Reads a product page, or returns blanks when it can't (many shops block bots; the owner types instead). */
export async function lookUp(href) {
  try {
    let url = new URL(href);
    const signal = AbortSignal.timeout(7000);
    for (let hop = 0; hop < 4; hop++) {
      await assertPublic(url);
      const res = await fetch(url, {
        redirect: 'manual',
        signal,
        headers: { 'user-agent': UA, accept: 'text/html,*/*;q=0.5', 'accept-language': 'en-US,en;q=0.8' },
      });
      const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
      if (next) {
        await res.body?.cancel();
        url = new URL(next, url);
        continue;
      }
      if (!res.ok || !res.body) break;
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= MAX_BYTES) break;
      }
      return readPage(Buffer.concat(chunks).toString('utf8'), url);
    }
  } catch {
    // fall through
  }
  return { title: '', image: '', price: '' };
}
