// For whoever runs the site: see every list, or take one down.
//   npm run lists                    show all lists
//   npm run lists -- remove <name>   take one down, keeping a copy in .data/removed/
// Reads the live data, using the Blob token in .env.local (`vercel env pull .env.local` creates it).

import { mkdir, writeFile } from 'node:fs/promises';
import { list as listBlobs } from '@vercel/blob';
import { FIRST_LIST } from '../lib/core.js';
import { loadList } from '../lib/handler.js';
import { defaultStore } from '../lib/store.js';

if (!process.env.BLOB_READ_WRITE_TOKEN) {
  console.error('No BLOB_READ_WRITE_TOKEN. Run: vercel env pull .env.local');
  process.exit(1);
}
const store = defaultStore();
const [command, name] = process.argv.slice(2);

if (command === 'remove') {
  if (!name || name === FIRST_LIST) throw new Error('Say which list to take down (not the first one).');
  const { state } = await store.load(name);
  if (!state) throw new Error(`There is no list called ${name}.`);
  const copy = `.data/removed/${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  await mkdir('.data/removed', { recursive: true });
  await writeFile(copy, JSON.stringify(state, null, 2));
  await store.remove(name);
  console.log(`Took down ${name}. A copy is in ${copy}`);
} else {
  const names = [FIRST_LIST];
  let cursor;
  do {
    const found = await listBlobs({ prefix: 'lists/', cursor });
    names.push(...found.blobs.map((blob) => blob.pathname.replace(/^lists\/|\.json$/g, '')));
    cursor = found.cursor;
  } while (cursor);
  const rows = [];
  for (const one of names) {
    const { state } = await loadList(store, one);
    if (!state) continue;
    rows.push({ list: one, name: state.profile.name, items: state.items.length, created: state.createdAt?.slice(0, 10) ?? '', first: state.items[0]?.name.slice(0, 40) ?? '' });
  }
  console.table(rows);
}
