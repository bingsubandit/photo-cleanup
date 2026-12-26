// Decides what happens to each photo. Pure functions, no browser or network.
//
// Item:  { mediaKey, dedupKey, ts, w, h, name, size, freed, favorite, owned, live, duration, description }
// Look:  { hash: [4 x 16-bit], grey: Uint8Array(1024), mean, sd, sharp } from looks.js

export const CATEGORIES = {
  copies: { label: 'Possible copies', hint: 'Looks the same, but the date, name or quality leaves some doubt.' },
  burst: { label: 'Similar shots', hint: 'Taken within a minute of each other.' },
  accident: { label: 'Blurry or black', hint: 'Out of focus, or nothing in the frame.' },
  screenshot: { label: 'Screenshots', hint: 'By file name, or because Google files them as screenshots.' },
  receipt: { label: 'Receipts', hint: 'Found with Google Photos search.' },
  throwaway: { label: 'Parking spots and codes', hint: 'Parking, QR codes, tickets and whiteboards.' },
  forwarded: { label: 'Memes and forwards', hint: 'Saved from WhatsApp, Facebook and similar apps.' },
  video: { label: 'Large videos', hint: 'Over 100 MB, biggest first.' },
};

export const SEARCHES = {
  screenshot: ['Screenshots'],
  receipt: ['Receipts'],
  throwaway: ['Parking', 'QR code', 'Whiteboard', 'Tickets'],
  forwarded: ['Memes'],
  sensitive: ['Passport', 'ID card', "Driver's license", 'Warranty', 'Tax', 'Insurance', 'Prescription', 'Contract'],
};

const MONTH = 30.44 * 864e5;
const LARGE_VIDEO = 100e6;
const pixels = (i) => (i.w || 0) * (i.h || 0);

/** File name without extension or a "(1)" copy marker. */
export const stem = (name = '') => name.toLowerCase().replace(/\.[a-z0-9]{2,5}$/, '').replace(/\s*\(\d+\)$/, '').trim();

export function difference(a, b) {
  const shift = a.mean - b.mean;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < a.grey.length; i++) {
    const d = Math.abs(a.grey[i] - b.grey[i] - shift);
    sum += d;
    if (d > max) max = d;
  }
  return { avg: sum / a.grey.length, max };
}

const sameShape = (a, b) => pixels(a) && pixels(b) && Math.abs(Math.log((a.w * b.h) / (a.h * b.w))) < 0.02;
const flat = (look) => look.sd < 8;

/** Same picture, as far as a thumbnail can tell. */
export function looksSame(a, b, looks) {
  const la = looks.get(a.mediaKey);
  const lb = looks.get(b.mediaKey);
  if (!la || !lb || flat(la) || flat(lb) || !sameShape(a, b)) return false;
  if (!!a.duration !== !!b.duration || (a.duration && Math.abs(a.duration - b.duration) > 1000)) return false;
  const d = difference(la, lb);
  return d.avg <= 4 && d.max <= 28;
}

export function rank(a, b) {
  return (
    Number(b.favorite) - Number(a.favorite) ||
    pixels(b) - pixels(a) ||
    Number(b.live) - Number(a.live) ||
    (b.size ?? 0) - (a.size ?? 0) ||
    a.created - b.created
  );
}

/** True when `copy` can go without asking because `keep` is the same photo in better quality. */
export function isSafeCopy(copy, keep, ctx) {
  const { looks, albums, sensitive } = ctx;
  if (!copy.owned || !keep.owned || copy.dedupKey === keep.dedupKey) return false;
  if (copy.favorite || copy.duration || keep.duration || (copy.live && !keep.live)) return false;
  if (copy.description || copy.fullDescription || copy.archived !== keep.archived) return false;
  if (sensitive.has(copy.dedupKey)) return false;
  if ((albums.get(copy.dedupKey) ?? []).some((a) => a.shared)) return false;
  if (Math.abs(copy.ts - keep.ts) > 1000) return false;
  if (!stem(copy.name) || stem(copy.name) !== stem(keep.name)) return false;
  if (!copy.size || !keep.size || !looksSame(copy, keep, looks)) return false;
  const smaller = pixels(copy) <= pixels(keep) * 0.9 && copy.size <= keep.size;
  const squeezed = pixels(copy) === pixels(keep) && copy.size <= keep.size * 0.9;
  return smaller || squeezed;
}

function bitsApart(a, b) {
  let n = 0;
  for (let i = 0; i < 4; i++) for (let x = a[i] ^ b[i]; x; x &= x - 1) n++;
  return n;
}

