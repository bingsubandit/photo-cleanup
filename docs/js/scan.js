import { all } from '../ext/google.js';
import { SEARCHES } from './analyze.js';
import { measure } from './looks.js';

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

/** Reads everything about the library except the pictures. All or nothing. */
export async function readLibrary(call, account, progress) {
  const items = [];
  const seen = new Set();
  let page = null;
  let ts = null;
  do {
    const res = await call('library', { account, page, ts });
    if (page && !res.next && !res.items.length) throw new Error('The library list stopped halfway. Scan again.');
    items.push(...res.items);
    if (res.next && seen.has(res.next)) throw new Error('Google repeated a page of the library. Scan again.');
    seen.add(res.next);
    page = res.next;
    if (res.items.length && res.lastTs) ts = res.lastTs - 1;
    progress(`Listing photos: ${items.length.toLocaleString('en')}`);
  } while (page);

  const byKey = new Map(items.map((i) => [i.mediaKey, i]));
  let n = 0;
  for (const part of chunks([...byKey.keys()], 1000)) {
    for (const { mediaKey, ...info } of await call('info', { account, keys: part })) Object.assign(byKey.get(mediaKey) ?? {}, info);
    n += part.length;
    progress(`Reading file sizes: ${n.toLocaleString('en')} of ${byKey.size.toLocaleString('en')}`);
  }

  const albums = new Map();
  const directory = await all((p) => call('albums', { account, page: p }), { allowEmptyEnd: true });
  for (const [i, a] of directory.entries()) {
    progress(`Reading albums: ${i + 1} of ${directory.length}`);
    if (!a.count) continue;
    const members = await all((p) => call('album', { account, key: a.mediaKey, authKey: a.authKey, page: p }));
    for (const m of members) albums.set(m.dedupKey, [...(albums.get(m.dedupKey) ?? []), { key: a.mediaKey, title: a.title, shared: a.shared }]);
  }

  const found = {};
  for (const [kind, queries] of Object.entries(SEARCHES)) {
    found[kind] = new Set();
    for (const query of queries) {
      progress(`Searching for: ${query}`);
      for (const i of await all((p) => call('search', { account, query, page: p }))) found[kind].add(i.dedupKey);
    }
  }
  const { sensitive, ...rest } = found;
  return { items: [...byKey.values()], albums, found: rest, sensitive, scannedAt: Date.now() };
}

/** Looks at every picture not seen before. Can stop at any point and carry on later. */
export async function readLooks(call, account, items, looks, { save, progress, stopped }) {
  const todo = items.filter((i) => i.thumb && !looks.has(i.mediaKey));
  let n = 0;
  let failed = 0;
  const work = chunks(todo, 24);
  const next = async () => {
    for (let part = work.shift(); part && !stopped(); part = work.shift()) {
      const urls = await call('thumbs', { account, urls: part.map((i) => i.thumb), size: 200 });
      const fresh = [];
      for (const [i, item] of part.entries()) {
        const look = urls[i] ? await measure(urls[i]).catch(() => null) : null;
        if (look) {
          looks.set(item.mediaKey, look);
          fresh.push([item.mediaKey, look]);
        } else failed++;
      }
      await save(fresh);
      n += part.length;
      progress(`Looking at photos: ${n.toLocaleString('en')} of ${todo.length.toLocaleString('en')}`, n / todo.length);
    }
  };
  await Promise.all([next(), next(), next()]);
  return failed;
}
