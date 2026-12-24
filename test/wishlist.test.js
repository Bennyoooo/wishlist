import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { Fail, apply, cleanUrl, firstList, listName, newList, newListName, normalize, view } from '../lib/core.js';
import { createHandler, createListsHandler } from '../lib/handler.js';
import { checkUrl, isPublic, publicLookup, readPage } from '../lib/lookup.js';
import { createPageHandler } from '../lib/page.js';
import { Conflict, Taken, blobStore, fileStore, pathFor } from '../lib/store.js';

const KEY = 'k'.repeat(32);
const OTHER_KEY = 'o'.repeat(32);
const emptyState = () => normalize(firstList());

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
  const priced = (amount) => readPage(`<meta property="og:title" content="x"><meta property="product:price:amount" content="${amount}"><meta property="product:price:currency" content="EUR">`, 'https://x.example/').price;
  for (const [amount, shown] of [['139,00', '139 EUR'], ['1.299,00', '1299 EUR'], ['1 299.00', '1299 EUR'], ["1'299.50", '1299.50 EUR'], ['1,299', '1299 EUR'], ['24.0000', '24 EUR'], ['€ 49,9', '49.90 EUR'], ['.99', '0.99 EUR'], ['Rs. 99', '99 EUR'], ['1.299', ''], ['20-40', ''], ['free', '']]) {
    assert.equal(priced(amount), shown, amount);
  }
  const quoted = readPage('<script type="application/ld+json">{"price":"49,99","priceCurrency":"EUR"}</script>', 'https://x.example/');
  assert.equal(quoted.price, '49.99 EUR');

  assert.equal(readPage('<title>Caf&eacute;&reg; &Eacute;t&eacute; &ndash; 100&nbsp;g &amp; &nosuch;</title>', 'https://x.example/').title, 'Café® Été – 100 g & &nosuch;');

  const cents = readPage('<title>Shoe</title><script>var product = {"price":16400}</script>', 'https://x.example/');
  assert.equal(cents.price, '', 'a price in cents from the shop\'s own script is not used');
  assert.deepEqual(readPage('<p>nothing</p>', 'https://x.example/'), { title: '', image: '', price: '' });
});

test('hostile pages cannot make the reader slow', () => {
  for (const piece of ['<script application/ld+json>', '<script ', '<meta ', '<title', '<meta content="', '"price":', '<title>a', '<meta property=\'']) {
    const started = performance.now();
    readPage(piece.repeat(Math.ceil(1_000_000 / piece.length)), 'https://x.example/');
    assert.ok(performance.now() - started < 1000, `slow on ${piece}`);
  }
});

test('the lookup only talks to public addresses', async () => {
  for (const address of ['93.184.216.34', '2606:4700::6810:84e5']) assert.equal(isPublic(address), true, address);
  for (const address of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::', 'nonsense']) {
    assert.equal(isPublic(address), false, address);
  }
  for (const url of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'https://shop.example:8443/', 'ftp://shop.example/']) {
    assert.throws(() => checkUrl(new URL(url)), undefined, url);
  }
  checkUrl(new URL('https://shop.example/x'));

  const none = async () => { throw new Error('ENODATA'); };
  const ask = (v4, v6, options = {}) =>
    new Promise((ok) => publicLookup('shop.example', options, (err, ...rest) => ok(err ?? rest), { resolve4: v4 ? async () => v4 : none, resolve6: v6 ? async () => v6 : none }));
  assert.deepEqual(await ask(['93.184.216.34']), ['93.184.216.34', 4]);
  assert.deepEqual(await ask(['93.184.216.34'], ['2606:4700::1'], { all: true }), [[{ address: '93.184.216.34', family: 4 }, { address: '2606:4700::1', family: 6 }]]);
  assert.ok((await ask(['93.184.216.34', '10.0.0.1'])) instanceof Error, 'one private answer is enough to refuse');
  assert.ok((await ask(['93.184.216.34'], ['::1'])) instanceof Error);
  assert.ok((await ask()) instanceof Error);
});

// ---- names and new lists ----

test('list names', () => {
  assert.equal(listName(' Alice '), 'alice');
  assert.equal(listName('mary-ann2'), 'mary-ann2');
  for (const bad of ['', 'a', '-a', 'a-', 'a b', 'a.b', 'a/b', '../x', 'é', 'x'.repeat(31), null, undefined]) assert.equal(listName(bad), null, String(bad));
  assert.equal(newListName('Alice'), 'alice');
  fails(400, () => newListName('a b'));
  fails(409, () => newListName('benny'));
  fails(409, () => newListName('Admin'));
  assert.throws(() => pathFor('../wishlist'));
});

