import { $, canStore, h, keyIn, newKey, request, saved } from './common.js';
import { Keys } from './keys.js';

// The server puts the list's name, and what a visitor may see of it, into the page.
const { list: LIST, data: BOOT } = JSON.parse($('boot').textContent);
const HOST = location.host.replace(/^www\./, '');
const KEEP_NOTES_MS = 60 * 24 * 60 * 60 * 1000;
const ITEM_FIELDS = ['url', 'name', 'variant', 'price', 'note', 'image'];

// Every list is on the same site, so whatever this browser remembers is stored per list.
const mine = {
  get: (what) => saved.get(`${LIST}:${what}`),
  set: (what, value) => saved.set(`${LIST}:${what}`, value),
};

const keys = new Keys(LIST); // only has any on the owner's devices
let key = null; // the one the server last accepted
let offered = null; // { keys, isNew } from the address or the key box, until the server has said yes or no
let notes = readNotes([]); // notes this visitor sent
let data = null; // { asOf, owner, list: { name, intro, site }, items, bought, alerts, canDelete }
const ui = {
  panel: null, // 'add' or 'settings'
  ask: null, // item whose "I got this" form is open
  asked: false, // it opened by itself after a visit to the shop
  visited: null,
  edit: null,
  sure: null, // the button waiting for a second press
  sureSince: 0,
  focus: null, // where the keyboard should go when the focused thing disappears
  keyBox: false,
  keepClosed: false, // the "save your link" box was closed, for a browser that can't remember that
};
const alreadyAsked = new Set();
let prefill = null;

const button = (label, onclick, props) => h('button', { type: 'button', className: 'btn', onclick, ...props }, label);
const textButton = (label, onclick, props) => button(label, onclick, { className: 'text-btn', ...props });

/** A button that asks once more before it does something that can't be undone. */
function sureButton(id, label, sureLabel, run, props) {
  if (ui.sure === id) {
    return button(
      sureLabel,
      () => {
        if (Date.now() - ui.sureSince < 600) return; // the second half of a double-click
        ui.sure = null;
        run();
      },
      { 'data-at': id, ...props },
    );
  }
  return button(
    label,
    () => {
      const since = Date.now();
      Object.assign(ui, { sure: id, sureSince: since });
      render();
      setTimeout(() => {
        if (ui.sure !== id || ui.sureSince !== since) return;
        ui.sure = null;
        render();
      }, 8000);
    },
    { 'data-at': id, ...props },
  );
}

function field(label, name, value, { wide = false, ...props } = {}) {
  const input = h('input', { type: 'text', name, defaultValue: value || '', autocomplete: 'off', ...props });
  return h('label', { className: wide ? 'wide' : '' }, label, input);
}

/** A link to copy, shown in full so it can also be copied by hand. */
function copyRow(value, label, name) {
  const input = h('input', { type: 'text', value, readOnly: true, 'aria-label': name, onfocus: () => input.select() });
  const copy = button(label, async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      input.select();
      document.execCommand('copy');
    }
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = label), 2000);
  });
  return h('div', { className: 'copy' }, input, copy);
}

// Forms are kept between redraws, and while another one is open, so nobody loses what they typed. One that
// nobody has typed in is made again, so it shows what the list says now.
const forms = new Map();
function keepForm(id, build) {
  const old = forms.get(id);
  const untouched = old && [...old.querySelectorAll('input')].every((input) => input.value === input.defaultValue);
  if (!old || (untouched && !old.contains(document.activeElement))) forms.set(id, build());
  return forms.get(id);
}

const day = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const safeLink = (url) => (/^https?:\/\//i.test(url) ? url : '#');
function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'the shop';
  }
}

let flashTimer;
function flash(message, kind) {
  clearTimeout(flashTimer);
  $('flash').textContent = message || '';
  $('flash').className = kind || '';
  if (message) flashTimer = setTimeout(() => flash(''), 8000);
}
$('flash').addEventListener('click', () => flash(''));

// With a phone's keyboard open, only part of the page is in view. Keep messages inside that part.
const inView = window.visualViewport;
const placeFlash = () => ($('flash').style.top = `${inView.offsetTop + 12}px`);
inView?.addEventListener('scroll', placeFlash);
inView?.addEventListener('resize', placeFlash);

const call = (body, { query = '', as = key, signal } = {}) =>
  request(`/api/wishlist?list=${LIST}${query}`, { body, signal, headers: as ? { authorization: `Bearer ${as}` } : {} });

/** asOf is when the list was asked for: whatever happened before then is in it. */
const adopt = (res, asOf) => {
  data = { asOf, owner: !!res.owner, list: res.list, items: res.items || [], bought: res.bought || [], alerts: res.alerts || '', canDelete: !!res.canDelete };
};

