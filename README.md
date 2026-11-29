# wishlist

A plain wishlist at **https://bennyjiang.com/wishlist/**. Each item links to where it can be bought.
A visitor who buys one presses *I got this* and it comes off the list for everyone.

## Using it

- **Add things:** open your owner link (`https://bennyjiang.com/wishlist/#owner=<key>`) once per device.
  After that the page shows an *Add something* box, plus edit, reorder and remove buttons on each item.
  Pasting a link fills in the name when the shop allows it.
- **Add from a shop page:** in owner mode, drag the *+ wishlist* link at the bottom of the page to your
  bookmarks bar. Clicking it on any product page opens the wishlist with the link and name filled in.
- **What was bought:** owner mode shows a count, and the details stay hidden behind *show (spoilers)*.
  *put back* returns an item to the list.
- **Visitors** can undo their own *I got this* from the same browser.

## How it is built

| Part | Where | What |
| --- | --- | --- |
| Page | `docs/` on GitHub Pages | Static HTML and one script, served at `bennyjiang.com/wishlist/` |
| API | `api/wishlist.js` on Vercel (`benny-wishlist.vercel.app`) | One endpoint: read the list, claim, and owner edits |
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
