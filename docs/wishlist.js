(() => {
  'use strict';

  // The list is stored behind a small API at the same address as the page. The old copy on bennyjiang.com
  // has no API of its own, so a browser that still has that page cached uses the full address.
  const onOldAddress = /(^|\.)bennyjiang\.com$/.test(location.hostname);
  const API = onOldAddress ? 'https://benny-wishlist.vercel.app/api/wishlist' : '/api/wishlist';
  const KEEP_NOTES_MS = 60 * 24 * 60 * 60 * 1000;
  const ITEM_FIELDS = ['url', 'name', 'variant', 'price', 'note', 'image'];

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
  saved.set('mine', null); // left over from the first version

  let key = saved.get('key'); // owner key, only on the owner's devices
  let notes = (saved.get('notes') || []).filter((n) => Date.now() - n.at < KEEP_NOTES_MS); // notes this visitor sent
  let data = null; // { owner, items, bought }
  const ui = { ask: null, asked: null, visited: null, edit: null, removing: null, keyBox: false, busy: false };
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

  const button = (label, onclick, props) => h('button', { type: 'button', className: 'btn', onclick, ...props }, label);
  const textButton = (label, onclick, props) => h('button', { type: 'button', className: 'text-btn', onclick, ...props }, label);

  function field(label, name, value, { wide = false, ...props } = {}) {
    const input = h('input', { type: 'text', name, value: value || '', autocomplete: 'off', ...props });
    return h('label', { className: wide ? 'wide' : '' }, label, input);
  }

  const day = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const safeLink = (url) => (/^https?:\/\//i.test(url) ? url : '#');
  function shop(url) {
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
        $('list').replaceChildren(h('li', { className: 'empty' }, "Couldn't load the list. ", button('Try again', () => load())));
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

  function setNotes(next) {
    notes = next;
    saved.set('notes', notes.length ? notes : null);
  }

  // ---------- one row ----------

  function picture(item) {
    const blank = () => h('a', { className: 'pic none', href: safeLink(item.url), target: '_blank', rel: 'noopener', tabIndex: -1, 'aria-hidden': 'true' }, item.name.trim().charAt(0).toUpperCase());
    if (!/^https?:\/\//i.test(item.image || '')) return blank();
    const link = h(
      'a',
      { className: 'pic', href: safeLink(item.url), target: '_blank', rel: 'noopener', tabIndex: -1, onclick: () => visit(item) },
      // no-referrer: shops' image servers often refuse requests that come from another site
      h('img', { src: item.image, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', onerror: () => link.replaceWith(blank()) }),
    );
    return link;
  }

  function visit(item) {
    if (!data.owner) ui.visited = item.id;
  }

  function row(item, index) {
    const myNote = notes.find((n) => n.id === item.id);
    return h(
      'li',
      { className: 'item', id: `item-${item.id}` },
      picture(item),
      h(
        'div',
        null,
        h(
          'div',
          { className: 'head' },
          h('h3', { className: 'name' }, h('a', { href: safeLink(item.url), target: '_blank', rel: 'noopener', onclick: () => visit(item) }, item.name)),
          item.price && h('span', { className: 'price' }, item.price),
        ),
        item.variant && h('p', { className: 'variant' }, h('span', { className: 'label' }, 'Which one'), item.variant),
        item.note && h('p', { className: 'note' }, item.note),
        data.owner ? ownerSide(item, index) : visitorSide(item, myNote),
      ),
    );
  }

  // ---------- visitors ----------

  function visitorSide(item, myNote) {
    const shopLink = h('a', { className: 'btn primary', href: safeLink(item.url), target: '_blank', rel: 'noopener', onclick: () => visit(item) }, `View at ${shop(item.url)} ↗`);
    if (myNote) {
      return [
        h('p', { className: 'flag-line' }, 'You told Benny you got this. He will take it off the list once he has seen your note.'),
        h('p', { className: 'actions' }, shopLink, button('Take it back', () => takeBack(myNote))),
      ];
    }
    return [
      item.pending && h('p', { className: 'flag-line' }, h('span', { className: 'flag' }, 'Maybe taken'), ' Someone says they got this. Benny is checking.'),
      ui.ask === item.id
        ? noteForm(item)
        : h(
            'p',
            { className: 'actions' },
            shopLink,
            button('I got this', () => {
              ui.ask = item.id;
              ui.asked = null;
              render();
              $(`item-${item.id}`).querySelector('input')?.focus();
            }),
          ),
    ];
  }

  function noteForm(item) {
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
        ui.asked === item.id ? h('strong', null, 'Did you get it? ') : '',
        'Benny gets your note and takes it off the list, so nobody else buys the same thing.',
        item.variant ? ` He asked for: ${item.variant}.` : '',
      ),
      h(
        'div',
        { className: 'fields' },
        field('Your name', 'by', saved.get('by') || '', { maxLength: 80, required: true, autocomplete: 'name' }),
        field('A note for Benny (optional)', 'note', '', { maxLength: 500 }),
      ),
      h('button', { type: 'submit', className: 'btn primary' }, 'Tell Benny'),
      ' ',
      button('Not yet', () => {
        ui.ask = ui.asked = null;
        render();
      }),
    );
    return form;
  }

  async function sendNote(item, form) {
    if (ui.busy) return;
    ui.busy = true;
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((b) => (b.disabled = true));
    try {
      const by = form.elements.by.value.trim();
      const res = await call({ action: 'request', id: item.id, by, note: form.elements.note.value });
      adopt(res);
      saved.set('by', by);
      setNotes([...notes.filter((n) => n.id !== item.id), { id: item.id, name: item.name, token: res.token, at: Date.now() }]);
      ui.ask = ui.asked = null;
      flash(`Thank you! Benny has your note about “${item.name}”.`, 'good');
      render();
    } catch (err) {
      flash(err.message, 'bad');
      if (err.status === 404 || err.status === 409) {
        ui.ask = ui.asked = null;
        await load({ quiet: true });
      } else {
        buttons.forEach((b) => (b.disabled = false));
      }
    } finally {
      ui.busy = false;
    }
  }

  function takeBack(entry) {
    if (ui.busy) return;
    ui.busy = true;
    const forget = () => setNotes(notes.filter((n) => n.id !== entry.id));
    call({ action: 'withdraw', id: entry.id, token: entry.token })
      .then((res) => {
        adopt(res);
        forget();
        flash(`Taken back. “${entry.name}” is open again.`, 'good');
      })
      .catch((err) => {
        if (err.status === 404) forget();
        flash(err.message, 'bad');
      })
      .finally(() => {
        ui.busy = false;
        render();
      });
  }

  // ---------- owner ----------

  function ownerSide(item, index) {
    if (ui.edit === item.id) return editForm(item);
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
        }),
        textButton('move up', () => act({ action: 'move', id: item.id, dir: 'up' }), { disabled: index === 0 }),
        textButton('move down', () => act({ action: 'move', id: item.id, dir: 'down' }), { disabled: last }),
        textButton('mark as bought', () => act({ action: 'approve', id: item.id }, () => flash(`“${item.name}” is off the list.`, 'good'))),
        ui.removing === item.id
          ? textButton('really remove?', () => {
              ui.removing = null;
              act({ action: 'remove', id: item.id }, () => flash(`Removed “${item.name}”.`, 'good'));
            })
          : textButton('remove', () => {
              ui.removing = item.id;
              render();
              setTimeout(() => {
                if (ui.removing !== item.id) return;
                ui.removing = null;
                render();
              }, 4000);
            }),
      ),
    ];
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

  const read = (form) => Object.fromEntries(ITEM_FIELDS.map((name) => [name, form.elements[name].value]));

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
      h('button', { type: 'submit', className: 'btn primary' }, 'Save'),
      ' ',
      button('Cancel', () => {
        ui.edit = null;
        render();
      }),
    );
    return form;
  }

  /** Built once and kept, so a redraw never wipes what the owner is typing. */
  function addForm() {
    const hint = h('span', { className: 'hint' });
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
            box.open = false;
            flash('Added.', 'good');
          });
        },
      },
      h('p', null, h('strong', null, 'Add something')),
      itemFields(null),
      h('button', { type: 'submit', className: 'btn primary' }, 'Add to list'),
      ' ',
      button('Cancel', () => {
        form.reset();
        hint.textContent = '';
        box.open = false;
      }),
      hint,
    );
    const box = h('details', { className: 'adder', id: 'adder' }, h('summary', { className: 'btn primary' }, '+ Add something'), form);
    box.addEventListener('toggle', () => {
      if (box.open && !form.elements.url.value) form.elements.url.focus();
    });

    // Paste a link and the name, picture and price fill themselves in when the shop allows it.
    const { url } = form.elements;
    const lookUp = async () => {
      const link = url.value.trim();
      const blanks = ['name', 'image', 'price'].filter((name) => !form.elements[name].value.trim());
      if (!link || !blanks.length || !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(link)) return;
      hint.textContent = 'Reading the page…';
      const page = await call(null, `?lookup=${encodeURIComponent(link)}`).catch(() => ({}));
      if (url.value.trim() !== link) return;
      const found = { name: page.title, image: page.image, price: page.price };
      for (const name of blanks) {
        if (found[name] && !form.elements[name].value.trim()) form.elements[name].value = found[name];
      }
      hint.textContent = page.title ? 'Filled in what the page says. Check it, and add which one you want.' : "Couldn't read that page, so fill it in by hand.";
    };
    url.addEventListener('change', lookUp);
    url.addEventListener('paste', () => setTimeout(lookUp, 0));
    return box;
  }

  function renderOwnerAdd() {
    const slot = $('owner-add');
    if (!data.owner) return slot.replaceChildren();
    if (!slot.firstChild) slot.append(addForm());
    if (prefill) {
      const form = $('add');
      for (const name of ITEM_FIELDS) form.elements[name].value = prefill[name] || '';
      prefill = null;
      $('adder').open = true;
      form.elements[form.elements.variant.value ? 'note' : 'variant'].focus();
    }
  }

  function renderInbox() {
    const slot = $('inbox');
    const waiting = data.owner ? data.items.flatMap((item) => item.requests.map((request) => ({ item, request }))) : [];
    if (!waiting.length) return slot.replaceChildren();
    waiting.sort((a, b) => a.request.at.localeCompare(b.request.at));
    slot.replaceChildren(
      h(
        'section',
        { className: 'inbox' },
        h('h3', null, waiting.length === 1 ? '1 note waiting for you' : `${waiting.length} notes waiting for you`),
        waiting.map(({ item, request }) =>
          h(
            'div',
            { className: 'entry' },
            h('p', null, h('strong', null, request.by), ' says they got ', h('strong', null, item.name), h('span', { className: 'quiet' }, ` · ${day(request.at)}`)),
            request.note && h('blockquote', null, request.note),
            h(
              'p',
              null,
              button('Yes, take it off the list', () => act({ action: 'approve', id: item.id, request: request.id }, () => flash(`“${item.name}” is off the list.`, 'good')), { className: 'btn primary' }),
              ' ',
              button('No, keep it listed', () => act({ action: 'dismiss', id: item.id, request: request.id }, () => flash('Note dismissed. The item stays on the list.', 'good'))),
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
              h('a', { href: safeLink(item.url), target: '_blank', rel: 'noopener' }, item.name),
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
    const parts = [h('a', { href: 'https://bennyjiang.com/' }, '← bennyjiang.com')];
    if (data?.owner) {
      parts.push(
        ' · owner mode on this device · drag ',
        h('a', { className: 'bookmarklet', href: bookmarklet(location.origin + location.pathname), onclick: (event) => event.preventDefault(), title: 'Drag me to your bookmarks bar' }, '+ wishlist'),
        ' to your bookmarks bar, then click it on any product page (pick the size and color first) · ',
        textButton('leave owner mode', () => {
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
        h('button', { type: 'submit', className: 'btn' }, 'unlock'),
      );
      parts.push(' · ', form);
      setTimeout(() => form.elements.key.focus(), 0);
    }
    $('foot').replaceChildren(...parts);
  }

  // ---------- drawing ----------

  function render() {
    const onList = (id) => data.items.some((item) => item.id === id);
    if (ui.ask && !onList(ui.ask)) ui.ask = ui.asked = null;
    if (ui.edit && !onList(ui.edit)) ui.edit = null;
    // Once Benny has dealt with an item it leaves the list, and so does this visitor's reminder of it.
    if (notes.some((n) => !onList(n.id))) setNotes(notes.filter((n) => onList(n.id)));

    renderInbox();
    renderOwnerAdd();

    const count = data.items.length;
    $('count').textContent = count ? `${count} ${count === 1 ? 'thing' : 'things'}` : '';
    const empty = data.owner ? 'Nothing here yet. Add the first thing above.' : 'Nothing on the list right now. Check back later!';
    $('list').replaceChildren(...(count ? data.items.map(row) : [h('li', { className: 'empty' }, empty)]));

    renderBought();
    renderFoot();
  }

  // ---------- start ----------

  function readAddress() {
    // …/benny#owner=KEY signs this device in; …/benny#owner asks for the key.
    const hash = location.hash.slice(1);
    if (hash.startsWith('owner')) {
      if (hash.startsWith('owner=')) setKey(decodeURIComponent(hash.slice(6)));
      else ui.keyBox = !key;
      history.replaceState(null, '', location.pathname + location.search);
    }
    // …/benny?add=<link>&name=…&image=…&price=…&variant=… is what the bookmarklet opens.
    const params = new URLSearchParams(location.search);
    if (params.has('add')) {
      prefill = { url: params.get('add') };
      for (const name of ['name', 'image', 'price', 'variant']) prefill[name] = params.get(name) || '';
      history.replaceState(null, '', location.pathname);
    }
  }

  window.addEventListener('hashchange', () => {
    readAddress();
    load();
  });

  // Coming back from a shop tab: refresh, and ask once whether they bought the thing they opened.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !data || ui.ask || ui.edit) return;
    const id = ui.visited;
    ui.visited = null;
    if (id && !alreadyAsked.has(id) && !notes.some((n) => n.id === id)) {
      alreadyAsked.add(id);
      ui.ask = ui.asked = id;
    }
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
