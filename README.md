# wishlist

A wishlist at **https://bennyjiang.com/wishlist/**. Each item has a picture, which one is wanted
(size, color, model) and a link to the shop.

A visitor who buys something presses *I got this* and leaves their name and a note. Nothing is removed
at that point: the item shows *Maybe taken* to other visitors, and the owner decides.

## Using it

- **Add things:** open your owner link (`https://bennyjiang.com/wishlist/#owner=<key>`) once per device,
  then use *+ Add something*. Pasting a link fills in the name, picture and price when the shop allows it.
  *Which one* is where the exact variant goes.
- **Add from a shop page:** in owner mode, drag the *+ wishlist* link at the bottom of the page to your
  bookmarks bar. Pick the size and color on the product page, then click it: the wishlist opens with the
  link, name, picture, price and chosen options filled in. This also works on shops that block the
  automatic lookup, such as Amazon.
- **Notes from buyers:** they appear in a box at the top in owner mode. *Yes, take it off the list* moves
  the item to *Bought for you*; *No, keep it listed* drops the note. A buyer can take back their own note.
- **Getting told:** when `NTFY_TOPIC` is set on the Vercel project, each note also sends a push through
  [ntfy](https://ntfy.sh). Subscribe to that topic in the ntfy app. Only the buyer's name and the item
  name are sent; the note itself stays on the page.

## How it is built

| Part | Where | What |
| --- | --- | --- |
| Page | `docs/` on GitHub Pages | Static HTML and one script, served at `bennyjiang.com/wishlist/` |
| API | `api/wishlist.js` on Vercel (`benny-wishlist.vercel.app`) | One endpoint: read the list, buyer notes, and owner edits |
| Data | Vercel Blob, private store | A single `wishlist.json` |

The owner key is the `OWNER_KEY` environment variable on the Vercel project. To change it, replace the
variable (`vercel env rm OWNER_KEY production`, then `vercel env add OWNER_KEY production`) and redeploy.

## Working on it

```sh
npm install
npm test          # logic and API tests, no network
npm run dev       # http://localhost:4173/#owner=dev, list kept in .data/wishlist.json
vercel deploy --prod   # ship API changes; page changes ship when main is pushed
```