test('a new list needs a name and a proper key, and keeps only a hash of the key', () => {
  fails(400, () => newList({ name: ' ', key: KEY }));
  fails(400, () => newList({ name: 'Alice' }));
  fails(400, () => newList({ name: 'Alice', key: 'short' }));
  const state = newList({ name: 'Alice', key: KEY });
  assert.ok(!JSON.stringify(state).includes(KEY));
  const seen = JSON.stringify([view(state, false), view(state, true)]);
  assert.ok(!seen.includes(state.keyHash), 'not even the hash is shown');
  assert.match(view(state, false).list.intro, /Alice/);
});

test('settings are for the owner and are cleaned up', () => {
  const state = newList({ name: 'Alice', key: KEY });
  for (const action of ['settings', 'alerts', 'rekey', 'delete']) fails(401, () => apply(state, { action, name: 'x', key: OTHER_KEY }));
  apply(state, { action: 'settings', name: ' Alice\u202e  B ', intro: '', site: 'alice.example' }, owner);
  assert.deepEqual(view(state, false).list, { name: 'Alice B', intro: '', site: 'https://alice.example/' });
  fails(400, () => apply(state, { action: 'settings', name: '', intro: '', site: '' }, owner));
  fails(400, () => apply(state, { action: 'settings', name: 'A', intro: '', site: 'javascript:alert(1)' }, owner));
  apply(state, { action: 'settings', name: '🎁'.repeat(60), intro: '', site: '' }, owner);
  assert.equal(state.profile.name, '🎁'.repeat(40), 'cut between emoji, not through one');
});

// ---- the HTTP layer, against an in-memory store ----

function memoryStore({ conflicts = 0 } = {}) {
  const files = new Map();
  let version = 0;
  return {
    files,
    async load(list) {
      const file = files.get(list);
      return file ? { state: JSON.parse(file.raw), etag: file.etag } : { state: null, etag: null };
    },
    async save(list, state, etag) {
      if (conflicts-- > 0) throw new Conflict('busy');
      const file = files.get(list);
      if (!etag && file) throw new Taken('already exists');
      if (etag && file?.etag !== etag) throw new Conflict('busy');
      files.set(list, { raw: JSON.stringify(state), etag: String(++version) });
    },
    async remove(list) {
      files.delete(list);
    },
  };
}

