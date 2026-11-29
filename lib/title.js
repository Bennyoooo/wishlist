// Best-effort "what is this page called?" for the owner's add form.
// Owner-only, but it still refuses to fetch private addresses.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_BYTES = 400_000;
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

export function titleFromHtml(html) {
  const metas = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const wanted of ['og:title', 'twitter:title']) {
    for (const meta of metas) {
      const key = meta.match(/\b(?:property|name)\s*=\s*["']?([^"'\s>]+)/i)?.[1];
      if (key?.toLowerCase() !== wanted) continue;
      const content = meta.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const value = decode(content?.[1] ?? content?.[2] ?? '').replace(/\s+/g, ' ').trim();
      if (value) return value.slice(0, 200);
    }
  }
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return title ? decode(title).replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}

/** Returns the page title, or '' when the page can't be read (many shops block bots). */
export async function fetchTitle(href) {
  try {
    let url = new URL(href);
    const signal = AbortSignal.timeout(6000);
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
      if (!res.ok || !res.body) return '';
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= MAX_BYTES) break;
      }
      return titleFromHtml(Buffer.concat(chunks).toString('utf8'));
    }
  } catch {
    // fall through: the owner just types the name instead
  }
  return '';
}
