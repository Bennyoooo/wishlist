import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Fail, apply, cleanUrl, emptyState, normalize, view } from '../lib/core.js';
import { createHandler } from '../lib/handler.js';
import { readPage } from '../lib/lookup.js';
import { Conflict } from '../lib/store.js';

const owner = { owner: true };
const add = (state, name, extra = {}) => apply(state, { action: 'add', name, url: 'https://shop.example/x', ...extra }, owner).id;
const fails = (status, fn) => assert.throws(fn, (err) => err instanceof Fail && err.status === status);
const names = (state) => view(state, false).items.map((i) => i.name);

test('owner adds items with a picture and a variant; newest goes on top', () => {
  const state = emptyState();
  add(state, 'Kettle');
  add(state, '  Good   socks ', { url: 'shop.example/socks', variant: 'Size M, grey', image: 'https://cdn.example/socks.jpg', price: '$18' });
  const [socks, kettle] = view(state, false).items;
  assert.equal(socks.name, 'Good socks');
  assert.equal(socks.url, 'https://shop.example/socks');
  assert.equal(socks.variant, 'Size M, grey');
  assert.equal(socks.image, 'https://cdn.example/socks.jpg');
  assert.equal(kettle.image, '');
  add(state, 'Lamp', { image: 'http://cdn.example/lamp.jpg' });
  assert.equal(view(state, false).items[0].image, 'https://cdn.example/lamp.jpg', 'http pictures are upgraded');
});

test('links and pictures must be http(s)', () => {
  fails(400, () => cleanUrl('javascript:alert(1)'));
  fails(400, () => cleanUrl(''));
  assert.equal(cleanUrl('amazon.com/dp/B0'), 'https://amazon.com/dp/B0');
  const state = emptyState();
  fails(400, () => add(state, 'x', { image: 'data:image/png;base64,AAAA' }));
});

test('visitors cannot change the list themselves', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  for (const action of ['add', 'update', 'remove', 'move', 'approve', 'dismiss', 'restore']) {
    fails(401, () => apply(state, { action, id, name: 'x', url: 'https://x.example', dir: 'up' }));
  }
  assert.deepEqual(names(state), ['Kettle']);
});

test('a visitor note leaves the item listed until the owner approves it', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  const sent = apply(state, { action: 'request', id, by: 'Ana', note: 'enjoy!' });
  assert.ok(sent.token);
  assert.deepEqual(sent.notify, { item: 'Kettle', by: 'Ana' });

  const visitor = view(state, false);
  assert.deepEqual(names(state), ['Kettle'], 'still on the list');
  assert.equal(visitor.items[0].pending, true);
  assert.ok(!JSON.stringify(visitor).includes('Ana'), 'who sent it is only for the owner');

  const mine = view(state, true);
  const [request] = mine.items[0].requests;
  assert.equal(request.by, 'Ana');
  assert.ok(!JSON.stringify(mine).includes(sent.token), 'tokens never leave the server');

  apply(state, { action: 'approve', id, request: request.id }, owner);
  assert.deepEqual(names(state), []);
  assert.equal(view(state, true).bought[0].bought.by, 'Ana');
  fails(409, () => apply(state, { action: 'request', id, by: 'Bo' }));
});

test('the owner can turn a note down and the item stays', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  apply(state, { action: 'request', id, by: 'Prankster' });
  const request = view(state, true).items[0].requests[0].id;
  apply(state, { action: 'dismiss', id, request }, owner);
  const [item] = view(state, false).items;
  assert.equal(item.name, 'Kettle');
  assert.equal(item.pending, false);
});

test('a note needs a name, and notes are capped per item', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  fails(400, () => apply(state, { action: 'request', id, by: '   ' }));
  fails(404, () => apply(state, { action: 'request', id: 'nope', by: 'Ana' }));
  for (let n = 0; n < 5; n++) apply(state, { action: 'request', id, by: `Friend ${n}` });
  fails(429, () => apply(state, { action: 'request', id, by: 'One more' }));
});

test('a visitor can take back only their own note', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  const ana = apply(state, { action: 'request', id, by: 'Ana' });
  apply(state, { action: 'request', id, by: 'Bo' });
  fails(404, () => apply(state, { action: 'withdraw', id, token: 'guess' }));
  apply(state, { action: 'withdraw', id, token: ana.token });
  assert.deepEqual(view(state, true).items[0].requests.map((r) => r.by), ['Bo']);
  fails(404, () => apply(state, { action: 'withdraw', id, token: ana.token }));
});

test('owner can mark bought directly and put it back', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  apply(state, { action: 'approve', id }, owner);
  assert.deepEqual(names(state), []);
  apply(state, { action: 'restore', id }, owner);
  assert.deepEqual(names(state), ['Kettle']);
});

test('move swaps with the next item still on the list', () => {
  const state = emptyState();
  const c = add(state, 'C');
  const b = add(state, 'B');
  const a = add(state, 'A'); // order: A, B, C
  apply(state, { action: 'approve', id: b }, owner);
  apply(state, { action: 'move', id: a, dir: 'down' }, owner);
  assert.deepEqual(names(state), ['C', 'A']);
  apply(state, { action: 'move', id: c, dir: 'up' }, owner); // already first: no change
  assert.deepEqual(names(state), ['C', 'A']);
});

test('update and remove', () => {
  const state = emptyState();
  const id = add(state, 'Kettle', { image: 'https://cdn.example/k.jpg' });
  apply(state, { action: 'update', id, name: 'Gooseneck kettle', variant: 'Matte black', image: '' }, owner);
  assert.equal(state.items[0].name, 'Gooseneck kettle');
  assert.equal(state.items[0].variant, 'Matte black');
  assert.equal(state.items[0].image, '');
  fails(400, () => apply(state, { action: 'update', id, name: '  ' }, owner));
  apply(state, { action: 'remove', id }, owner);
  assert.equal(state.items.length, 0);
});