/** A caller for one list; without a list it calls the API the way the old page does. */
function client(handle, list) {
  return async (body, key) => {
    const res = await handle(
      new Request(`https://api.example/api/wishlist${list ? `?list=${list}` : ''}`, {
        method: body ? 'POST' : 'GET',
        headers: key ? { authorization: `Bearer ${key}` } : {},
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, cors: res.headers.get('access-control-allow-origin'), ...(await res.json()) };
  };
}

/** A whole site: create(), list(name), page(path). */
function site(options) {
  const store = memoryStore(options);
  const told = [];
  const made = [];
  const handle = createHandler({ store, ownerKey: 'secret', topic: 'first-topic', notify: async (news) => told.push(news) });
  const lists = createListsHandler({ store, topic: 'first-topic', notify: async (news) => made.push(news) });
  const pages = createPageHandler({ store });
  return {
    store,
    told,
    made,
    list: (name) => client(handle, name),
    async create(body, headers = { 'content-type': 'application/json' }) {
      const res = await lists(new Request('https://api.example/api/lists', { method: 'POST', headers, body: JSON.stringify(body) }));
      return { status: res.status, cors: res.headers.get('access-control-allow-origin'), ...(await res.json()) };
    },
    async page(path) {
      const res = await pages(new Request(`https://api.example${path}`));
      return { status: res.status, location: res.headers.get('location'), html: await res.text() };
    },
  };
}

test('http: visitor sends a note, owner is told, owner decides', async () => {
  const told = [];
  const call = client(createHandler({ store: memoryStore(), ownerKey: 'secret', topic: 'first-topic', notify: async (news) => told.push(news) }));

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
  assert.deepEqual(told, [{ item: 'Kettle', by: 'Ana', list: 'benny', topic: 'first-topic' }]);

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
  const call = client(createHandler({ store: memoryStore({ conflicts: 2 }), ownerKey: 'secret', topic: '' }));
  const added = await call({ action: 'add', name: 'Kettle', url: 'https://shop.example/k' }, 'secret');
  assert.equal(added.status, 200);
  assert.equal((await call()).items.length, 1);
});

test('http: no owner key configured means nobody is the owner', async () => {
  const call = client(createHandler({ store: memoryStore(), ownerKey: undefined }));
  assert.equal((await call({ action: 'add', name: 'x', url: 'https://x.example' }, 'undefined')).status, 401);
  assert.equal((await call({ action: 'add', name: 'x', url: 'https://x.example' }, '')).status, 401);
});

// ---- everybody's lists ----

const kettle = { action: 'add', name: 'Kettle', url: 'https://shop.example/k' };

test('anybody can make a list, and it is theirs alone', async () => {
  const { create, list, made, store } = site();
  const alice = await create({ list: 'Alice', name: 'Alice', key: KEY });
  assert.deepEqual([alice.status, alice.list, alice.cors], [201, 'alice', null]);
  assert.equal(JSON.stringify(alice).includes(KEY), false);
  assert.deepEqual(made, [{ topic: 'first-topic', list: 'alice', name: 'Alice' }]);
  await create({ list: 'bob', name: 'Bob', key: OTHER_KEY });

  const added = await list('alice')(kettle, KEY);
  assert.equal(added.status, 200);
  assert.equal(added.canDelete, true);
  for (const wrong of [OTHER_KEY, 'secret']) assert.equal((await list('alice')(kettle, wrong)).status, 401, 'no other key works, the site owner\'s included');
  assert.equal((await list('bob')(kettle, KEY)).status, 401);
  assert.equal((await list('benny')(kettle, KEY)).status, 401);
  assert.equal((await list('alice')()).items.length, 1);
  assert.equal((await list('bob')()).items.length, 0);
  assert.equal((await list()()).list.name, 'Benny', 'no list name still means the first list');
  assert.deepEqual([...store.files.keys()], ['alice', 'bob']);
});

test('names that are taken, reserved or malformed are refused', async () => {
  const { create, list } = site();
  await create({ list: 'alice', name: 'Alice', key: KEY });
  await list('alice')(kettle, KEY);
  assert.equal((await create({ list: 'ALICE', name: 'Mallory', key: OTHER_KEY })).status, 409);
  assert.equal((await list('alice')()).list.name, 'Alice');
  assert.equal((await create({ list: 'alice', name: 'Alice', key: KEY })).status, 200, 'sending it twice is fine');
  assert.equal((await list('alice')()).items.length, 1, 'and changes nothing');
  for (const name of ['benny', 'api', 'admin']) assert.equal((await create({ list: name, name: 'x', key: KEY })).status, 409);
  assert.equal((await create({ list: '../x', name: 'x', key: KEY })).status, 400);
  assert.equal((await create({ list: 'carol', name: 'x', key: KEY }, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await list('carol')()).noList, true);
});

test('a new owner key replaces the old one, for the first list too', async () => {
  const { create, list } = site();
  await create({ list: 'alice', name: 'Alice', key: KEY });
  assert.equal((await list('alice')({ action: 'rekey', key: OTHER_KEY }, KEY)).owner, true);
  assert.equal((await list('alice')(null, KEY)).status, 401);
  assert.equal((await list('alice')(null, OTHER_KEY)).status, 200);

  assert.equal((await list()({ action: 'rekey', key: KEY }, 'secret')).status, 200);
  assert.equal((await list()(null, 'secret')).status, 401, 'the environment key stops working');
  assert.equal((await list()(null, KEY)).status, 200);
});

test('alerts go to the right phone', async () => {
  const { create, list, told } = site();
  await create({ list: 'alice', name: 'Alice', key: KEY });
  const { id } = await list('alice')(kettle, KEY);
  await list('alice')({ action: 'request', id, by: 'Ana' });
  assert.equal(told[0].topic, '', 'off until turned on');

  const on = await list('alice')({ action: 'alerts', on: true }, KEY);
  assert.match(on.alerts, /^wl-[0-9a-f]{28}$/);
  await list('alice')({ action: 'request', id, by: 'Bo' });
  assert.deepEqual([told[1].topic, told[1].list], [on.alerts, 'alice']);
  assert.equal((await list('alice')()).alerts, undefined, 'visitors never see the topic');

  await list('alice')({ action: 'rekey', key: OTHER_KEY }, KEY);
  const { alerts } = await list('alice')(null, OTHER_KEY);
  assert.match(alerts, /^wl-/);
  assert.notEqual(alerts, on.alerts, 'whoever had the old private link had the old topic too');

  assert.equal((await list()(null, 'secret')).alerts, 'first-topic');
  assert.equal((await list()({ action: 'alerts', on: false }, 'secret')).alerts, '', 'off stays off despite the environment variable');
});

test('deleting a list erases it and frees the name; the first list stays', async () => {
  const { create, list, store } = site();
  await create({ list: 'alice', name: 'Alice', key: KEY });
  assert.equal((await list('alice')({ action: 'delete' })).status, 401);
  assert.equal((await list('alice')({ action: 'delete' }, KEY)).gone, true);
  assert.equal(store.files.size, 0);
  assert.equal((await list('alice')(kettle, KEY)).status, 404);
  assert.equal((await create({ list: 'alice', name: 'Another Alice', key: OTHER_KEY })).status, 201);
  assert.equal((await list()({ action: 'delete' }, 'secret')).status, 400);
});

test('pages: a list, a free name, a reserved name, and capitals', async () => {
  const { create, list, page } = site();
  await create({ list: 'alice', name: 'Alice <b>&', key: KEY });
  await list('alice')({ ...kettle, name: '</script><script>alert(1)</script> {{TITLE}}' }, KEY);
  const alice = await page('/alice');
  assert.equal(alice.status, 200);
  assert.match(alice.html, /<title>Alice &#60;b&#62;&#38;&#39;s wishlist<\/title>/);
  assert.equal(alice.html.match(/<script/g).length, 2, 'an item cannot open a script tag');
  const boot = JSON.parse(alice.html.match(/id="boot">(.*?)<\/script>/)[1]);
  assert.equal(boot.data.items[0].name, '</script><script>alert(1)</script> {{TITLE}}');
  assert.equal(boot.data.owner, false);

  assert.equal((await page('/api/page?list=alice')).status, 200);
  assert.equal((await page('/benny?list=alice')).html.includes("Benny&#39;s wishlist"), true, 'the path decides');
  assert.deepEqual([(await page('/Alice?add=x')).status, (await page('/Alice?add=x')).location], [308, '/alice?add=x']);

  const free = await page('/carol');
  assert.equal(free.status, 404);
  assert.match(free.html, /href="\/\?list=carol"/);
  assert.match((await page('/admin')).html, /href="\/"/);
  const odd = await page('/%3Cimg%20src=x%3E');
  assert.equal(odd.status, 404);
  assert.ok(!odd.html.includes('<img'));
  assert.equal((await page('/%E0%A4%A')).status, 404);
});

test('pages: storage trouble is not reported as a missing list', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const pages = createPageHandler({ store: { load: async () => { throw new Error('down'); } } });
    const res = await pages(new Request('https://api.example/alice'));
    assert.equal(res.status, 503);
    assert.match(await res.text(), /"data":null/);
  } finally {
    console.error = quiet;
  }
});

test('the folder store refuses stale writes and double creation', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'wishlist-'));
  try {
    const store = fileStore(folder);
    assert.deepEqual(await store.load('alice'), { state: null, etag: null });
    await store.save('alice', { items: [] }, null);
    await assert.rejects(store.save('alice', { items: [] }, null), Taken);
    const { etag } = await store.load('alice');
    await store.save('alice', { items: [1] }, etag);
    await assert.rejects(store.save('alice', { items: [2] }, etag), Conflict);
    await store.remove('alice');
    await assert.rejects(store.save('alice', { items: [3] }, etag), Conflict, 'a deleted list does not come back');
  } finally {
    await rm(folder, { recursive: true });
  }
});