/** Pairs that look the same, whatever their date. */
function findPairs(items, looks) {
  const pairs = [];
  const buckets = new Map();
  for (const item of items) {
    const look = looks.get(item.mediaKey);
    if (!look || flat(look)) continue;
    const seen = new Set();
    // The fingerprint check is cheap and rules out nearly everything.
    const close = (other) => bitsApart(look.hash, looks.get(other.mediaKey).hash) <= 10;
    look.hash.forEach((part, band) => {
      const key = band * 65536 + part;
      const bucket = buckets.get(key) ?? [];
      for (const other of bucket.slice(-400)) {
        if (close(other) && !seen.has(other) && looksSame(item, other, looks)) {
          pairs.push([other, item]);
          seen.add(other);
        }
      }
      bucket.push(item);
      buckets.set(key, bucket);
    });
  }
  return pairs;
}

function cluster(items, pairs) {
  const parent = new Map(items.map((i) => [i, i]));
  const find = (i) => {
    while (parent.get(i) !== i) {
      parent.set(i, parent.get(parent.get(i)));
      i = parent.get(i);
    }
    return i;
  };
  for (const [a, b] of pairs) parent.set(find(a), find(b));
  const groups = new Map();
  for (const [a, b] of pairs) for (const i of [a, b]) groups.set(find(i), (groups.get(find(i)) ?? new Set()).add(i));
  return [...groups.values()].map((g) => [...g]);
}

function bursts(items, looks) {
  const groups = [];
  let open = [];
  for (const item of [...items].sort((a, b) => a.ts - b.ts)) {
    const look = looks.get(item.mediaKey);
    if (item.duration || !look || flat(look)) continue;
    open = open.filter((g) => item.ts - g[0].ts <= 60e3);
    const home = open.find((g) => sameShape(g[0], item) && difference(looks.get(g[0].mediaKey), look).avg <= 14);
    if (home) home.push(item);
    else {
      const g = [item];
      open.push(g);
      groups.push(g);
    }
  }
  return groups.filter((g) => g.length > 1);
}

export function categoryOf(item, { looks, found, cutoff }) {
  const look = looks.get(item.mediaKey);
  const name = item.name ?? '';
  const old = item.ts < cutoff;
  if (/screen[\s_-]?(shot|recording)|bildschirmfoto|captura|schermafbeelding|capture d/i.test(name) || found.screenshot?.has(item.dedupKey)) return old ? 'screenshot' : null;
  if (look && !item.duration && (look.sd < 5 || (look.mean < 12 && look.sd < 10) || look.sharp < 12)) return 'accident';
  if (found.receipt?.has(item.dedupKey)) return old ? 'receipt' : null;
  if (found.throwaway?.has(item.dedupKey)) return old ? 'throwaway' : null;
  if (/^(img|vid)-\d{8}-wa\d+|^fb_img_|^received_|^whatsapp/i.test(name) || found.forwarded?.has(item.dedupKey)) return old ? 'forwarded' : null;
  if (item.duration && item.size >= LARGE_VIDEO) return 'video';
  return null;
}

/**
 * Sorts a library into { auto: [{ item, keep }], cards: [{ id, kind, items, best }] }.
 * ctx: { looks: Map, albums: Map<dedupKey, album[]>, sensitive: Set, found: {kind: Set}, months }
 */
export function analyze(library, ctx, now = Date.now()) {
  const cutoff = now - (ctx.months ?? 6) * MONTH;
  // Trash works by dedupKey, so two entries sharing one are a single photo to Google.
  const unique = [...new Map(library.filter((i) => i.owned && i.dedupKey).map((i) => [i.dedupKey, i])).values()];

  const auto = [];
  const cards = [];
  const used = new Set();

  for (const group of cluster(unique, findPairs(unique, ctx.looks))) {
    group.sort(rank);
    const [keep, ...rest] = group;
    const unsure = [];
    for (const item of rest) {
      if (isSafeCopy(item, keep, ctx)) {
        auto.push({ item, keep });
        used.add(item);
      } else unsure.push(item);
    }
    if (unsure.length) {
      const items = [keep, ...unsure];
      items.forEach((i) => used.add(i));
      cards.push({ id: `copies:${keep.dedupKey}`, kind: 'copies', items, best: keep.dedupKey });
    }
  }

  for (const group of bursts(unique.filter((i) => !used.has(i)), ctx.looks)) {
    group.forEach((i) => used.add(i));
    const best = [...group].sort(
      (a, b) => Number(b.favorite) - Number(a.favorite) || ctx.looks.get(b.mediaKey).sharp - ctx.looks.get(a.mediaKey).sharp
    )[0];
    cards.push({ id: `burst:${group[0].dedupKey}`, kind: 'burst', items: group, best: best.dedupKey });
  }

  for (const item of unique) {
    if (used.has(item) || item.favorite) continue;
    const kind = categoryOf(item, { ...ctx, cutoff });
    if (kind) cards.push({ id: `one:${item.dedupKey}`, kind, items: [item], best: null });
  }

  const gain = (c) => c.items.reduce((s, i) => s + (i.dedupKey === c.best ? 0 : i.freed || 0), 0);
  cards.forEach((c) => (c.gain = gain(c)));
  cards.sort((a, b) => b.gain - a.gain);
  return { auto, cards };
}