test('lists saved by the first version still load', () => {
  const old = {
    items: [
      { id: 'a', name: 'Still wanted', url: 'https://x.example/a', note: 'Black', price: '', addedAt: '2026-11-29T00:00:00.000Z', claim: null },
      { id: 'b', name: 'Got it', url: 'https://x.example/b', note: '', price: '', addedAt: '2026-11-29T00:00:00.000Z', claim: { at: '2026-11-30T00:00:00.000Z', by: 'Ana', note: 'hi', undo: 't' } },
    ],
  };
  const state = normalize(old);
  assert.deepEqual(view(state, false).items.map((i) => [i.name, i.note, i.variant, i.image, i.pending]), [['Still wanted', 'Black', '', '', false]]);
  assert.deepEqual(view(state, true).bought[0].bought, { at: '2026-11-30T00:00:00.000Z', by: 'Ana', note: 'hi' });
  assert.ok(!JSON.stringify(state).includes('undo'));
});

test('readPage finds the name, picture and price a shop publishes', () => {
  const page = readPage(
    `<title>Shop</title>
     <meta content="Tom &amp; Jerry&#39;s mug" property="og:title">
     <meta property="og:image" content="/img/mug.jpg">
     <meta property="product:price:amount" content="1,249.50"><meta property="product:price:currency" content="CAD">`,
    'https://shop.example/products/mug',
  );
  assert.deepEqual(page, { title: "Tom & Jerry's mug", image: 'https://shop.example/img/mug.jpg', price: '1249.50 CAD' });

  const jsonLd = readPage('<title>\n  Plain   page </title><script type="application/ld+json">{"offers":{"price":"24.00","priceCurrency":"USD"}}</script>', 'https://x.example/');
  assert.deepEqual(jsonLd, { title: 'Plain page', image: '', price: '$24' });
  assert.deepEqual(readPage('<p>nothing</p>', 'https://x.example/'), { title: '', image: '', price: '' });
});

// ---- the HTTP layer, against an in-memory store ----

function memoryStore({ conflicts = 0 } = {}) {
  let raw = null;
  let version = 0;
  return {
    async load() {
      return raw ? { state: JSON.parse(raw), etag: String(version) } : { state: emptyState(), etag: null };
    },
    async save(state, etag) {
      if (conflicts-- > 0 || etag !== (raw ? String(version) : null)) throw new Conflict('busy');
      raw = JSON.stringify(state);
      version++;
    },
  };
}

function client(handle) {
  return async (body, key) => {
    const res = await handle(
      new Request('https://api.example/api/wishlist', {
        method: body ? 'POST' : 'GET',
        headers: key ? { authorization: `Bearer ${key}` } : {},
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, cors: res.headers.get('access-control-allow-origin'), ...(await res.json()) };
  };
}

test('http: visitor sends a note, owner is told, owner decides', async () => {
  const told = [];
  const call = client(createHandler({ store: memoryStore(), ownerKey: 'secret', notify: async (news) => told.push(news) }));

  assert.equal((await call({ action: 'add', name: 'Kettle', url: 'https://shop.example/k' })).status, 401);
  assert.equal((await call(null, 'wrong')).status, 401);

  const added = await call({ action: 'add', name: 'Kettle', url: 'https://shop.example/k' }, 'secret');
  assert.equal(added.status, 200);
  assert.equal(added.owner, true);
  assert.deepEqual(told, [], 'owner edits do not notify');

  const before = await call();
  assert.equal(before.cors, '*');
  assert.equal(before.owner, false);
  assert.equal(before.items.length, 1);

  const sent = await call({ action: 'request', id: added.id, by: 'Ana', note: 'hi' });
  assert.equal(sent.status, 200);
  assert.ok(sent.token);
  assert.equal(sent.notify, undefined, 'the nudge payload is not part of the response');
  assert.equal(sent.items[0].pending, true);
  assert.deepEqual(told, [{ item: 'Kettle', by: 'Ana' }]);

  const inbox = (await call(null, 'secret')).items[0].requests;
  assert.equal(inbox[0].note, 'hi');
  const approved = await call({ action: 'approve', id: added.id, request: inbox[0].id }, 'secret');
  assert.equal(approved.bought[0].bought.by, 'Ana');
  assert.deepEqual((await call()).items, []);
});

test('http: the first version\'s "claim" no longer removes anything', async () => {
  const call = client(createHandler({ store: memoryStore(), ownerKey: 'secret', notify: async () => {} }));
  const added = await call({ action: 'add', name: 'Kettle', url: 'https://shop.example/k' }, 'secret');
  assert.equal((await call({ action: 'claim', id: added.id })).status, 400);
  assert.equal((await call()).items.length, 1);
});

test('http: a write that collides is retried', async () => {
  const call = client(createHandler({ store: memoryStore({ conflicts: 2 }), ownerKey: 'secret' }));
  const added = await call({ action: 'add', name: 'Kettle', url: 'https://shop.example/k' }, 'secret');
  assert.equal(added.status, 200);
  assert.equal((await call()).items.length, 1);
});

test('http: no owner key configured means nobody is the owner', async () => {
  const call = client(createHandler({ store: memoryStore(), ownerKey: undefined }));
  assert.equal((await call({ action: 'add', name: 'x', url: 'https://x.example' }, 'undefined')).status, 401);
  assert.equal((await call({ action: 'add', name: 'x', url: 'https://x.example' }, '')).status, 401);
});
