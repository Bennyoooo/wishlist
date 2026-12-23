// The owner keys this browser holds for one list.
//
// At most one key is right at any time, only the server knows which, and a lost key can't be recovered. So:
//   - a new key is put here before it is sent, because the answer may get lost
//   - a key is only dropped once the server has refused that very key. A key the server has never accepted gets
//     ten more minutes, because the request that makes it the right one may still be on its way
//   - all tabs share this list, and none trusts its own memory over it

import { canStore, saved } from './common.js';

const ON_ITS_WAY_MS = 10 * 60 * 1000;

export class Keys {
  #name;
  #memory = [];
  /** False when this browser won't store the keys. Then they only live in this page and its address. */
  stored = canStore;

  constructor(list) {
    this.#name = `${list}:keys`;
  }

  /** [{ key, at, ok, kept }]. ok: the server has accepted it. kept: the owner has the private link. */
  get all() {
    return this.stored ? (saved.get(this.#name) ?? []) : this.#memory;
  }

  #write(entries) {
    this.#memory = entries;
    if (!saved.set(this.#name, entries.length ? entries : null)) this.stored = false;
  }

  #mayStillWork = (entry) => !entry.ok && Date.now() - entry.at < ON_ITS_WAY_MS;

  /** A key that is about to be sent. */
  add(key) {
    if (!this.has(key)) this.#write([...this.all, { key, at: Date.now() }]);
  }

  /** The server accepted this key. An answer can be late, so other keys it once accepted stay for now. */
  accept(key, { kept = false } = {}) {
    const old = this.all.find((entry) => entry.key === key);
    const entry = { key, at: old?.at ?? Date.now(), ok: true, kept: kept || Boolean(old?.kept) };
    this.#write([entry, ...this.all.filter((other) => other.key !== key && (other.ok || this.#mayStillWork(other)))]);
  }

  /** The server refused these keys. */
  refuse(keys) {
    if (keys.some((key) => this.has(key))) this.#write(this.all.filter((entry) => !keys.includes(entry.key) || this.#mayStillWork(entry)));
  }

  /** The owner says they saved the private link. */
  keep(key) {
    this.#write(this.all.map((entry) => (entry.key === key ? { ...entry, kept: true } : entry)));
  }

  has = (key) => this.all.some((entry) => entry.key === key);
  isKept = (key) => Boolean(this.all.find((entry) => entry.key === key)?.kept);

  forget(key) {
    this.#write(this.all.filter((entry) => entry.key !== key));
  }

  clear() {
    this.#write([]);
  }
}
