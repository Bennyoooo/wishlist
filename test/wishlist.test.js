import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Fail, apply, cleanUrl, emptyState, view } from '../lib/core.js';
import { createHandler } from '../lib/handler.js';
import { Conflict } from '../lib/store.js';
import { titleFromHtml } from '../lib/title.js';

const owner = { owner: true };
const add = (state, name, extra = {}) => apply(state, { action: 'add', name, url: 'https://shop.example/x', ...extra }, owner).id;
const fails = (status, fn) => assert.throws(fn, (err) => err instanceof Fail && err.status === status);

test('owner adds items; newest goes on top', () => {
  const state = emptyState();
  add(state, 'Kettle');
  add(state, '  Good   socks ', { url: 'shop.example/socks', note: 'size M', price: '$18' });
  const list = view(state, false).items;
  assert.deepEqual(list.map((i) => i.name), ['Good socks', 'Kettle']);
  assert.equal(list[0].url, 'https://shop.example/socks');
  assert.equal(list[0].price, '$18');
});

test('visitors cannot add, edit, remove or reorder', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  for (const action of ['add', 'update', 'remove', 'move']) {
    fails(401, () => apply(state, { action, id, name: 'x', url: 'https://x.example', dir: 'up' }));
  }
  assert.equal(state.items.length, 1);
});

test('links must be http(s)', () => {
  fails(400, () => cleanUrl('javascript:alert(1)'));
  fails(400, () => cleanUrl(''));
  assert.equal(cleanUrl('amazon.com/dp/B0'), 'https://amazon.com/dp/B0');
});

test('claiming pops the item for everyone and only the owner sees who bought it', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  const { undo } = apply(state, { action: 'claim', id, by: 'Ana', note: 'enjoy!' });
  assert.ok(undo);

  const visitor = view(state, false);
  assert.deepEqual(visitor.items, []);
  assert.equal(visitor.bought, undefined);
  assert.ok(!JSON.stringify(visitor).includes('Ana'));

  const mine = view(state, true);
  assert.equal(mine.bought[0].claim.by, 'Ana');
  assert.ok(!JSON.stringify(mine).includes(undo), 'undo token never leaves the server');
});

test('an item can only be claimed once', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  apply(state, { action: 'claim', id });
  fails(409, () => apply(state, { action: 'claim', id }));
  fails(404, () => apply(state, { action: 'claim', id: 'nope' }));
});

test('undo needs the claimer token or the owner', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  const { undo } = apply(state, { action: 'claim', id });
  fails(403, () => apply(state, { action: 'unclaim', id, undo: 'guess' }));
  fails(403, () => apply(state, { action: 'unclaim', id }));
  apply(state, { action: 'unclaim', id, undo });
  assert.equal(view(state, false).items.length, 1);

  apply(state, { action: 'claim', id });
  apply(state, { action: 'unclaim', id }, owner);
  assert.equal(view(state, false).items.length, 1);
});

test('move swaps with the next item still on the list', () => {
  const state = emptyState();
  const c = add(state, 'C');
  const b = add(state, 'B');
  const a = add(state, 'A'); // order: A, B, C
  apply(state, { action: 'claim', id: b });
  apply(state, { action: 'move', id: a, dir: 'down' }, owner);
  assert.deepEqual(view(state, false).items.map((i) => i.name), ['C', 'A']);
  apply(state, { action: 'move', id: c, dir: 'up' }, owner); // already first: no change
  assert.deepEqual(view(state, false).items.map((i) => i.name), ['C', 'A']);
});

test('update and remove', () => {
  const state = emptyState();
  const id = add(state, 'Kettle');
  apply(state, { action: 'update', id, name: 'Gooseneck kettle', price: '$60' }, owner);
  assert.equal(state.items[0].name, 'Gooseneck kettle');
  fails(400, () => apply(state, { action: 'update', id, name: '  ' }, owner));
  apply(state, { action: 'remove', id }, owner);
  assert.equal(state.items.length, 0);
});

test('titleFromHtml prefers og:title and decodes entities', () => {
  assert.equal(titleFromHtml('<title>Shop</title><meta content="Tom &amp; Jerry&#39;s mug" property="og:title">'), "Tom & Jerry's mug");
  assert.equal(titleFromHtml('<head><title>\n  Plain   page </title></head>'), 'Plain page');
  assert.equal(titleFromHtml('<p>nothing</p>'), '');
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

test('http: owner adds, visitor claims, list updates for everyone', async () => {
  const call = client(createHandler({ store: memoryStore(), ownerKey: 'secret' }));

  assert.equal((await call({ action: 'add', name: 'Kettle', url: 'https://shop.example/k' })).status, 401);
  assert.equal((await call(null, 'wrong')).status, 401);

  const added = await call({ action: 'add', name: 'Kettle', url: 'https://shop.example/k' }, 'secret');
  assert.equal(added.status, 200);
  assert.equal(added.owner, true);

  const before = await call();
  assert.equal(before.cors, '*');
  assert.equal(before.owner, false);
  assert.equal(before.items.length, 1);

  const claimed = await call({ action: 'claim', id: added.id, by: 'Ana' });
  assert.equal(claimed.status, 200);
  assert.deepEqual(claimed.items, []);
  assert.equal((await call({ action: 'claim', id: added.id })).status, 409);
  assert.equal((await call(null, 'secret')).bought[0].claim.by, 'Ana');

  assert.equal((await call({ action: 'unclaim', id: added.id, undo: claimed.undo })).items.length, 1);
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
