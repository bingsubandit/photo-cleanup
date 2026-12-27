// Decides what happens to each photo. Pure functions, no browser or network.
//
// Item:  { mediaKey, dedupKey, ts, w, h, name, size, freed, favorite, owned, live, duration, description }
// Look:  { hash: [4 x 16-bit], grey: Uint8Array(1024), mean, sd, sharp } from looks.js

export const CATEGORIES = {
  copies: { label: 'Possible copies', hint: 'Looks the same, but something about them needs your eye.' },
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

/** Same picture, as far as a tiny thumbnail can tell. The loose version needs a closer look (see `hold`). */
export function looksSame(a, b, looks, strict = false) {
  const la = looks.get(a.mediaKey);
  const lb = looks.get(b.mediaKey);
  if (!la || !lb || flat(la) || flat(lb) || !sameShape(a, b)) return false;
  if (!!a.duration !== !!b.duration || (a.duration && Math.abs(a.duration - b.duration) > 1000)) return false;
  const d = difference(la, lb);
  return strict ? d.avg <= 4 && d.max <= 28 : d.avg <= 6 && d.max <= 45;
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

const IN_A_ROW = 'May be two shots in a row';
export const CHECK = 'Not compared up close yet';
export const pairKey = (copy, keep) => `${copy.mediaKey}|${keep.mediaKey}`;
const edited = (name) => stem(name).replace(/([-_ ](edited|edit|bearbeitet|collage|effects|bw)|~\d+)+$/, '');

/** Same name, same second: a copy without any further proof. */
function obvious(copy, keep, looks) {
  const sameName = stem(copy.name) && stem(copy.name) === stem(keep.name);
  return !!sameName && !copy.duration && Math.abs(copy.ts - keep.ts) <= 1000 && looksSame(copy, keep, looks, true);
}

/**
 * Why `copy` can't go without asking, or null when it can.
 * CHECK means the two pictures must first be compared in detail; ctx.checked holds the outcomes.
 */
export function hold(copy, keep, ctx) {
  const { looks, albums, sensitive, checked = new Map() } = ctx;
  if (!looksSame(copy, keep, looks)) return 'Only roughly alike';
  if (copy.favorite) return 'Both are favourites';
  if ((albums.get(copy.dedupKey) ?? []).some((a) => a.shared)) return 'In a shared album';
  if (sensitive.has(copy.dedupKey)) return 'Might be an ID, warranty or tax paper';
  if (pixels(copy) > pixels(keep) || (pixels(copy) === pixels(keep) && copy.size > keep.size)) return 'The favourite is the lower-quality one';
  if (copy.live && !keep.live) return 'Only this copy has motion';
  if (keep.archived && !copy.archived) return 'The better one is archived';
  const text = (i) => i.fullDescription || i.description || '';
  if (text(copy) && text(copy) !== text(keep)) return 'Only this copy has its description';
  if (stem(copy.name) !== stem(keep.name) && edited(copy.name) === edited(keep.name)) return 'One is an edited version';

  if (obvious(copy, keep, looks)) return null;
  const sameSize = pixels(copy) === pixels(keep);
  if (sameSize && copy.size && copy.size === keep.size && looksSame(copy, keep, looks, true)) return null;
  // Two shots seconds apart can be near-identical, and only one of them may have the open eyes.
  const gap = Math.abs(copy.ts - keep.ts);
  if (sameSize && gap > 0 && gap <= 60e3 && stem(copy.name) !== stem(keep.name)) return IN_A_ROW;
  // A video's thumbnail says little about the rest of it.
  if (copy.duration && Math.abs(copy.duration - keep.duration) > 100) return 'Video lengths differ slightly';
  const verdict = checked.get(pairKey(copy, keep));
  if (verdict === undefined) return CHECK;
  return verdict ? null : 'Small details differ';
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
 * Sorts a library into { auto: [{ item, keep }], cards: [{ id, kind, items, best }], toCheck: [{ item, keep }] }.
 * ctx: { looks: Map, albums: Map<dedupKey, album[]>, sensitive: Set, found: {kind: Set}, months,
 *        checked: Map<pairKey, boolean>, settled: Set<card id>, apart: Set<dedupKey>[] }
 */
export function analyze(library, ctx, now = Date.now()) {
  const cutoff = now - (ctx.months ?? 6) * MONTH;
  // Trash works by dedupKey, so two entries sharing one are a single photo to Google.
  const unique = [...new Map(library.filter((i) => i.owned && i.dedupKey).map((i) => [i.dedupKey, i])).values()];

  const auto = [];
  const cards = [];
  const used = new Set();

  const toCheck = [];
  const { settled = new Set(), apart = [] } = ctx;
  for (const group of cluster(unique, findPairs(unique, ctx.looks))) {
    group.sort(rank);
    const [keep, ...rest] = group;
    const id = `copies:${keep.dedupKey}`;
    const unsure = [];
    const why = {};
    for (const item of rest) {
      let reason = hold(item, keep, ctx);
      // What someone chose to keep stays kept, whatever the rules say now.
      const chosen = apart.some((keys) => keys.has(item.dedupKey) && keys.has(keep.dedupKey));
      if (chosen || (settled.has(id) && !obvious(item, keep, ctx.looks))) reason = 'You kept both';
      if (reason === null) {
        auto.push({ item, keep });
        used.add(item);
        continue;
      }
      if (reason === CHECK) toCheck.push({ item, keep });
      unsure.push(item);
      why[item.dedupKey] = reason;
    }
    if (unsure.length) {
      const items = [keep, ...unsure];
      items.forEach((i) => used.add(i));
      // Separate shots aren't copies of each other, so sharpness decides, not file size.
      const sharp = (i) => ctx.looks.get(i.mediaKey).sharp;
      const best = keep.favorite ? keep : unsure.filter((i) => why[i.dedupKey] === IN_A_ROW).reduce((b, i) => (sharp(i) > sharp(b) * 1.2 ? i : b), keep);
      cards.push({ id, kind: 'copies', items, best: best.dedupKey, why });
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
  return { auto, cards, toCheck };
}
