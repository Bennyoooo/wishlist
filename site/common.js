// Shared by the front page and the list pages.

/** localStorage that never throws: in a private window the page still works, it just forgets on reload. */
export const saved = {
  get(name) {
    try {
      return JSON.parse(localStorage.getItem(`wishlist:${name}`));
    } catch {
      return null;
    }
  },
  set(name, value) {
    try {
      if (value == null) localStorage.removeItem(`wishlist:${name}`);
      else localStorage.setItem(`wishlist:${name}`, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
};

/** False when this browser blocks storage. */
export const canStore = saved.set('test', 1);
saved.set('test', null);

/** Names of the lists this browser holds owner keys for. */
export function ownLists() {
  try {
    return Object.keys(localStorage)
      .map((name) => name.match(/^wishlist:([a-z0-9-]+):keys$/)?.[1])
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

// When there was only one list, its key and notes were stored without a list name.
const oldKey = saved.get('key');
if (oldKey) {
  const keys = saved.get('benny:keys') ?? [];
  if (keys.some((entry) => entry.key === oldKey) || saved.set('benny:keys', [...keys, { key: oldKey, at: 0, ok: true, kept: true }])) saved.set('key', null);
}
const oldNotes = saved.get('notes');
if (oldNotes && saved.set('benny:notes', [...(saved.get('benny:notes') ?? []), ...oldNotes])) saved.set('notes', null);

/** A new owner key: 24 random bytes, base64url. */
export const newKey = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');

/** The key in a pasted private link or address, without anything that got stuck to its end. */
export const keyIn = (text) => String(text ?? '').trim().replace(/^.*#(?:owner|new)=/, '').match(/^[A-Za-z0-9_-]+/)?.[0] ?? null;

export const $ = (id) => document.getElementById(id);

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value);
    else if (name in el) el[name] = value;
    else el.setAttribute(name, value);
  }
  el.append(...kids.flat(Infinity).filter((kid) => kid != null && kid !== false && kid !== ''));
  return el;
}

/** Sends JSON and returns the answer; failures become errors that can be shown as they are. */
export async function request(url, { body, headers = {}, busy, signal } = {}) {
  let res;
  let out;
  try {
    res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.any && signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : (signal ?? AbortSignal.timeout?.(20_000)),
    });
    out = await res.json().catch((err) => {
      if (res.ok) throw err; // cut off halfway
      return {};
    });
  } catch {
    throw Object.assign(new Error("Couldn't reach the wishlist. Check your connection and try again."), { status: 0 });
  }
  if (res.ok) return out;
  const message = out.error || (res.status === 429 && (busy || 'That was a lot at once. Wait a minute and try again.'));
  throw Object.assign(new Error(message || 'Something went wrong. Try again in a moment.'), { status: res.status, noList: out.noList });
}
