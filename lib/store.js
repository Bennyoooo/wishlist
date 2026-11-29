// Where the list lives: one private JSON blob on Vercel, or a local file in dev.
// Both stores hand back an etag so writes can detect a concurrent change.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { emptyState } from './core.js';

const PATHNAME = 'wishlist.json';

export class Conflict extends Error {}

const blobStore = {
  async load() {
    const { get } = await import('@vercel/blob');
    const found = await get(PATHNAME, { access: 'private', useCache: false });
    if (!found || found.statusCode !== 200) return { state: emptyState(), etag: null };
    const state = JSON.parse(await new Response(found.stream).text());
    return { state, etag: found.blob.etag };
  },
  async save(state, etag) {
    const { put, BlobPreconditionFailedError } = await import('@vercel/blob');
    try {
      await put(PATHNAME, JSON.stringify(state), {
        access: 'private',
        addRandomSuffix: false,
        contentType: 'application/json',
        // First write: refuse to overwrite, so two first writers can't clobber each other.
        ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
      });
    } catch (err) {
      if (err instanceof BlobPreconditionFailedError || !etag) throw new Conflict(err.message);
      throw err;
    }
  },
};

function fileStore(path) {
  const tag = (raw) => createHash('sha1').update(raw).digest('hex');
  const read = async () => {
    try {
      return await readFile(path, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  };
  return {
    async load() {
      const raw = await read();
      return raw === null ? { state: emptyState(), etag: null } : { state: JSON.parse(raw), etag: tag(raw) };
    },
    async save(state, etag) {
      const raw = await read();
      if ((raw === null ? null : tag(raw)) !== etag) throw new Conflict('changed underneath us');
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify(state, null, 2));
    },
  };
}

export function defaultStore() {
  // On Vercel the filesystem is throwaway, so never fall back to a file there.
  if (process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN) return blobStore;
  return fileStore(process.env.WISHLIST_FILE || '.data/wishlist.json');
}