/** Takes keys out of the address, unless this browser has nowhere else to keep them. */
function tidyAddress() {
  if (offered) return; // still being checked
  const hash = keys.stored || !keys.all.length ? '' : `#owner=${keys.all.map((entry) => entry.key).join('&or=')}`;
  history.replaceState(null, '', location.pathname + location.search + hash);
}

/** Notes this visitor sent, as stored now: another tab may have sent one since this page loaded. */
function readNotes(fallback) {
  return (canStore ? mine.get('notes') || [] : fallback).filter((n) => Date.now() - n.at < KEEP_NOTES_MS);
}

function changeNotes(change) {
  notes = change(readNotes(notes));
  mine.set('notes', notes.length ? notes : null);
}

// ---------- talking to the server ----------
//
// A page has one request on its way at a time, so answers can't overtake each other: a change stops a refresh,
// and a refresh waits for a change. (Looking up a shop page is separate, because it touches nothing here.)

let reading = null; // the refresh under way, as an AbortController
let saving = null; // the change under way, as a promise

/** Asks for the list with each key this browser has until one works, see keys.js. Throws when stopped. */
async function refresh(signal) {
  const link = offered;
  const refused = [];
  const next = () => [...(link?.keys ?? []), ...keys.all.map((entry) => entry.key)].find((one) => !refused.includes(one));
  let one = next();
  let asOf;
  let res;
  while (!res) {
    asOf = Date.now();
    try {
      res = await call(null, { as: one ?? null, signal });
    } catch (err) {
      if (err.status !== 401 || !one) throw err;
      refused.push(one);
      one = next();
    }
    signal?.throwIfAborted();
  }

  const before = key;
  const lost = !one && keys.all.some((entry) => entry.ok && refused.includes(entry.key));
  keys.refuse(refused);
  key = one ?? null;
  // Keys that came from the address may include a new one that is still on its way. Nothing else remembers it.
  if (key && link && !keys.stored) link.keys.filter((other) => !refused.includes(other)).forEach((other) => keys.add(other));
  if (key) keys.accept(key, { kept: Boolean(link?.keys.includes(key)) && !link.isNew });
  if (offered === link) offered = null; // else another link was opened meanwhile
  if (link || !keys.stored) tidyAddress();
  notes = readNotes(notes);
  adopt(res, asOf);

  if (link && !link.keys.includes(key)) flash(`That owner link doesn't work anymore.${key ? ' You can still edit with the one saved here.' : ''}`, 'bad');
  else if (lost) flash("This device's owner link doesn't work anymore.", 'bad');
  else if (before && key && key !== before) flash('Your list has a new private link.', 'good');
}

async function load({ quiet = false } = {}) {
  reading?.abort();
  const { signal } = (reading = new AbortController());
  while (saving) await saving;
  if (signal.aborted) return;
  try {
    await refresh(signal);
  } catch (err) {
    if (signal.aborted) return;
    if (err.noList) return location.reload(); // deleted meanwhile: the server has a page for that
    if (key && !keys.all.length) return location.reload(); // another tab left owner mode
    if (!data) {
      $('list').replaceChildren(h('li', { className: 'empty' }, "Couldn't load the list. ", button('Try again', () => load())));
      return;
    }
    if (!quiet) flash(err.message, 'bad');
  }
  render();
}

/** Runs one change at a time. Says so when a button is pressed while the last one is still on its way. */
async function busy(run) {
  if (saving) return flash('Still saving the last change. Try again in a moment.');
  reading?.abort();
  document.body.classList.add('busy');
  const slow = setTimeout(() => flash('Saving…'), 700);
  saving = run().catch((err) => {
    console.error(err);
    flash('Something went wrong. Reload the page and try again.', 'bad');
  });
  await saving;
  saving = null;
  clearTimeout(slow);
  if ($('flash').textContent === 'Saving…') flash('');
  document.body.classList.remove('busy');
  if (offered) load(); // a link was opened meanwhile, or its check was stopped
}

/** Sends a change. If the private link was replaced elsewhere, finds the new key and sends it once more. */
async function send(body) {
  const used = key;
  const asOf = Date.now();
  try {
    const res = await call(body);
    if (!res.gone) adopt(res, asOf);
    return res;
  } catch (err) {
    if (err.status === 401) await refresh().catch(() => {});
    if (err.status !== 401 || !key || key === used || body.action === 'rekey') throw err;
    const again = Date.now();
    const res = await call(body);
    if (!res.gone) adopt(res, again);
    return res;
  }
}

