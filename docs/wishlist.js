(() => {
  'use strict';

  // The list is stored behind a small API. On localhost and on the API's own domain it is same-origin.
  const REMOTE_API = 'https://benny-wishlist.vercel.app/api/wishlist';
  const sameOrigin = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) || location.hostname.endsWith('.vercel.app');
  const API = sameOrigin ? '/api/wishlist' : REMOTE_API;
  const THANKS_FOR_MS = 30 * 24 * 60 * 60 * 1000;

  const saved = {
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
      } catch {
        // private windows: the page still works, it just forgets on reload
      }
    },
  };

  let key = saved.get('key'); // owner key, only on the owner's devices
  let mine = (saved.get('mine') || []).filter((m) => Date.now() - m.at < THANKS_FOR_MS); // what this visitor took off
  let data = null; // { owner, items, bought? }
  const ui = { claim: null, asked: null, visited: null, edit: null, removing: null, spoilers: false, keyBox: false, busy: false };
  const alreadyAsked = new Set();
  let prefill = null;

  const $ = (id) => document.getElementById(id);

  function h(tag, props, ...kids) {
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

  const button = (label, onclick, props) => h('button', { type: 'button', onclick, ...props }, label);

  function field(label, name, value, { wide = false, ...props } = {}) {
    const input = h('input', { type: 'text', name, value: value || '', autocomplete: 'off', ...props });
    return h('label', { className: wide ? 'wide' : '' }, label, input);
  }

  let flashTimer;
  function flash(message, kind) {
    clearTimeout(flashTimer);
    $('flash').textContent = message || '';
    $('flash').className = kind || '';
    if (message) flashTimer = setTimeout(() => flash(''), 7000);
  }

  async function call(body, query = '') {
    const headers = {};
    if (key) headers.authorization = `Bearer ${key}`;
    if (body) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(API + query, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw Object.assign(new Error("Couldn't reach the list. Check your connection and try again."), { status: 0 });
    }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(out.error || 'Something went wrong. Try again in a moment.'), { status: res.status });
    }
    return out;
  }

  const adopt = (res) => {
    data = { owner: !!res.owner, items: res.items || [], bought: res.bought || [] };
  };

  async function load({ quiet = false } = {}) {
    try {
      adopt(await call());
    } catch (err) {
      if (err.status === 401 && key) {
        setKey(null);
        flash(err.message, 'bad');
        return load({ quiet });
      }
      if (!data) {
        $('list').replaceChildren(
          h('li', { className: 'quiet' }, "Couldn't load the list. ", button('Try again', () => load())),
        );
        return;
      }
      if (!quiet) flash(err.message, 'bad');
    }
    render();
  }

  /** Runs one change, then redraws from whatever the server says the list is now. */
  async function act(body, onDone) {
    if (ui.busy) return;
    ui.busy = true;
    try {
      const res = await call(body);
      adopt(res);
      onDone?.(res);
    } catch (err) {
      flash(err.message, 'bad');
      if ([401, 404, 409].includes(err.status)) await load({ quiet: true });
    } finally {
      ui.busy = false;
    }
    render();
  }

  function setKey(value) {
    key = value || null;
    saved.set('key', key);
  }

  function setMine(next) {
    mine = next;
    saved.set('mine', mine.length ? mine : null);
  }

  // ---------- visitors ----------

  function itemLine(item) {
    const href = /^https?:\/\//i.test(item.url) ? item.url : '#';
    const link = h(
      'a',
      {
        href,
        target: '_blank',
        rel: 'noopener',
        onclick: () => {
          if (!data.owner) ui.visited = item.id;
        },
      },
      item.name,
    );
    return [link, item.note ? `, ${item.note}` : '', item.price ? [' ', h('span', { className: 'price' }, `(${item.price})`)] : '', ' '];
  }

  function claimForm(item) {
    const form = h(
      'form',
      {
        className: 'panel',
        onsubmit: (event) => {
          event.preventDefault();
          claim(item, form);
        },
      },
      h(
        'p',
        null,
        ui.asked === item.id ? h('strong', null, 'Did you get it? ') : '',
        'This takes it off the list so nobody else buys it. Your name and note are only for Benny.',
      ),
      h(
        'div',
        { className: 'fields' },
        field('Your name (optional)', 'by', '', { maxLength: 80, autocomplete: 'name' }),
        field('A note for Benny (optional)', 'note', '', { maxLength: 500 }),
      ),
      h('button', { type: 'submit', className: 'primary' }, 'Yes, take it off the list'),
      button('Not yet', () => {
        ui.claim = ui.asked = null;
        render();
      }),
    );
    return form;
  }

  async function claim(item, form) {
    if (ui.busy) return;
    ui.busy = true;
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((b) => (b.disabled = true));
    try {
      const res = await call({ action: 'claim', id: item.id, by: form.elements.by.value, note: form.elements.note.value });
      adopt(res);
      setMine([...mine, { id: item.id, name: item.name, undo: res.undo, at: Date.now() }]);
      ui.claim = ui.asked = null;
      flash(`Thank you! “${item.name}” is off the list.`, 'good');
      renderThanks();
      // Cross it out and let it slide away before the list redraws without it.
      const li = $(`item-${item.id}`);
      li.replaceChildren(item.name);
      li.style.maxHeight = `${li.offsetHeight}px`;
      li.classList.add('gone');
      setTimeout(render, 1000);
    } catch (err) {
      flash(err.message, 'bad');
      if (err.status === 404 || err.status === 409) {
        ui.claim = ui.asked = null;
        await load({ quiet: true });
      } else {
        buttons.forEach((b) => (b.disabled = false));
      }
    } finally {
      ui.busy = false;
    }
  }

  function undo(entry) {
    const forget = () => setMine(mine.filter((m) => m.id !== entry.id));
    if (ui.busy) return;
    ui.busy = true;
    call({ action: 'unclaim', id: entry.id, undo: entry.undo })
      .then((res) => {
        adopt(res);
        forget();
        flash(`“${entry.name}” is back on the list.`, 'good');
      })
      .catch((err) => {
        if (err.status === 403 || err.status === 404) forget();
        flash(err.message, 'bad');
      })
      .finally(() => {
        ui.busy = false;
        render();
      });
  }

  function renderThanks() {
    // Not in owner mode: that would spoil the surprise on the owner's own device.
    const shown = data?.owner ? [] : mine;
    $('thanks').replaceChildren(
      ...shown.map((entry) =>
        h('p', null, `You got “${entry.name}”. Thank you! `, button('Undo', () => undo(entry), { title: 'Put it back on the list' })),
      ),
    );
  }

  // ---------- owner ----------

  function ownerButtons(item, index, count) {
    return [
      button('edit', () => {
        ui.edit = item.id;
        render();
        $(`item-${item.id}`).querySelector('input[name="name"]')?.focus();
      }),
      button('↑', () => act({ action: 'move', id: item.id, dir: 'up' }), { disabled: index === 0, 'aria-label': 'Move up', title: 'Move up' }),
      button('↓', () => act({ action: 'move', id: item.id, dir: 'down' }), {
        disabled: index === count - 1,
        'aria-label': 'Move down',
        title: 'Move down',
      }),
      ui.removing === item.id
        ? button('really remove?', () => {
            ui.removing = null;
            act({ action: 'remove', id: item.id }, () => flash(`Removed “${item.name}”.`, 'good'));
          })
        : button('remove', () => {
            ui.removing = item.id;
            render();
            setTimeout(() => {
              if (ui.removing !== item.id) return;
              ui.removing = null;
              render();
            }, 4000);
          }),
    ];
  }

  function itemFields(item) {
    return h(
      'div',
      { className: 'fields' },
      field('Link to buy it', 'url', item?.url, { wide: true, required: true, inputMode: 'url', autocapitalize: 'off', placeholder: 'https://' }),
      field('Name', 'name', item?.name, { wide: true, required: true, maxLength: 200 }),
      field('Note (optional)', 'note', item?.note, { maxLength: 500, placeholder: 'size, color, why' }),
      field('Price (optional)', 'price', item?.price, { maxLength: 40, placeholder: '$' }),
    );
  }

  const read = (form) => Object.fromEntries(['url', 'name', 'note', 'price'].map((n) => [n, form.elements[n].value]));

  function editForm(item) {
    const form = h(
      'form',
      {
        className: 'panel',
        onsubmit: (event) => {
          event.preventDefault();
          act({ action: 'update', id: item.id, ...read(form) }, () => {
            ui.edit = null;
            flash('Saved.', 'good');
          });
        },
      },
      itemFields(item),
      h('button', { type: 'submit', className: 'primary' }, 'Save'),
      button('Cancel', () => {
        ui.edit = null;
        render();
      }),
    );
    return form;
  }

  /** Built once and kept, so a redraw never wipes what the owner is typing. */
  function addForm() {
    const hint = h('span', { className: 'quiet' });
    const form = h(
      'form',
      {
        className: 'panel',
        id: 'add',
        onsubmit: (event) => {
          event.preventDefault();
          act({ action: 'add', ...read(form) }, () => {
            form.reset();
            hint.textContent = '';
            flash('Added.', 'good');
            form.elements.url.focus();
          });
        },
      },
      h('p', null, h('strong', null, 'Add something')),
      itemFields(null),
      h('button', { type: 'submit', className: 'primary' }, 'Add to list'),
      hint,
    );

    // Paste a link and the name fills itself in when the shop allows it.
    const { url, name } = form.elements;
    const lookUp = async () => {
      const link = url.value.trim();
      if (!link || name.value.trim() || !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(link)) return;
      hint.textContent = ' Looking up the name…';
      const title = await call(null, `?title=${encodeURIComponent(link)}`).then((res) => res.title, () => '');
      if (url.value.trim() !== link) return;
      if (title && !name.value.trim()) name.value = title;
      hint.textContent = title ? '' : " Couldn't read the name from that page, so type it in.";
    };
    url.addEventListener('change', lookUp);
    url.addEventListener('paste', () => setTimeout(lookUp, 0));
    return form;
  }

  function renderOwnerAdd() {
    const slot = $('owner-add');
    if (!data.owner) return slot.replaceChildren();
    if (!slot.firstChild) slot.append(addForm());
    if (prefill) {
      const form = $('add');
      form.elements.url.value = prefill.url;
      form.elements.name.value = prefill.name;
      prefill = null;
      form.elements.note.focus();
    }
  }

  function renderBought() {
    const slot = $('bought');
    if (!data.owner || !data.bought.length) return slot.replaceChildren();
    const count = data.bought.length;
    const day = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    slot.replaceChildren(
      h(
        'p',
        null,
        `${count} ${count === 1 ? 'thing has' : 'things have'} been bought for you. `,
        button(ui.spoilers ? 'hide' : 'show (spoilers)', () => {
          ui.spoilers = !ui.spoilers;
          render();
        }),
      ),
      ui.spoilers &&
        h(
          'ul',
          null,
          data.bought.map((item) =>
            h(
              'li',
              null,
              h('s', null, item.name),
              item.claim.by ? ` from ${item.claim.by}` : '',
              item.claim.note ? `: “${item.claim.note}”` : '',
              h('span', { className: 'quiet' }, ` (${day(item.claim.at)}) `),
              button('put back', () => act({ action: 'unclaim', id: item.id }, () => flash(`“${item.name}” is back on the list.`, 'good'))),
            ),
          ),
        ),
    );
  }

  function renderFoot() {
    const parts = [h('a', { href: 'https://bennyjiang.com/' }, 'bennyjiang.com')];
    if (data?.owner) {
      const page = location.origin + location.pathname;
      const bookmarklet = `javascript:void(window.open(${JSON.stringify(page)}+'?add='+encodeURIComponent(location.href)+'&name='+encodeURIComponent(document.title)))`;
      parts.push(
        ' · owner mode on this device · drag ',
        h('a', { className: 'bookmarklet', href: bookmarklet, onclick: (event) => event.preventDefault(), title: 'Drag me to your bookmarks bar' }, '+ wishlist'),
        ' to your bookmarks bar to add from any shop page · ',
        button('leave owner mode', () => {
          setKey(null);
          ui.edit = ui.removing = null;
          load();
        }),
      );
    } else if (ui.keyBox) {
      const form = h(
        'form',
        {
          onsubmit: (event) => {
            event.preventDefault();
            setKey(form.elements.key.value.trim());
            ui.keyBox = false;
            load();
          },
        },
        h('input', { type: 'password', name: 'key', placeholder: 'owner key', required: true, autocomplete: 'off', 'aria-label': 'Owner key' }),
        h('button', { type: 'submit' }, 'unlock'),
      );
      parts.push(' · ', form);
      setTimeout(() => form.elements.key.focus(), 0);
    }
    $('foot').replaceChildren(...parts);
  }

  // ---------- drawing ----------

  function render() {
    const onList = (id) => data.items.some((item) => item.id === id);
    if (ui.claim && !onList(ui.claim)) ui.claim = ui.asked = null;
    if (ui.edit && !onList(ui.edit)) ui.edit = null;
    // If the owner put something back, stop thanking the visitor for it.
    if (mine.some((m) => onList(m.id))) setMine(mine.filter((m) => !onList(m.id)));

    renderOwnerAdd();

    const rows = data.items.map((item, index) =>
      h(
        'li',
        { id: `item-${item.id}` },
        itemLine(item),
        data.owner
          ? ui.edit === item.id
            ? editForm(item)
            : ownerButtons(item, index, data.items.length)
          : ui.claim === item.id
            ? claimForm(item)
            : button('I got this', () => {
                ui.claim = item.id;
                ui.asked = null;
                render();
                $(`item-${item.id}`).querySelector('input')?.focus();
              }),
      ),
    );
    const empty = data.owner ? 'Nothing here yet. Add the first thing above.' : 'Nothing on the list right now. Check back later!';
    $('list').replaceChildren(...(rows.length ? rows : [h('li', { className: 'quiet' }, empty)]));

    renderThanks();
    renderBought();
    renderFoot();
  }

  // ---------- start ----------

  function readAddress() {
    // …/wishlist/#owner=KEY signs this device in; …/wishlist/#owner asks for the key.
    const hash = location.hash.slice(1);
    if (hash.startsWith('owner')) {
      if (hash.startsWith('owner=')) setKey(decodeURIComponent(hash.slice(6)));
      else ui.keyBox = !key;
      history.replaceState(null, '', location.pathname + location.search);
    }
    // …/wishlist/?add=<link>&name=<title> is what the bookmarklet opens.
    const params = new URLSearchParams(location.search);
    if (params.has('add')) {
      prefill = { url: params.get('add'), name: params.get('name') || '' };
      history.replaceState(null, '', location.pathname);
    }
  }

  window.addEventListener('hashchange', () => {
    readAddress();
    load();
  });

  // Coming back from a shop tab: refresh, and ask once whether they bought the thing they opened.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !data || ui.claim || ui.edit) return;
    if (ui.visited && !alreadyAsked.has(ui.visited)) {
      alreadyAsked.add(ui.visited);
      ui.claim = ui.asked = ui.visited;
    }
    ui.visited = null;
    load({ quiet: true });
  });

  readAddress();
  load().then(() => {
    if (prefill && data && !data.owner) {
      prefill = null;
      flash('Open your owner link on this device first, then add it again.', 'bad');
    }
  });
})();
