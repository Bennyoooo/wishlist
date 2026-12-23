// The API, web-standard Request in, Response out.
//
//   POST /api/lists {list, name, key}  make a new list, owned by whoever has that key
//   GET  /api/wishlist?list=alice    the list (plus notes and bought items when its owner key is sent)
//   GET  …&lookup=<url>              owner only: read name, picture and price off a product page
//   POST /api/wishlist?list=alice    {action,...}
//        anyone: request / withdraw a "I got this" note
//        owner:  approve / dismiss / restore, add / update / remove / move, settings / alerts / rekey / delete
//
// Without ?list= it means the first list: the page's old address at bennyjiang.com calls it that way.

import { FIRST_LIST, Fail, apply, cleanUrl, firstList, hashKey, listName, newList, newListName, normalize, sameSecret, view } from './core.js';
import { Conflict, Taken, defaultStore } from './store.js';
import { lookUp } from './lookup.js';
import { notifyNewList, notifyOwner } from './notify.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
};

const json = (status, body, headers = CORS) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const NO_LIST = 'There is no wishlist here anymore.';

/** Reads a list in its current shape, or null state when there is none. */
export async function loadList(store, list) {
  const { state, etag } = await store.load(list);
  if (!state && list !== FIRST_LIST) return { state: null, etag: null };
  return { state: normalize(state ?? firstList()), etag };
}

async function readJson(request) {
  const raw = await request.text();
  if (raw.length > 10_000) throw new Fail(413, 'Too much text.');
  try {
    return JSON.parse(raw);
  } catch {
    throw new Fail(400, 'Bad request.');
  }
}

function failure(err, headers) {
  if (err instanceof Fail) return json(err.status, { error: err.message, ...(err.message === NO_LIST && { noList: true }) }, headers);
  console.error(err);
  return json(500, { error: 'Something went wrong. Try again in a moment.' }, headers);
}

export function createHandler({
  store = defaultStore(),
  ownerKey = process.env.OWNER_KEY,
  topic = process.env.NTFY_TOPIC,
  notify = notifyOwner,
} = {}) {
  /** false when no key was sent, true when it matches; a wrong key is an error so the page can say so. */
  function isOwner(request, list, state) {
    const sent = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!sent) return false;
    const right = state.keyHash ? sameSecret(hashKey(sent), state.keyHash) : list === FIRST_LIST && sameSecret(sent, ownerKey ?? '');
    if (!right) throw new Fail(401, "That owner link doesn't work anymore.");
    return true;
  }

  const alertsFor = (list, state) => state.alerts ?? (list === FIRST_LIST ? topic : '') ?? '';
  const show = (list, state, owner) => view(state, owner, { alerts: alertsFor(list, state), canDelete: list !== FIRST_LIST });

  return async function handle(request) {
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      const params = new URL(request.url).searchParams;
      const list = params.has('list') ? listName(params.get('list')) : FIRST_LIST;
      if (!list) throw new Fail(404, NO_LIST);

      if (request.method === 'GET') {
        const { state } = await loadList(store, list);
        if (!state) throw new Fail(404, NO_LIST);
        const owner = isOwner(request, list, state);
        if (params.has('lookup')) {
          if (!owner) throw new Fail(401, 'Only the owner can do that.');
          return json(200, await lookUp(cleanUrl(params.get('lookup'))));
        }
        return json(200, show(list, state, owner));
      }

      if (request.method === 'POST') {
        const body = await readJson(request);
        // Re-read, re-check the key and retry when another request wrote in between.
        for (let attempt = 0; ; attempt++) {
          const { state, etag } = await loadList(store, list);
          if (!state) throw new Fail(404, NO_LIST);
          const owner = isOwner(request, list, state);
          const { notify: news, gone, ...extra } = apply(state, body, { owner });
          if (gone) {
            if (list === FIRST_LIST) throw new Fail(400, "This list can't be deleted.");
            await store.remove(list);
            return json(200, { gone: true });
          }
          try {
            await store.save(list, state, etag);
          } catch (err) {
            if ((err instanceof Conflict || err instanceof Taken) && attempt < 4) continue;
            throw err;
          }
          // Saved first, so a slow or failed nudge never loses the note.
          if (news) await notify({ ...news, list, topic: alertsFor(list, state) });
          return json(200, { ...extra, ...show(list, state, owner) });
        }
      }

      throw new Fail(405, 'Method not allowed.');
    } catch (err) {
      return failure(err, CORS);
    }
  };
}

/** POST /api/lists. Only for the site's own page, so no CORS, and JSON only so other sites can't send it. */
export function createListsHandler({ store = defaultStore(), topic = process.env.NTFY_TOPIC, notify = notifyNewList } = {}) {
  return async function handle(request) {
    try {
      if (request.method !== 'POST') throw new Fail(405, 'Method not allowed.');
      if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) throw new Fail(415, 'Bad request.');
      const body = await readJson(request);
      const list = newListName(body?.list);
      const state = newList(body);
      try {
        await store.save(list, state, null);
      } catch (err) {
        if (!(err instanceof Taken)) throw err;
        // The same key again means the first answer never arrived, not that somebody else has the name.
        const { state: there } = await store.load(list);
        if (there?.keyHash === state.keyHash) return json(200, { list }, {});
        throw new Fail(409, `“${list}” is taken. Try another one.`);
      }
      await notify({ topic, list, name: state.profile.name });
      return json(201, { list }, {});
    } catch (err) {
      return failure(err, {});
    }
  };
}