/** Reloads after a change was refused because the list looks different by now. */
const catchUp = (err) => ([404, 409].includes(err.status) ? refresh().catch((e) => e.noList && location.reload()) : null);

/** Runs one owner change, then redraws from whatever the server says the list is now. */
const act = (body, onDone) =>
  busy(async () => {
    try {
      const res = await send(body);
      onDone?.(res);
    } catch (err) {
      await catchUp(err);
      flash(err.message, 'bad');
    }
    render();
  });

// ---------- one row ----------

const shopLink = (item, props, ...kids) =>
  h('a', { href: safeLink(item.url), target: '_blank', rel: 'noopener nofollow', onclick: () => visit(item), ...props }, ...kids);

function picture(item) {
  const blank = () => shopLink(item, { className: 'pic none', tabIndex: -1, 'aria-hidden': 'true' }, Array.from(item.name.trim())[0].toUpperCase());
  if (!/^https?:\/\//i.test(item.image || '')) return blank();
  const link = shopLink(
    item,
    { className: 'pic', tabIndex: -1, 'aria-hidden': 'true' },
    // no-referrer: shops' image servers often refuse requests that come from another site
    h('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', onerror: () => link.replaceWith(blank()), src: item.image }),
  );
  return link;
}

function visit(item) {
  if (!data.owner) ui.visited = item.id;
}

function row(item, index) {
  return h(
    'li',
    { className: 'item', id: `item-${item.id}` },
    picture(item),
    h(
      'div',
      null,
      h('div', { className: 'head' }, h('h2', { className: 'name' }, shopLink(item, null, item.name)), item.price && h('span', { className: 'price' }, item.price)),
      item.variant && h('p', { className: 'variant' }, h('span', { className: 'label' }, 'Which one'), item.variant),
      item.note && h('p', { className: 'note' }, item.note),
      data.owner ? ownerSide(item, index) : visitorSide(item),
    ),
  );
}

// ---------- visitors ----------

function visitorSide(item) {
  const who = data.list.name;
  const myNote = notes.find((n) => n.id === item.id);
  const view = shopLink(item, { className: 'btn primary' }, `View at ${hostOf(item.url)} ↗`);
  if (myNote) {
    return [
      h('p', { className: 'flag-line' }, `You told ${who} you got this. It comes off the list once ${who} has seen your note.`),
      h('p', { className: 'actions' }, view, button('Take it back', () => takeBack(myNote))),
    ];
  }
  return [
    item.pending && h('p', { className: 'flag-line' }, h('span', { className: 'flag' }, 'Maybe taken'), ` Someone says they got this. ${who} is checking.`),
    ui.ask === item.id
      ? keepForm(`ask:${item.id}`, () => noteForm(item))
      : h(
          'p',
          { className: 'actions' },
          view,
          button('I got this', () => {
            openAsk(item.id, false);
            render();
            $(`item-${item.id}`).querySelector('input')?.focus();
          }, { 'data-at': `ask:${item.id}` }),
        ),
  ];
}

function openAsk(id, asked) {
  ui.ask = id;
  ui.asked = asked;
}

function closeAsk(id) {
  forms.delete(`ask:${id}`);
  if (ui.ask === id) openAsk(null, false);
  ui.focus = `ask:${id}`;
}

function noteForm(item) {
  const who = data.list.name;
  const form = h(
    'form',
    {
      className: 'panel',
      onsubmit: (event) => {
        event.preventDefault();
        sendNote(item, form);
      },
    },
    h(
      'p',
      null,
      ui.asked ? h('strong', null, 'Did you get it? ') : '',
      `${who} gets your note and takes it off the list, so nobody else buys the same thing.`,
      item.variant ? ` ${who} asked for: ${item.variant}.` : '',
    ),
    h(
      'div',
      { className: 'fields' },
      field('Your name', 'by', saved.get('by') || '', { maxLength: 80, required: true, autocomplete: 'name' }),
      field(`A note for ${who} (optional)`, 'note', '', { maxLength: 500 }),
    ),
    h(
      'p',
      { className: 'actions' },
      h('button', { type: 'submit', className: 'btn primary' }, `Tell ${who}`),
      button('Not yet', () => {
        closeAsk(item.id);
        render();
      }),
    ),
  );
  return form;
}

const sendNote = (item, form) =>
  busy(async () => {
    const by = form.elements.by.value.trim();
    try {
      const { token } = await send({ action: 'request', id: item.id, by, note: form.elements.note.value });
      saved.set('by', by);
      changeNotes((all) => [...all.filter((n) => n.id !== item.id), { id: item.id, name: item.name, token, at: Date.now() }]);
      closeAsk(item.id);
      flash(`Thank you! ${data.list.name} has your note about “${item.name}”.`, 'good');
    } catch (err) {
      if (err.status === 404 || err.status === 409) closeAsk(item.id);
      await catchUp(err);
      flash(err.message, 'bad');
    }
    render();
  });

