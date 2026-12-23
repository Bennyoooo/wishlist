// Best-effort "what is this product?" for the owner's add form: name, picture and price.
//
// Anybody can make a list, so anybody can make this server fetch a page. It only talks to public addresses
// on the normal web ports. The check runs on the address each connection actually uses, so a name that
// resolves to something public first and something private a moment later doesn't get through.

import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch } from 'undici';

const MAX_BYTES = 1_500_000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const privateV4 = new BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
]) {
  const [net, bits] = range.split('/');
  privateV4.addSubnet(net, Number(bits));
}
// For IPv6 only the public range is allowed, minus the parts that wrap an IPv4 address or aren't real hosts.
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const oddV6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) oddV6.addSubnet(net, bits, 'ipv6');

export function isPublic(address) {
  const family = isIP(address);
  if (family === 4) return !privateV4.check(address);
  return family === 6 && publicV6.check(address, 'ipv6') && !oddV6.check(address, 'ipv6');
}

// Not dns.lookup: that one can't be cut short, and a few names that never answer would hold up every other
// connection this server makes.
const resolver = new dns.Resolver({ timeout: 2000, tries: 2 });

/** Finds a host's addresses and fails when any of them is private; every connection goes through it. */
export function publicLookup(host, options, done, { resolve4, resolve6 } = resolver) {
  Promise.allSettled([resolve4.call(resolver, host), resolve6.call(resolver, host)]).then(([v4, v6]) => {
    const answers = [...(v4.value ?? []).map((address) => ({ address, family: 4 })), ...(v6.value ?? []).map((address) => ({ address, family: 6 }))];
    if (!answers.length) return done(v4.reason ?? new Error(`${host} has no address`));
    if (!answers.every((a) => isPublic(a.address))) return done(new Error(`${host} is not a public address`));
    if (options.all) return done(null, answers);
    done(null, answers[0].address, answers[0].family);
  });
}

const agent = new Agent({ connect: { lookup: publicLookup }, maxHeaderSize: 32_768 });

/** Addresses written as numbers are never looked up, so they are checked here. */
export function checkUrl(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not a web page');
  if (url.port) throw new Error('unusual port');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublic(host)) throw new Error('not a public address');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', bull: '•', euro: '€', trade: '™' };
// Characters 160 to 255, in order.
`nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro
 para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil
 Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave
 Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml
 igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute
 thorn yuml`
  .split(/\s+/)
  .forEach((name, i) => (ENTITIES[name] = String.fromCharCode(160 + i)));
const decode = (s) =>
  s.replace(/&(#x?[0-9a-f]{1,8}|[a-z][a-z0-9]{1,9});/gi, (whole, code) => {
    if (code[0] !== '#') return ENTITIES[code] ?? ENTITIES[code.toLowerCase()] ?? whole;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });

// The page is a stranger's, so every pattern below has a length limit: without one, a page full of
// unclosed tags takes minutes to search.

/** Every <meta property|name=... content=...> on the page, first value wins. */
function metaTags(html) {
  const found = new Map();
  for (const meta of html.match(/<meta\b[^<>]{0,3000}>/gi) ?? []) {
    const key = meta.match(/\b(?:property|name|itemprop)\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase();
    const content = meta.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const value = decode(content?.[1] ?? content?.[2] ?? '').replace(/\s+/g, ' ').trim();
    if (key && value && !found.has(key)) found.set(key, value);
  }
  return found;
}

/** "1,249.50", "1.249,50", "1 249,50" and "1249.5" are all the same amount. NaN when it could be two things. */
function readAmount(text) {
  const plain = text.trim().replace(/^\$?\.(?=\d\d$)/, '0.').replace(/^[^\d]+|[^\d]+$/g, '').replace(/[\s'’]/g, '');
  if (!/^\d[\d.,]*$/.test(plain)) return NaN;
  const [, whole, mark, rest] = plain.match(/^(.*)([.,])(\d+)$/) ?? [null, plain, '', ''];
  const marks = plain.replace(/\d/g, '');
  if (!mark) return Number(whole);
  const isDecimal = marks.length === 1 ? rest.length !== 3 : new Set(marks).size > 1;
  if (isDecimal) return Number(`${whole.replace(/[.,]/g, '')}.${rest}`);
  if (marks === '.') return NaN; // 1.299 is thirteen hundred to some shops and one point three to others
  return Number(plain.replace(/[.,]/g, ''));
}

function formatPrice(amount, currency) {
  const number = readAmount(String(amount));
  if (!Number.isFinite(number) || number <= 0) return '';
  const shown = Number.isInteger(number) ? String(number) : number.toFixed(2);
  const code = String(currency || '').toUpperCase();
  return !code || code === 'USD' ? `$${shown}` : `${shown} ${code}`;
}

/** The schema.org JSON on the page. Prices in a shop's other scripts are often in cents, so those don't count. */
function productData(html) {
  const open = /<script\b[^<>]{0,300}application\/ld\+json[^<>]{0,300}>/gi;
  let data = '';
  while (open.exec(html)) {
    const end = html.indexOf('</script', open.lastIndex);
    if (end < 0) break;
    data += html.slice(open.lastIndex, end) + '\n';
    open.lastIndex = end;
  }
  return data;
}

/** Pulls what a product page says about itself: { title, image, price }, each '' when missing. */
export function readPage(html, baseUrl) {
  const meta = metaTags(html);
  const pick = (...keys) => keys.map((key) => meta.get(key)).find(Boolean) ?? '';

  const plain = html.match(/<title\b[^<>]{0,300}>([^<]{0,1000})<\/title>/i)?.[1];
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
    const data = productData(html);
    const [, quoted, number] = data.match(/"(?:price|lowPrice)"\s{0,9}:\s{0,9}(?:"([^"]{1,30})"|(\d{1,15}(?:\.\d{1,20})?))/) ?? [];
    const amount = quoted ?? (number && String(Number(Number(number).toFixed(2))));
    if (amount) price = formatPrice(amount, data.match(/"priceCurrency"\s{0,9}:\s{0,9}"([A-Za-z]{3})"/)?.[1]);
  }
  return { title, image, price };
}

/** Reads a product page, or returns blanks when it can't (many shops block bots; the owner types instead). */
export async function lookUp(href) {
  try {
    let url = new URL(href);
    const signal = AbortSignal.timeout(9000);
    for (let hop = 0; hop < 4; hop++) {
      checkUrl(url);
      const res = await fetch(url, {
        dispatcher: agent,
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
      if (!/html|xml|^$/i.test(res.headers.get('content-type') ?? '')) {
        await res.body.cancel();
        break;
      }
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
