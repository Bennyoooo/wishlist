// The whole API: one endpoint, web-standard Request in, Response out.
//
//   GET  /api/wishlist               the list (plus bought items when the owner key is sent)
//   GET  /api/wishlist?title=<url>   owner only: look up a page title for the add form
//   POST /api/wishlist {action,...}  claim / unclaim for anyone; add / update / remove / move for the owner

import { Fail, apply, cleanUrl, sameSecret, view } from './core.js';
import { Conflict, defaultStore } from './store.js';
import { fetchTitle } from './title.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
};

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

/** false when no key was sent, true when it matches; a wrong key is an error so the page can say so. */
function isOwner(request, ownerKey) {
  const sent = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!sent) return false;
  if (!sameSecret(sent, ownerKey ?? '')) throw new Fail(401, "That owner key didn't work.");
  return true;
}

export function createHandler({ store = defaultStore(), ownerKey = process.env.OWNER_KEY } = {}) {
  return async function handle(request) {
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      const owner = isOwner(request, ownerKey);

      if (request.method === 'GET') {
        const lookup = new URL(request.url).searchParams.get('title');
        if (lookup !== null) {
          if (!owner) throw new Fail(401, 'Only the owner can do that.');
          return json(200, { title: await fetchTitle(cleanUrl(lookup)) });
        }
        const { state } = await store.load();
        return json(200, view(state, owner));
      }

      if (request.method === 'POST') {
        const raw = await request.text();
        if (raw.length > 10_000) throw new Fail(413, 'Too much text.');
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          throw new Fail(400, 'Bad request.');
        }
        // Re-read and retry when another request wrote in between.
        for (let attempt = 0; ; attempt++) {
          const { state, etag } = await store.load();
          const extra = apply(state, body, { owner });
          try {
            await store.save(state, etag);
          } catch (err) {
            if (err instanceof Conflict && attempt < 4) continue;
            throw err;
          }
          return json(200, { ...extra, ...view(state, owner) });
        }
      }

      throw new Fail(405, 'Method not allowed.');
    } catch (err) {
      if (err instanceof Fail) return json(err.status, { error: err.message });
      console.error(err);
      return json(500, { error: 'Something went wrong. Try again in a moment.' });
    }
  };
}