/** Vercel Blob as it really answers: past about 1,000 bytes a read is compressed and its tag gets a W/ in front. */
function fakeBlob(t) {
  const files = new Map();
  const tag = (raw) => `"${createHash('md5').update(raw).digest('hex')}"`;
  const agent = new MockAgent();
  agent.disableNetConnect();
  agent
    .get('https://store1.private.blob.vercel-storage.com')
    .intercept({ path: () => true, method: 'GET' })
    .reply(({ path }) => {
      const raw = files.get(path.slice(1).split('?')[0]);
      if (raw === undefined) return { statusCode: 404, data: '' };
      const etag = raw.length < 1000 ? tag(raw) : `W/${tag(raw)}`;
      return { statusCode: 200, data: raw, responseOptions: { headers: { 'content-type': 'application/json', etag } } };
    })
    .persist();
  agent
    .get('https://vercel.com')
    .intercept({ path: (path) => path.startsWith('/api/blob'), method: 'PUT' })
    .reply(({ path, headers, body }) => {
      const name = new URL(path, 'https://vercel.com').searchParams.get('pathname');
      const sent = new Headers(headers);
      const refuse = (statusCode, code, message) => ({ statusCode, data: { error: { code, message } } });
      const there = files.get(name);
      if (sent.has('x-if-match')) {
        if (there === undefined || sent.get('x-if-match') !== tag(there)) return refuse(412, 'precondition_failed', 'ETag mismatch.');
      } else if (there !== undefined) return refuse(400, 'bad_request', 'This blob already exists.');
      files.set(name, String(body));
      return { statusCode: 200, data: { pathname: name, etag: tag(String(body)) } };
    })
    .persist();

  // Without a VERCEL_OIDC_TOKEN the SDK goes looking for the developer's own Vercel login, and when it can't renew
  // that one (nothing gets past the agent above) it erases it. So give it one that looks valid.
  const env = {
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_store1_secret',
    BLOB_STORE_ID: undefined,
    VERCEL_OIDC_TOKEN: `x.${Buffer.from(JSON.stringify({ exp: 99999999999 })).toString('base64url')}.x`,
  };
  const setEnv = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  const dispatcher = getGlobalDispatcher();
  setGlobalDispatcher(agent);
  setEnv(env);
  t.after(async () => {
    setGlobalDispatcher(dispatcher);
    setEnv(before);
    await agent.close();
  });
}

