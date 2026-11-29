// Pure wishlist logic: no I/O, so it can be tested without a server.
//
// State shape: { items: [{ id, name, url, note, price, addedAt, claim }] }
// claim is null, or { at, by, note, undo } once somebody says they bought it.

import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

export class Fail extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MAX_ITEMS = 500;
const LIMITS = { name: 200, url: 2000, note: 500, price: 40, by: 80 };
const OWNER_ACTIONS = new Set(['add', 'update', 'remove', 'move']);

export const emptyState = () => ({ items: [] });

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const digest = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function text(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function cleanUrl(value) {
  let raw = String(value ?? '').trim();
  if (!raw) throw new Fail(400, 'Add a link to where it can be bought.');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Fail(400, "That link doesn't look right.");
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Fail(400, 'The link needs to start with http:// or https://.');
  }
  if (url.href.length > LIMITS.url) throw new Fail(400, 'That link is too long.');
  return url.href;
}

function find(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Fail(404, "That item isn't on the list anymore.");
  return item;
}

const visible = ({ id, name, url, note, price, addedAt }) => ({ id, name, url, note, price, addedAt });

/** What a visitor (or the owner) is allowed to see. Undo tokens never leave the server. */
export function view(state, owner) {
  const out = { owner, items: state.items.filter((i) => !i.claim).map(visible) };
  if (owner) {
    out.bought = state.items
      .filter((i) => i.claim)
      .map((i) => ({ ...visible(i), claim: { at: i.claim.at, by: i.claim.by, note: i.claim.note } }))
      .sort((a, b) => b.claim.at.localeCompare(a.claim.at));
  }
  return out;
}

/** Applies one action to state in place. Returns extra fields for the response. */
export function apply(state, body, { owner = false, now = new Date() } = {}) {
  const action = body?.action;
  if (OWNER_ACTIONS.has(action) && !owner) throw new Fail(401, 'Only the owner can do that.');

  switch (action) {
    case 'claim': {
      const item = find(state, body.id);
      if (item.claim) throw new Fail(409, 'Someone already got that one.');
      const undo = randomBytes(18).toString('base64url');
      item.claim = { at: now.toISOString(), by: text(body.by, LIMITS.by), note: text(body.note, LIMITS.note), undo };
      return { undo };
    }
    case 'unclaim': {
      const item = find(state, body.id);
      if (!item.claim) return {};
      if (!owner && !sameSecret(String(body.undo ?? ''), item.claim.undo)) {
        throw new Fail(403, "That can't be undone from this device.");
      }
      item.claim = null;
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
        note: text(body.note, LIMITS.note),
        price: text(body.price, LIMITS.price),
        addedAt: now.toISOString(),
        claim: null,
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
      if ('note' in body) item.note = text(body.note, LIMITS.note);
      if ('price' in body) item.price = text(body.price, LIMITS.price);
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
      while (state.items[to]?.claim) to += step;
      if (state.items[to]) [state.items[from], state.items[to]] = [state.items[to], state.items[from]];
      return {};
    }
    default:
      throw new Fail(400, 'Unknown action.');
  }
}