const takeBack = (entry) =>
  busy(async () => {
    const forget = () => changeNotes((all) => all.filter((n) => n.token !== entry.token));
    try {
      await send({ action: 'withdraw', id: entry.id, token: entry.token });
      forget();
      flash(`Taken back. “${entry.name}” is open again.`, 'good');
    } catch (err) {
      if (err.status === 404) forget();
      await catchUp(err);
      flash(err.message, 'bad');
    }
    render();
  });

// ---------- owner: items ----------

function ownerSide(item, index) {
  if (ui.edit === item.id) return keepForm(`edit:${item.id}`, () => editForm(item));
  const last = index === data.items.length - 1;
  return [
    item.pending && h('p', { className: 'flag-line' }, h('span', { className: 'flag' }, `${item.requests.length} waiting`), ' See the notes at the top.'),
    h(
      'p',
      { className: 'tools' },
      textButton('edit', () => {
        ui.edit = item.id;
        render();
        $(`item-${item.id}`).querySelector('input[name="name"]')?.focus();
      }, { 'data-at': `edit:${item.id}` }),
      textButton('move up', () => act({ action: 'move', id: item.id, dir: 'up' }), { disabled: index === 0 }),
      textButton('move down', () => act({ action: 'move', id: item.id, dir: 'down' }), { disabled: last }),
      textButton('mark as bought', () => act({ action: 'approve', id: item.id }, () => flash(`“${item.name}” is off the list.`, 'good'))),
      sureButton(`remove:${item.id}`, 'remove', 'really remove?', () => act({ action: 'remove', id: item.id }, () => flash(`Removed “${item.name}”.`, 'good')), {
        className: 'text-btn',
      }),
    ),
  ];
}

function closeEdit(id) {
  forms.delete(`edit:${id}`);
  if (ui.edit === id) ui.edit = null;
  ui.focus = `edit:${id}`;
}

function itemFields(item) {
  return h(
    'div',
    { className: 'fields' },
    field('Link to buy it', 'url', item?.url, { wide: true, required: true, inputMode: 'url', autocapitalize: 'off', placeholder: 'https://' }),
    field('Name', 'name', item?.name, { wide: true, required: true, maxLength: 200 }),
    field('Which one (size, color, model)', 'variant', item?.variant, { maxLength: 200, placeholder: 'e.g. Black, 256 GB' }),
    field('Price', 'price', item?.price, { maxLength: 40, placeholder: '$' }),
    field('Note', 'note', item?.note, { wide: true, maxLength: 500, placeholder: 'anything a buyer should know' }),
    field('Picture link', 'image', item?.image, { wide: true, inputMode: 'url', autocapitalize: 'off', placeholder: 'https://…jpg (filled in for you when the shop allows it)' }),
  );
}

const read = (form, names = ITEM_FIELDS) => Object.fromEntries(names.map((name) => [name, form.elements[name].value]));

function editForm(item) {
  const form = h(
    'form',
    {
      className: 'panel',
      onsubmit: (event) => {
        event.preventDefault();
        act({ action: 'update', id: item.id, ...read(form) }, () => {
          closeEdit(item.id);
          flash('Saved.', 'good');
        });
      },
    },
    itemFields(item),
    h(
      'p',
      { className: 'actions' },
      h('button', { type: 'submit', className: 'btn primary' }, 'Save'),
      button('Cancel', () => {
        closeEdit(item.id);
        render();
      }),
    ),
  );
  return form;
}

