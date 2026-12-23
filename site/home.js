import { $, h, keyIn, newKey, ownLists, request } from './common.js';
import { Keys } from './keys.js';

const form = $('create');
const { name, list } = form.elements;
const host = location.host.replace(/^www\./, '');
$('host').textContent = `${host}/`;

// Suggest a link from the name until the person types their own.
const suggest = (text) =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 30)
    .replace(/^-+|-+$/g, '');

const asked = new URLSearchParams(location.search).get('list');
let picked = Boolean(asked);
if (asked) list.value = suggest(asked);
const follow = () => {
  if (!picked) list.value = suggest(name.value);
};
name.addEventListener('input', follow);
follow(); // the browser may have kept a name from before a reload
list.addEventListener('input', () => {
  // Pasting the whole address is fine too.
  const text = list.value.replace(/^\s*(https?:\/\/)?[^/\s]*\.[^/\s]*\//i, '');
  const clean = text.toLowerCase().replace(/[\s_.]+/g, '-').replace(/[^a-z0-9-]/g, '').slice(0, 30);
  if (clean !== list.value) list.value = clean;
  picked = clean !== '';
});

// Each list's keys. A new key is stored before it is sent: if the answer gets lost, sending the same name again
// (even after a reload) uses the same key, and the server recognizes it.
const rings = new Map();
const keysOf = (one) => rings.get(one) ?? rings.set(one, new Keys(one)).get(one);

// A browser that can't store anything keeps that key in the address, as #alice=KEY.
const [, sentList, sentKey] = location.hash.match(/^#([a-z0-9-]+)=(.+)$/) ?? [];
if (sentList && keyIn(sentKey) && !keysOf(sentList).stored) keysOf(sentList).add(keyIn(sentKey));

let busy = false;
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  const submit = form.querySelector('button');
  submit.disabled = true;
  $('error').textContent = '';
  const wanted = list.value;
  const keys = keysOf(wanted);
  const key = keys.all.find((entry) => !entry.ok)?.key ?? newKey();
  try {
    keys.add(key);
    if (!keys.stored) history.replaceState(null, '', `${location.pathname}${location.search}#${wanted}=${key}`);
    const made = await request('/api/lists', {
      body: { name: name.value, list: wanted, key },
      busy: 'Too many new wishlists from here. Wait ten minutes and try again.',
    });
    keys.accept(key);
    location.assign(`/${made.list}#new=${key}`);
  } catch (err) {
    if (err.status === 409) keys.forget(key); // the name belongs to another key, so this one opens nothing
    $('error').textContent = err.message;
    submit.disabled = false;
    busy = false;
    if (err.status === 409 || err.status === 400) (name.value.trim() ? list : name).focus();
  }
});

// Coming back with the browser's back button can restore the page with its button still disabled.
window.addEventListener('pageshow', () => {
  busy = false;
  form.querySelector('button').disabled = false;
  showOwn();
});

/** Whether one of this browser's keys still opens the list. When the server can't be reached, assume so. */
async function isOwn(one) {
  for (const { key } of keysOf(one).all) {
    try {
      await request(`/api/wishlist?list=${one}`, { headers: { authorization: `Bearer ${key}` } });
      return true;
    } catch (err) {
      if (err.noList) return false;
      if (err.status !== 401) return true;
    }
  }
  return false;
}

async function showOwn() {
  const names = ownLists();
  const works = await Promise.all(names.map(isOwn));
  const own = names.filter((_, i) => works[i]);
  $('yours').hidden = !own.length;
  $('yours').replaceChildren(
    own.length === 1 ? 'Your wishlist: ' : 'Your wishlists:',
    own.length === 1
      ? h('a', { href: `/${own[0]}` }, `${host}/${own[0]}`)
      : h('ul', null, own.map((one) => h('li', null, h('a', { href: `/${one}` }, `${host}/${one}`)))),
  );
}