test('a list can still be changed once it is long enough for storage to compress it', async (t) => {
  fakeBlob(t);
  const call = client(createHandler({ store: blobStore, ownerKey: 'secret', topic: '', notify: async () => {} }));
  let last;
  for (let n = 1; n <= 8; n++) {
    last = await call({ action: 'add', name: `Thing ${n}`, url: `https://shop.example/${'x'.repeat(150)}/${n}` }, 'secret');
    assert.equal(last.status, 200, `adding thing ${n}`);
  }
  assert.equal((await call({ action: 'request', id: last.id, by: 'Ana' })).status, 200, 'visitors can still leave a note');

  const { state, etag } = await blobStore.load('benny');
  assert.equal(state.items.length, 8);
  await blobStore.save('benny', { ...state, items: state.items.slice(1) }, etag);
  await assert.rejects(blobStore.save('benny', state, etag), Conflict, 'a stale write is still refused');
});

// ---- the owner keys a browser holds ----

test('a browser never drops a key that may still work', async (t) => {
  let full = false;
  const box = Object.create({
    getItem: (name) => (Object.hasOwn(box, name) ? box[name] : null),
    removeItem: (name) => delete box[name],
    setItem(name, value) {
      if (full && value.length > 5) throw new Error('full');
      box[name] = String(value);
    },
  });
  globalThis.localStorage = box;
  t.after(() => delete globalThis.localStorage);
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  box['wishlist:key'] = '"first"';
  const { ownLists } = await import('../site/common.js');
  const { Keys } = await import('../site/keys.js');
  const held = (keys) => keys.all.map((entry) => entry.key).join();

  assert.equal(held(new Keys('benny')), 'first', 'the key from the one-list days moves over');
  assert.equal('wishlist:key' in box, false);

  const [a, b] = [new Keys('alice'), new Keys('alice')]; // two tabs
  a.add('K1');
  a.accept('K1');
  assert.equal(a.isKept('K1'), false);
  a.keep('K1');
  assert.equal(b.isKept('K1'), true, 'tabs share what is stored');
  assert.deepEqual(ownLists(), ['alice', 'benny']);

  a.add('N'); // sent to replace K1, answer lost
  b.refuse(['N']); // another tab asked before it arrived
  assert.equal(held(b), 'K1,N', 'N may still be on its way');
  b.accept('K1'); // a late answer from before the change
  assert.equal(held(b), 'K1,N');
  a.accept('N');
  b.accept('K1'); // even later
  assert.equal(held(a), 'K1,N');
  a.refuse(['K1']);
  assert.equal(held(b), 'N', 'a key that used to work and is refused is gone');

  b.add('never-arrived');
  t.mock.timers.tick(11 * 60 * 1000);
  b.accept('N');
  assert.equal(held(b), 'N', 'after ten minutes nothing is on its way anymore');

  full = true;
  a.add('N2');
  assert.equal(a.stored, false, 'full storage is noticed');
  assert.equal(held(a), 'N,N2', 'and the page goes on with its own copy');
});
