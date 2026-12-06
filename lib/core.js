// Pure wishlist logic: no I/O, so it can be tested without a server.
//
// State shape: { items: [item] }
//   item     = { id, name, url, image, variant, note, price, addedAt, requests, bought }
//   requests = notes from visitors who say they bought it: [{ id, at, by, note, token }]
//   bought   = null, or { at, by, note } once the owner has confirmed it
//
// A visitor can only ever add or withdraw their own note. Taking an item off the list is the owner's call.

import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

export class Fail extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MAX_ITEMS = 500;
const MAX_REQUESTS_PER_ITEM = 5;
const MAX_REQUESTS = 100;
const LIMITS = { name: 200, url: 2000, variant: 200, note: 500, price: 40, by: 80 };
const OWNER_ACTIONS = new Set(['add', 'update', 'remove', 'move', 'approve', 'dismiss', 'restore']);

export const emptyState = () => ({ items: [] });

/** Brings state written by an older version up to the current shape. */
export function normalize(state) {
  for (const item of state.items) {
    if ('claim' in item) {
      // v1 took items off the list as soon as a visitor claimed them.
      item.bought = item.claim ? { at: item.claim.at, by: item.claim.by, note: item.claim.note } : null;
      delete item.claim;
    }
    item.bought ??= null;
    item.requests ??= [];
    item.image ??= '';
    item.variant ??= '';
  }
  return state;
}

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const digest = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function text(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function cleanUrl(value, missing = 'Add a link to where it can be bought.') {
  let raw = String(value ?? '').trim();
  if (!raw) throw new Fail(400, missing);
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Fail(400, "That link doesn't look right.");
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Fail(400, 'Links need to start with http:// or https://.');
  }
  if (url.href.length > LIMITS.url) throw new Fail(400, 'That link is too long.');
  return url.href;
}

/** A picture is optional, so an empty value is fine. Plain http would be blocked on the https page. */
const cleanImage = (value) => (String(value ?? '').trim() ? cleanUrl(value).replace(/^http:/, 'https:') : '');

function find(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Fail(404, "That item isn't on the list anymore.");
  return item;
}

const visible = ({ id, name, url, image, variant, note, price, addedAt }) => ({ id, name, url, image, variant, note, price, addedAt });

/** What a visitor (or the owner) is allowed to see. Names, notes and tokens stay with the owner. */
export function view(state, owner) {
  const listed = state.items.filter((i) => !i.bought);
  if (!owner) return { owner, items: listed.map((i) => ({ ...visible(i), pending: i.requests.length > 0 })) };
  return {
    owner,
    items: listed.map((i) => ({
      ...visible(i),
      pending: i.requests.length > 0,
      requests: i.requests.map(({ id, at, by, note }) => ({ id, at, by, note })),
    })),
    bought: state.items
      .filter((i) => i.bought)
      .map((i) => ({ ...visible(i), bought: i.bought }))
      .sort((a, b) => b.bought.at.localeCompare(a.bought.at)),
  };
}

/** Applies one action to state in place. Returns extra fields for the response. */
export function apply(state, body, { owner = false, now = new Date() } = {}) {
  const action = body?.action;
  if (OWNER_ACTIONS.has(action) && !owner) throw new Fail(401, 'Only the owner can do that.');

  switch (action) {
    // ----- anyone -----
    case 'request': {
      const item = find(state, body.id);
      if (item.bought) throw new Fail(409, 'Someone already got that one.');
      const by = text(body.by, LIMITS.by);
      if (!by) throw new Fail(400, 'Add your name so Benny knows who to thank.');
      const waiting = state.items.reduce((sum, i) => sum + i.requests.length, 0);
      if (item.requests.length >= MAX_REQUESTS_PER_ITEM || waiting >= MAX_REQUESTS) {
        throw new Fail(429, 'Benny already has a few notes waiting about this. Try again later.');
      }
      const request = {
        id: randomBytes(6).toString('base64url'),
        at: now.toISOString(),
        by,
        note: text(body.note, LIMITS.note),
        token: randomBytes(18).toString('base64url'),
      };
      item.requests.push(request);
      return { token: request.token, notify: { item: item.name, by } };
    }
    case 'withdraw': {
      const item = find(state, body.id);
      const mine = item.requests.find((r) => sameSecret(String(body.token ?? ''), r.token));
      if (!mine) throw new Fail(404, 'Nothing to take back: Benny has already seen that note.');
      item.requests = item.requests.filter((r) => r !== mine);
      return {};
    }

    // ----- owner -----
    case 'approve': {
      // With a request id: accept that visitor's note. Without: the owner marks it bought directly.
      const item = find(state, body.id);
      const request = body.request ? item.requests.find((r) => r.id === body.request) : null;
      if (body.request && !request) throw new Fail(404, 'That note was taken back.');
      item.bought = { at: now.toISOString(), by: request?.by ?? '', note: request?.note ?? '' };
      item.requests = [];
      return {};
    }
    case 'dismiss': {
      const item = find(state, body.id);
      item.requests = item.requests.filter((r) => r.id !== body.request);
      return {};
    }
    case 'restore': {
      find(state, body.id).bought = null;
      return {};
    }
    case 'add': {
      if (state.items.length >= MAX_ITEMS) throw new Fail(400, 'The list is full.');
      const name = text(body.name, LIMITS.name);
      if (!name) throw new Fail(400, 'Give it a name.');
      const item = {
        id: randomBytes(6).toString('base64url'),
        name,
        url: cleanUrl(body.url),
        image: cleanImage(body.image),
        variant: text(body.variant, LIMITS.variant),
        note: text(body.note, LIMITS.note),
        price: text(body.price, LIMITS.price),
        addedAt: now.toISOString(),
        requests: [],
        bought: null,
      };
      state.items.unshift(item);
      return { id: item.id };
    }
    case 'update': {
      const item = find(state, body.id);
      if ('name' in body) {
        const name = text(body.name, LIMITS.name);
        if (!name) throw new Fail(400, 'Give it a name.');
        item.name = name;
      }
      if ('url' in body) item.url = cleanUrl(body.url);
      if ('image' in body) item.image = cleanImage(body.image);
      for (const key of ['variant', 'note', 'price']) {
        if (key in body) item[key] = text(body[key], LIMITS[key]);
      }
      return {};
    }
    case 'remove': {
      find(state, body.id);
      state.items = state.items.filter((i) => i.id !== body.id);
      return {};
    }
    case 'move': {
      // Swap with the neighbouring item that is still on the list, skipping bought ones.
      const from = state.items.indexOf(find(state, body.id));
      const step = body.dir === 'up' ? -1 : body.dir === 'down' ? 1 : 0;
      if (!step) throw new Fail(400, 'Unknown direction.');
      let to = from + step;
      while (state.items[to]?.bought) to += step;
      if (state.items[to]) [state.items[from], state.items[to]] = [state.items[to], state.items[from]];
      return {};
    }
    default:
      throw new Fail(400, 'This page is out of date. Reload it and try again.');
  }
}