function addForm() {
  const hint = h('span', { className: 'hint', role: 'status' });
  const form = h(
    'form',
    {
      className: 'panel box',
      id: 'add',
      onsubmit: (event) => {
        event.preventDefault();
        act({ action: 'add', ...read(form) }, () => {
          closePanel('add');
          flash('Added.', 'good');
        });
      },
    },
    h('h2', null, 'Add something'),
    itemFields(null),
    h(
      'p',
      { className: 'actions' },
      h('button', { type: 'submit', className: 'btn primary' }, 'Add to list'),
      button('Cancel', () => {
        closePanel('add');
        render();
      }),
      hint,
    ),
  );

  // Paste a link and the name, picture and price fill themselves in when the shop allows it.
  const { url } = form.elements;
  let looking = '';
  let filled = {}; // what an earlier link filled in, which a new link may replace
  const isOpen = (name) => [undefined, '', filled[name]].includes(form.elements[name].value.trim());
  const lookUp = async () => {
    const link = url.value.trim();
    const blanks = ['name', 'image', 'price'].filter(isOpen);
    if (!link || link === looking || !blanks.length || !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(link)) return;
    looking = link;
    hint.textContent = 'Reading the page…';
    const page = await call(null, { query: `&lookup=${encodeURIComponent(link)}` }).catch(() => ({}));
    if (looking !== link) return; // a newer link is being read
    if (!page.title) looking = ''; // so that trying the same link again works
    if (url.value.trim() !== link) {
      looking = '';
      hint.textContent = '';
      return;
    }
    const found = { name: page.title, image: page.image, price: page.price };
    for (const name of blanks.filter(isOpen)) form.elements[name].value = found[name] || '';
    filled = found;
    hint.textContent = page.title ? 'Filled in what the page says. Check it, and add which one you want.' : "Couldn't read that page, so fill it in by hand.";
  };
  url.addEventListener('change', lookUp);
  url.addEventListener('paste', () => setTimeout(lookUp, 0));
  return form;
}

// ---------- owner: the list itself ----------

const ownerLink = () => `${location.origin}/${LIST}#owner=${key}`;

function closePanel(name) {
  forms.delete(name);
  if (ui.panel === name) ui.panel = null;
  ui.focus = `bar:${name}`;
}

function openPanel(name) {
  ui.panel = ui.panel === name ? null : name;
  render();
  $('panel').querySelector('input')?.focus();
}

function renderBar() {
  if (!data.owner) return $('bar').replaceChildren();
  $('bar').replaceChildren(
    h(
      'div',
      { className: 'bar' },
      button('+ Add something', () => openPanel('add'), { className: 'btn primary', 'data-at': 'bar:add', 'aria-expanded': String(ui.panel === 'add') }),
      button('Settings', () => openPanel('settings'), { 'data-at': 'bar:settings', 'aria-expanded': String(ui.panel === 'settings') }),
      h('div', { className: 'share' }, copyRow(`${HOST}/${LIST}`, 'Copy link', 'Link to share')),
    ),
  );
}

function renderPanel() {
  if (!data.owner) ui.panel = null;
  if (prefill && data.owner) {
    ui.panel = 'add';
    const form = keepForm('add', addForm);
    for (const name of ITEM_FIELDS) form.elements[name].value = prefill[name] || '';
    prefill = null;
    setTimeout(() => form.elements[form.elements.variant.value ? 'note' : 'variant'].focus(), 0);
  }
  $('panel').replaceChildren(...(ui.panel === 'add' ? [keepForm('add', addForm)] : ui.panel === 'settings' ? [settings()] : []));
}

function settings() {
  return h('section', { className: 'panel box' }, keepForm('settings', settingsForm), alertsPart(), linkPart(), data.canDelete && deletePart());
}

function settingsForm() {
  const { name, intro, site } = data.list;
  const form = h(
    'form',
    {
      onsubmit: (event) => {
        event.preventDefault();
        act({ action: 'settings', ...read(form, ['name', 'intro', 'site']) }, () => {
          closePanel('settings');
          flash('Saved.', 'good');
        });
      },
    },
    h('h2', null, 'Settings'),
    h(
      'div',
      { className: 'fields' },
      field('Your name', 'name', name, { required: true, maxLength: 40 }),
      field('Your website (optional)', 'site', site, { inputMode: 'url', autocapitalize: 'off', placeholder: 'https://' }),
      field('Text at the top', 'intro', intro, { wide: true, maxLength: 300 }),
    ),
    h(
      'p',
      { className: 'actions' },
      h('button', { type: 'submit', className: 'btn primary' }, 'Save'),
      button('Close', () => {
        closePanel('settings');
        render();
      }),
    ),
  );
  return form;
}

function alertsPart() {
  return h(
    'div',
    { className: 'part' },
    h('h3', null, 'Phone alerts'),
    data.alerts
      ? [
          h('p', null, 'On. To get them, install the free ', h('a', { href: 'https://ntfy.sh', target: '_blank', rel: 'noopener' }, 'ntfy'), ' app and subscribe to this topic:'),
          copyRow(data.alerts, 'Copy', 'Alert topic'),
          h('p', { className: 'actions' }, button('Turn off', () => act({ action: 'alerts', on: false }, () => flash('Phone alerts are off.', 'good')))),
        ]
      : [
          h('p', null, 'Get a message on your phone when someone says they got you something.'),
          h('p', null, button('Turn on', () => act({ action: 'alerts', on: true }, () => flash('Phone alerts are on. Subscribe to the topic to get them.', 'good')))),
        ],
  );
}

