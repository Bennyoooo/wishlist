# wishlist

Anybody can make a wishlist at **https://wishlist.im** and share it as `wishlist.im/<name>`. Each item has a
picture, which one is wanted (size, color, model) and a link to the shop. The first list is
[wishlist.im/benny](https://wishlist.im/benny).

A visitor who buys something presses *I got this* and leaves their name and a note. Nothing is removed
at that point: the item shows *Maybe taken* to other visitors, and the list's owner decides.

## Using it

- **Make a list:** pick a name and a link on the front page. There are no accounts. You get a private link,
  `https://wishlist.im/<name>#owner=<key>`, and whoever has it can edit the list. Only a hash of the key is
  stored, so **a lost private link can't be recovered**. *Settings* can swap it for a new one while you still
  have it.
- **Add things:** *+ Add something*. Pasting a link fills in the name, picture and price when the shop allows
  it. *Which one* is where the exact variant goes.
- **Add from a shop page:** in owner mode, drag the *+ wishlist* link at the bottom of the page to your
  bookmarks bar. Pick the size and color on the product page, then click it: the wishlist opens with the
  link, name, picture, price and chosen options filled in. This also works on shops that block the
  automatic lookup, such as Amazon.
- **Notes from buyers:** they appear in a box at the top in owner mode. *Yes, take it off the list* moves
  the item to *Bought for you*; *No, keep it listed* drops the note. A buyer can take back their own note.
- **Phone alerts:** turn them on in *Settings*, then subscribe to the topic it shows in the free
  [ntfy](https://ntfy.sh) app. Only the buyer's name and the item name are sent.
- **Settings** also has the name, the text at the top, a website link, and deleting the list.

## How it is built

| Part | Where | What |
| --- | --- | --- |
| Front page | `site/index.html`, `site/home.js` | Makes new lists |
| List page | `pages/list.html`, `site/wishlist.js` | Filled in by `api/page.js`, so each list has its own title and link preview |
| API | `api/wishlist.js`, `api/lists.js` | Read and change one list; make a new one |
| Logic | `lib/` | `core.js` has the rules and no I/O; `store.js` reads and writes |
| Data | Vercel Blob, private store | `lists/<name>.json`, one file per list |

Everything runs in one Vercel project, `benny-wishlist`.

**The first list** is older than the rest. Its file is `wishlist.json`, and until its owner changes them in
*Settings*, its key and alert topic come from the `OWNER_KEY` and `NTFY_TOPIC` environment variables. The API
means this list when no `?list=` is given. It can't be deleted from the page.

**The old address**, `bennyjiang.com/wishlist/`, is served by GitHub Pages from `docs/` on `main`. That page only
sends visitors on to `wishlist.im/benny`, once `GET /api/wishlist` there answers. That call has no `?list=` and
comes from another site, so it must keep working that way.

**Names** that the site uses or may want are reserved in `lib/core.js`. Static files win over list names on
Vercel, so reserve the name of anything new that goes in `site/` without a file extension.

## Looking after it

Each new list sends a push to `NTFY_TOPIC`. To see all lists, or take one down:

```sh
vercel env pull .env.local        # once
npm run lists
npm run lists -- remove <name>    # keeps a copy in .data/removed/
```

Rate limits for making lists, sending notes and looking up shop pages are Vercel firewall rules, not code:
`vercel firewall rules list`.

## Working on it

```sh
npm install
npm test               # no network
npm run dev            # http://localhost:4173, lists kept in .data/
vercel deploy          # preview; it uses the live data, so only touch lists you made for testing
vercel deploy --prod   # ship page and API changes
```
