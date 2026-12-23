// Serves wishlist.im/<name>. The page is filled in on the server so that each list has its own title and
// link preview, and so a visitor sees the list right away instead of waiting for a second request.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canCreate, listName, view } from './core.js';
import { loadList } from './handler.js';
import { defaultStore } from './store.js';

const SITE = process.env.SITE_URL || 'https://wishlist.im';
const PAGES = join(import.meta.dirname, '..', 'pages');

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** JSON that is safe inside a <script> tag. */
const escapeJson = (value) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Fills {{NAME}} once, so text that happens to contain {{…}} is left alone. */
const fill = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (whole, name) => values[name] ?? whole);

const html = (status, body, headers = {}) =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...headers },
  });

/** The list name in the address. Vercel hands over the original path; calling the function directly uses ?list=. */
function requested(url) {
  if (url.pathname.startsWith('/api/')) return url.searchParams.get('list') ?? '';
  try {
    return decodeURIComponent(url.pathname.slice(1).replace(/\/$/, ''));
  } catch {
    return '';
  }
}

export function createPageHandler({ store = defaultStore(), pages = PAGES } = {}) {
  const template = (name) => readFile(join(pages, name), 'utf8');

  return async function handle(request) {
    const url = new URL(request.url);
    const asked = requested(url);
    const list = listName(asked);

    if (list && asked !== list) {
      url.searchParams.delete('list');
      return new Response(null, { status: 308, headers: { location: `/${list}${url.search}` } });
    }

    let state = null;
    let broken = false;
    if (list) {
      try {
        ({ state } = await loadList(store, list));
      } catch (err) {
        console.error(err);
        broken = true;
      }
    }

    if (!state && !broken) {
      const free = canCreate(list);
      return html(
        404,
        fill(await template('missing.html'), {
          ADDRESS: escapeHtml(`${new URL(SITE).host}/${asked}`.slice(0, 80)),
          CREATE: free ? escapeHtml(`/?list=${list}`) : '/',
          CREATE_LABEL: free ? 'Make it yours' : 'Make your own wishlist',
        }),
      );
    }

    // When storage is down the page still loads, and its script asks for the list again.
    const data = state && view(state, false);
    const title = data ? `${data.list.name}'s wishlist` : 'Wishlist';
    return html(
      broken ? 503 : 200,
      fill(await template('list.html'), {
        TITLE: escapeHtml(title),
        INTRO: escapeHtml(data?.list.intro ?? ''),
        URL: escapeHtml(`${SITE}/${list}`),
        BOOT: escapeJson({ list, data }),
      }),
    );
  };
}