function linkPart() {
  return h(
    'div',
    { className: 'part' },
    h('h3', null, 'Your private link'),
    h('p', null, 'It opens this list in owner mode on any device. Anyone who has it can change your list.'),
    copyRow(ownerLink(), 'Copy', 'Your private link'),
    h('p', { className: 'actions' }, sureButton('rekey', 'Someone else has it: make a new one', 'Yes, stop the old link working', newLink)),
  );
}

const newLink = () =>
  busy(async () => {
    const used = key;
    const next = newKey();
    keys.add(next);
    tidyAddress();
    try {
      await send({ action: 'rekey', key: next });
      keys.refuse([used]);
      keys.accept(next);
      key = next;
    } catch (err) {
      flash(err.message, 'bad');
    }
    tidyAddress();
    // Also when it was an earlier try that had worked, and only its answer got lost.
    if (key && key !== used) {
      ui.keepClosed = false;
      closePanel('settings');
      flash(`The old private link no longer works. Save the new one.${data.alerts ? ' Your phone alerts have a new topic too: subscribe to it in Settings.' : ''}`, 'good');
    }
    render();
  });

/** Before this device forgets its keys, makes sure the owner has seen the one that works. */
const leave = () =>
  busy(async () => {
    offered = null;
    tidyAddress();
    const used = key;
    if (keys.all.length > 1 || !keys.has(key)) {
      try {
        await refresh();
      } catch {
        flash("Couldn't check your private link, so you are still in owner mode. Try again when you are online.", 'bad');
        return render();
      }
      if (key !== used) {
        if (key) flash('Your list has a new private link. Save it before you leave.', 'bad');
        return render();
      }
    }
    keys.clear();
    key = null;
    tidyAddress();
    Object.assign(ui, { edit: null, panel: null });
    forms.clear();
    try {
      await refresh();
    } catch {
      return location.reload(); // offline: never leave the owner's view on screen
    }
    render();
  });

function deletePart() {
  return h(
    'div',
    { className: 'part' },
    h('h3', null, 'Delete this wishlist'),
    h('p', null, `Everything on it is erased for good, and ${HOST}/${LIST} is free for someone else to take.`),
    h(
      'p',
      null,
      sureButton(
        'delete',
        'Delete',
        'Yes, delete everything',
        () =>
          act({ action: 'delete' }, () => {
            keys.forget(key);
            mine.set('notes', null);
            location.replace('/');
          }),
        { className: 'btn danger' },
      ),
    ),
  );
}

/** Shown until the owner says they kept their link, because nobody can get it back for them. */
function renderKeep() {
  const seen = keys.stored ? keys.isKept(key) : ui.keepClosed;
  if (!data.owner || seen || !keys.has(key)) return $('keep').replaceChildren();
  $('keep').replaceChildren(
    h(
      'section',
      { className: 'panel box keep' },
      h('h2', null, 'Save your private link'),
      h(
        'p',
        null,
        keys.stored
          ? 'It is the only way to change this list from another device, or if this browser forgets you. Nobody can recover it for you, so send it to yourself now.'
          : "This browser won't remember you, so you need this link every time you want to change your list. Nobody can recover it for you.",
      ),
      copyRow(ownerLink(), 'Copy', 'Your private link'),
      h(
        'p',
        { className: 'actions' },
        button('I saved it', () => {
          keys.keep(key);
          ui.keepClosed = true;
          ui.focus = 'bar:add';
          render();
        }),
      ),
    ),
  );
}

function renderInbox() {
  const waiting = data.owner ? data.items.flatMap((item) => item.requests.map((note) => ({ item, note }))) : [];
  if (!waiting.length) return $('inbox').replaceChildren();
  waiting.sort((a, b) => a.note.at.localeCompare(b.note.at));
  $('inbox').replaceChildren(
    h(
      'section',
      { className: 'inbox' },
      h('h2', null, waiting.length === 1 ? '1 note waiting for you' : `${waiting.length} notes waiting for you`),
      waiting.map(({ item, note }) =>
        h(
          'div',
          { className: 'entry' },
          h('p', null, h('strong', null, note.by), ' says they got ', h('strong', null, item.name), h('span', { className: 'quiet' }, ` · ${day(note.at)}`)),
          note.note && h('blockquote', null, note.note),
          h(
            'p',
            { className: 'actions' },
            button('Yes, take it off the list', () => act({ action: 'approve', id: item.id, request: note.id }, () => flash(`“${item.name}” is off the list.`, 'good')), { className: 'btn primary' }),
            button('No, keep it listed', () => act({ action: 'dismiss', id: item.id, request: note.id }, () => flash('Note dismissed. The item stays on the list.', 'good'))),
          ),
        ),
      ),
    ),
  );
}

