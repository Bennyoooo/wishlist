// Pure wishlist logic: no I/O, so it can be tested without a server.
//
// Everybody's list is one state of this shape, stored under its name (the "alice" in wishlist.im/alice):
//   { profile: { name, intro, site }, keyHash, alerts, createdAt, items: [item] }
//   keyHash  = hash of the owner key. The key itself is only ever in the owner's private link.
//   alerts   = ntfy topic for phone alerts, '' when they are off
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

// The first list, from when there was only one. Its file has no profile or keyHash of its own until the
// owner changes them, so these defaults and the OWNER_KEY / NTFY_TOPIC environment variables stand in.
export const FIRST_LIST = 'benny';
const FIRST_PROFILE = {
  name: 'Benny',
  intro: 'You love Benny so much. Good news: you can buy him something.',
  site: 'https://bennyjiang.com/',
};

const MAX_ITEMS = 200;
const MAX_REQUESTS_PER_ITEM = 5;
const MAX_REQUESTS = 100;
const LIMITS = { name: 200, url: 2000, variant: 200, note: 500, price: 40, by: 80, person: 40, intro: 300 };
const OWNER_ACTIONS = new Set([
  'add', 'update', 'remove', 'move', 'approve', 'dismiss', 'restore',
  'settings', 'alerts', 'rekey', 'delete',
]);

// Names nobody can take: paths the site uses or may want, and ones that would look official.
const RESERVED = new Set(
  `about account admin alerts api app assets auth blog contact create dashboard delete docs edit example explore
   favicon feedback help home index info legal list lists login logout mail me moderator my new news null official
   owner page pages pricing privacy report robots root search security settings share signin signout signup site
   sitemap static status staff store support system team terms undefined user users wishlist wishlists www you`
    .split(/\s+/),
);

/** "Alice" -> "alice". Null when it could never be a list. */
export function listName(value) {
  const name = String(value ?? '').trim().toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])$/.test(name) ? name : null;
}

/** Like listName, for somebody picking a name: says what is wrong with it. */
export function newListName(value) {
  const name = listName(value);
  if (!name) throw new Fail(400, 'Links can use letters, numbers and dashes, 2 to 30 of them, and no dash at either end.');
  if (RESERVED.has(name) || name === FIRST_LIST) throw new Fail(409, `“${name}” is taken. Try another one.`);
  return name;
}

export const canCreate = (name) => Boolean(name) && !RESERVED.has(name) && name !== FIRST_LIST;

/**
 * Owner keys are made in the owner's browser (24 random bytes) and stored there before they are sent, so a
 * reply that gets lost on the way back can't lock anybody out of their list.
 */
function cleanKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(value)) throw new Fail(400, 'This page is out of date. Reload it and try again.');
  return value;
}
export const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');

/** A brand new list. Only a hash of its key is kept. */
export function newList(body, { now = new Date() } = {}) {
  const name = text(body?.name, LIMITS.person);
  if (!name) throw new Fail(400, 'Add your name, so people know whose wishlist it is.');
  return {
    profile: { name, intro: `You love ${name} so much. Good news: you can buy them something.`, site: '' },
    keyHash: hashKey(cleanKey(body.key)),
    alerts: '',
    createdAt: now.toISOString(),
    items: [],
  };
}

/** What the first list looks like before anything was ever saved to it. */
export const firstList = () => ({ items: [] });

/** Brings state written by an older version up to the current shape. */
export function normalize(state) {
  state.profile ??= { ...FIRST_PROFILE };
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

const newTopic = () => `wl-${randomBytes(14).toString('hex')}`;

/** One tidy line of text. Drops characters that reorder text on screen, and never cuts an emoji in half. */
function text(value, max) {
  const line = String(value ?? '').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  return Array.from(line).slice(0, max).join('').trim();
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

/** What a visitor (or the owner) is allowed to see. Names, notes, tokens and keys stay with the owner. */
export function view(state, owner, { alerts = state.alerts ?? '', canDelete = true } = {}) {
  const { name, intro, site } = state.profile;
  const list = { name, intro, site };
  const listed = state.items.filter((i) => !i.bought);
  if (!owner) return { owner, list, items: listed.map((i) => ({ ...visible(i), pending: i.requests.length > 0 })) };
  return {
    owner,
    list,
    alerts,
    canDelete,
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
  const who = state.profile.name;
  if (OWNER_ACTIONS.has(action) && !owner) throw new Fail(401, 'Only the owner can do that.');

  switch (action) {
    // ----- anyone -----
    case 'request': {
      const item = find(state, body.id);
      if (item.bought) throw new Fail(409, 'Someone already got that one.');
      const by = text(body.by, LIMITS.by);
      if (!by) throw new Fail(400, `Add your name so ${who} knows who to thank.`);
      const waiting = state.items.reduce((sum, i) => sum + i.requests.length, 0);
      if (item.requests.length >= MAX_REQUESTS_PER_ITEM || waiting >= MAX_REQUESTS) {
        throw new Fail(429, `${who} already has a few notes waiting about this. Try again later.`);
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
      if (!mine) throw new Fail(404, `Nothing to take back: ${who} has already seen that note.`);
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
    case 'settings': {
      const name = text(body.name, LIMITS.person);
      if (!name) throw new Fail(400, 'Add your name, so people know whose wishlist it is.');
      const site = String(body.site ?? '').trim() ? cleanUrl(body.site) : '';
      state.profile = { name, intro: text(body.intro, LIMITS.intro), site };
      return {};
    }
    case 'alerts': {
      // A fresh topic each time, so turning alerts off and on again cuts off anyone who had the old one.
      state.alerts = body.on ? newTopic() : '';
      return {};
    }
    case 'rekey': {
      state.keyHash = hashKey(cleanKey(body.key));
      // Whoever had the old link could see the alert topic too. (Unset means the first list's NTFY_TOPIC.)
      if (state.alerts !== '') state.alerts = newTopic();
      return {};
    }
    case 'delete':
      return { gone: true };
    default:
      throw new Fail(400, 'This page is out of date. Reload it and try again.');
  }
}
