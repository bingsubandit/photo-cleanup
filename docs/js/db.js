// Scan results and decisions, kept in this browser only.
const STORES = ['looks', 'decisions', 'meta'];

export async function openStore(account) {
  const db = await new Promise((ok, no) => {
    const r = indexedDB.open(`photo-cleanup:${account}`, 1);
    r.onupgradeneeded = () => STORES.forEach((s) => r.result.createObjectStore(s));
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const run = (store, mode, fn) =>
    new Promise((ok, no) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => ok(req?.result);
      tx.onerror = tx.onabort = () => no(tx.error);
    });
  return {
    get: (store, key) => run(store, 'readonly', (s) => s.get(key)),
    put: (store, entries) => run(store, 'readwrite', (s) => void entries.forEach(([k, v]) => s.put(v, k))),
    del: (store, keys) => run(store, 'readwrite', (s) => void keys.forEach((k) => s.delete(k))),
    async map(store) {
      const [keys, values] = await Promise.all([run(store, 'readonly', (s) => s.getAllKeys()), run(store, 'readonly', (s) => s.getAll())]);
      return new Map(keys.map((k, i) => [k, values[i]]));
    },
  };
}