function renderBought() {
  const slot = $('bought');
  if (!data.owner || !data.bought.length) return slot.replaceChildren();
  const open = slot.querySelector('details')?.open;
  slot.replaceChildren(
    h(
      'details',
      { className: 'done', open },
      h('summary', null, `Bought for you (${data.bought.length})`),
      h(
        'ul',
        null,
        data.bought.map((item) =>
          h(
            'li',
            null,
            shopLink(item, null, item.name),
            item.bought.by ? ` from ${item.bought.by}` : '',
            item.bought.note ? `: “${item.bought.note}”` : '',
            h('span', { className: 'quiet' }, ` · ${day(item.bought.at)} · `),
            textButton('put back on the list', () => act({ action: 'restore', id: item.id }, () => flash(`“${item.name}” is back on the list.`, 'good'))),
          ),
        ),
      ),
    ),
  );
}

// Runs on a shop's product page: grabs the link, name, picture, price and the options that are selected,
// then opens the wishlist with them filled in. Shopify shops publish their variants; Amazon shows the
// chosen options next to each picker; everything else falls back to the page's meta tags.
function bookmarklet(page) {
  const code = `(()=>{const d=document,L=location,m=s=>d.querySelector(s)?.content||'',t=s=>d.querySelector(s)?.textContent.trim()||'',f=(n,c)=>n?(c&&c!=='USD'?n+' '+c:'$'+n):'';
let u=L.href,v='',p='';
const S=window.ShopifyAnalytics?.meta,V=S?.product?.variants||[],id=new URLSearchParams(L.search).get('variant')||S?.selectedVariantId||d.querySelector('form[action*="/cart/add"] [name=id]')?.value,sv=V.find(x=>x.id==id);
if(sv){p=f((sv.price/100).toFixed(2),S.currency);if(V.length>1){v=(sv.public_title||'').replace(/ \\/ /g,', ');const U=new URL(u);U.searchParams.set('variant',sv.id);u=U.href}}
if(!v)v=[...new Set([...d.querySelectorAll('.inline-twister-dim-title-value,[id^="variation_"] .selection,form[action*="/cart/add"] input[type=radio]:checked')].map(e=>(e.value||e.textContent).trim()).filter(x=>x&&!/^\\d+$/.test(x)))].join(', ');
if(!p)p=f(m('meta[property="product:price:amount"],meta[property="og:price:amount"]'),m('meta[property="product:price:currency"],meta[property="og:price:currency"]'))||t('#corePrice_feature_div .a-offscreen,.a-price .a-offscreen');
let i=m('meta[property="og:image:secure_url"]')||m('meta[property="og:image"]')||d.querySelector('#landingImage')?.src||'';try{i=i&&new URL(i,u).href}catch{i=''}
open(${JSON.stringify(page)}+'?'+new URLSearchParams({add:u,name:m('meta[property="og:title"]')||d.title,image:i,price:p,variant:v}))})()`;
  return `javascript:${encodeURIComponent(code.replace(/\n/g, ''))}`;
}

function renderFoot() {
  const parts = [];
  if (data?.owner) {
    parts.push(
      'Owner mode on this device · drag ',
      h('a', { className: 'bookmarklet', href: bookmarklet(`${location.origin}/${LIST}`), onclick: (event) => event.preventDefault(), title: 'Drag me to your bookmarks bar' }, '+ wishlist'),
      ' to your bookmarks bar, then click it on any product page (pick the size and color first) · ',
      sureButton('leave', 'leave owner mode', 'leave? you need your private link to come back', leave, { className: 'text-btn' }),
    );
  } else {
    parts.push(h('a', { href: '/' }, 'Make your own wishlist'));
    if (ui.keyBox) parts.push(' · ', keepForm('key', keyForm));
  }
  $('foot').replaceChildren(...parts);
}

function keyForm() {
  const form = h(
    'form',
    {
      onsubmit: (event) => {
        event.preventDefault();
        // The whole private link works too, but not the public one.
        const text = form.elements.key.value;
        const given = /[/.]/.test(text) && !/#(owner|new)=/.test(text) ? null : keyIn(text);
        if (!given) return flash("That doesn't look like a private link.", 'bad');
        offered = { keys: [given] };
        ui.keyBox = false;
        forms.delete('key');
        load();
      },
    },
    h('input', { type: 'password', name: 'key', placeholder: 'private link', required: true, autocomplete: 'off', 'aria-label': 'Your private link' }),
    h('button', { type: 'submit', className: 'btn' }, 'unlock'),
  );
  return form;
}

// ---------- drawing ----------

