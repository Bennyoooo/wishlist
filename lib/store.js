// Where lists live: one private JSON file per list, on Vercel Blob or on disk in dev.
//
//   load(list)              -> { state, etag }, both null when there is no such list
//   save(list, state, etag) -> writes only if nothing changed since load; etag null means "create"
//   remove(list)
//
// A save that loses a race throws Conflict; creating a list that already exists throws Taken.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FIRST_LIST, listName } from './core.js';

export class Conflict extends Error {}
export class Taken extends Error {}

/** The first list keeps the file it has always had. */
export function pathFor(list) {
  if (listName(list) !== list) throw new Error(`Not a list name: ${list}`);
  return list === FIRST_LIST ? 'wishlist.json' : `lists/${list}.json`;
}

export const blobStore = {
  async load(list) {
    const { get } = await import('@vercel/blob');
    const found = await get(pathFor(list), { access: 'private', useCache: false });
    if (!found) return { state: null, etag: null };
    if (found.statusCode !== 200) throw new Error(`Unexpected ${found.statusCode} reading ${list}`);
    // Files past about 1,000 bytes arrive compressed, and then the tag has a W/ in front that save's ifMatch never matches.
    return { state: JSON.parse(await new Response(found.stream).text()), etag: found.blob.etag.replace(/^W\//, '') };
  },
  async save(list, state, etag) {
    const { put, BlobPreconditionFailedError } = await import('@vercel/blob');
    try {
      await put(pathFor(list), JSON.stringify(state), {
        access: 'private',
        addRandomSuffix: false,
        contentType: 'application/json',
        ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
      });
    } catch (err) {
      if (err instanceof BlobPreconditionFailedError) throw new Conflict(err.message);
      // The SDK has no error class for this one, only the message.
      if (!etag && /already exists/i.test(err.message)) throw new Taken(err.message);
      throw err;
    }
  },
  async remove(list) {
    const { del } = await import('@vercel/blob');
    await del(pathFor(list));
  },
};

export function fileStore(folder) {
  const tag = (raw) => createHash('sha1').update(raw).digest('hex');
  const file = (list) => join(folder, pathFor(list));
  const read = async (list) => {
    try {
      return await readFile(file(list), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  };
  return {
    async load(list) {
      const raw = await read(list);
      return raw === null ? { state: null, etag: null } : { state: JSON.parse(raw), etag: tag(raw) };
    },
    async save(list, state, etag) {
      const raw = await read(list);
      if (!etag && raw !== null) throw new Taken('already exists');
      if (etag && (raw === null || tag(raw) !== etag)) throw new Conflict('changed underneath us');
      await mkdir(dirname(file(list)), { recursive: true });
      await writeFile(file(list), JSON.stringify(state, null, 2));
    },
    async remove(list) {
      await rm(file(list), { force: true });
    },
  };
}

export function defaultStore() {
  // On Vercel the filesystem is throwaway, so never fall back to a file there.
  if (process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN) return blobStore;
  return fileStore(process.env.WISHLIST_DATA || '.data');
}