function renderTop() {
  const { name, intro, site } = data.list;
  document.title = $('title').textContent = `${name}'s wishlist`;
  $('intro').textContent = intro;
  $('intro').hidden = !intro;
  $('back').hidden = !site;
  $('back').replaceChildren(site ? h('a', { href: safeLink(site), rel: 'nofollow' }, `← ${hostOf(site)}`) : '');
}

function render() {
  const onList = (id) => data.items.some((item) => item.id === id);
  if (ui.ask && !onList(ui.ask)) openAsk(null, false);
  if (ui.edit && !onList(ui.edit)) ui.edit = null;
  // Once the owner has said yes or no to a note, this visitor's reminder of it goes too.
  const waiting = (n) => n.at >= data.asOf || data.items.some((item) => item.id === n.id && item.pending);
  if (notes.some((n) => !waiting(n))) changeNotes((all) => all.filter(waiting));

  // Redrawing replaces the focused element; remember what it was, and where in its row.
  const focused = document.activeElement;
  const at = ui.focus ?? focused?.dataset?.at;
  ui.focus = null;
  const home = focused?.closest('.item');
  const place = home && [...home.querySelectorAll('a, button, input')].indexOf(focused);
  const rowAt = home && [...$('list').children].indexOf(home);

  renderTop();
  renderKeep();
  renderInbox();
  renderBar();
  renderPanel();

  const count = data.items.length;
  $('count').textContent = count ? `${count} ${count === 1 ? 'thing' : 'things'}` : '';
  const empty = data.owner ? 'Nothing here yet. Add the first thing above.' : 'Nothing on the list right now. Check back later!';
  $('list').replaceChildren(...(count ? data.items.map(row) : [h('li', { className: 'empty' }, empty)]));

  renderBought();
  renderFoot();

  // Put the keyboard back: same button, else same place in the row, else the row, else the row that took its place.
  if (!focused || focused === document.body) return;
  const inRow = (el) => el?.querySelector('.btn, .text-btn:enabled');
  const samePlace = home && $(home.id)?.querySelectorAll('a, button, input')[place];
  const target =
    (focused.isConnected && focused) ||
    (at && document.querySelector(`[data-at="${at}"]`)) ||
    (home && ((samePlace?.disabled ? null : samePlace) ?? inRow($(home.id)) ?? inRow($('list').children[Math.min(rowAt, count - 1)]))) ||
    document.querySelector('[data-at="bar:add"]');
  target?.focus({ preventScroll: true });
}

// ---------- start ----------

function readAddress() {
  // …/alice#owner=KEY signs this device in, #new=KEY does so right after the list was made, and #owner asks.
  // load() tries the key, and takes it out of the address once the server has answered.
  // A browser that can't store anything has all its keys there, as #owner=KEY&or=KEY.
  const [, what, value = ''] = location.hash.match(/^#(owner|new)(?:=(.*))?$/) ?? [];
  if (what) {
    const given = value.split('&or=').map(keyIn).filter(Boolean);
    if (given.length) offered = { keys: given, isNew: what === 'new' };
    else {
      ui.keyBox = !data?.owner;
      history.replaceState(null, '', location.pathname + location.search);
    }
  }
  // …/alice?add=<link>&name=…&image=…&price=…&variant=… is what the bookmarklet opens.
  const params = new URLSearchParams(location.search);
  if (params.has('add')) {
    prefill = { url: params.get('add') };
    for (const name of ['name', 'image', 'price', 'variant']) prefill[name] = params.get(name) || '';
    history.replaceState(null, '', location.pathname + location.hash);
  }
}

async function start() {
  await load();
  if (ui.keyBox) $('foot').querySelector('input')?.focus();
}

window.addEventListener('hashchange', () => {
  readAddress();
  start();
});

// Coming back from a shop tab: refresh, and ask once whether they bought the thing they opened.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !data) return;
  const id = ui.visited;
  ui.visited = null;
  if (id && !ui.ask && !alreadyAsked.has(id) && !notes.some((n) => n.id === id)) {
    alreadyAsked.add(id);
    openAsk(id, true);
  }
  load({ quiet: true });
});

// Another tab signed in, got a new private link, left owner mode or sent a note.
window.addEventListener('storage', (event) => {
  if (event.key === `wishlist:${LIST}:keys` || event.key === `wishlist:${LIST}:notes`) load({ quiet: true });
});

readAddress();
if (BOOT && !offered && !keys.all.length && !ui.keyBox) {
  adopt(BOOT, performance.timeOrigin);
  render();
} else {
  await start();
}
if (prefill && data && !data.owner) {
  prefill = null;
  flash('Open your private link on this device first, then add it again.', 'bad');
}
