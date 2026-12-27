import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, pairKey, stem } from '../docs/js/analyze.js';
import { execute } from '../docs/ext/execute.js';
import { all } from '../docs/ext/google.js';
import { libraryItem } from '../docs/ext/parse.js';

const NOW = Date.UTC(2026, 0, 1);
const TAKEN = Date.UTC(2024, 0, 1);
let n = 0;
const photo = (o = {}) => ({
  mediaKey: `m${++n}`, dedupKey: `d${n}`, ts: TAKEN, created: TAKEN, w: 4000, h: 3000, name: 'IMG_1.jpg', size: 5e6, freed: 5e6,
  owned: true, favorite: false, live: false, archived: false, duration: null, description: '', fullDescription: '', ...o,
});
const look = (seed = 1, o = {}) => {
  const grey = Uint8Array.from({ length: 1024 }, (_, i) => (Math.imul(i + 1, seed * 7919) >>> 3) % 200);
  return { grey, mean: 100, sd: 50, sharp: 500, hash: [seed, seed + 1, seed + 2, seed + 3], ...o };
};
const small = { w: 1600, h: 1200, size: 5e5, name: 'IMG_1 (1).jpg' };
function run(items, looks, o = {}) {
  return analyze(items, { looks: new Map(items.map((i, k) => [i.mediaKey, looks[k]])), albums: new Map(), sensitive: new Set(), found: {}, months: 6, ...o }, NOW);
}
const pair = (copy = {}, o = {}, looks = [look(), look()]) => {
  const items = [photo(), photo({ ...small, ...copy })];
  return run(items, looks, typeof o === 'function' ? o(items) : o);
};

test('a smaller copy with the same picture, name and time goes automatically', () => {
  const { auto, cards } = pair();
  assert.equal(auto.length, 1);
  assert.equal(auto[0].item.w, 1600);
  assert.equal(auto[0].keep.w, 4000);
  assert.equal(cards.length, 0);
});

for (const [why, copy, ctx] of [
  ['a favourite', { favorite: true }],
  ['an edited name', { name: 'IMG_1-edited.jpg' }],
  ['a description', { description: 'Grandma' }],
  ['a live photo with a still original', { live: true }],
  ['a shared album', {}, (i) => ({ albums: new Map([[i[1].dedupKey, [{ key: 'a', shared: true }]]]) })],
  ['a sensitive search hit', {}, (i) => ({ sensitive: new Set([i[1].dedupKey]) })],
]) test(`never automatic: ${why}`, () => assert.equal(pair(copy, ctx).auto.length, 0));

// These need the detailed comparison first, and its answer decides.
for (const [what, copy] of [
  ['renamed', { name: 'IMG-20240101-WA0001.jpg' }],
  ['saved on another day', { name: 'photo.jpg', ts: TAKEN + 40 * 864e5 }],
  ['the same quality', { w: 4000, h: 3000, size: 4.9e6, name: 'x.jpg' }],
  ['without a known size', { size: null, name: 'x.jpg' }],
]) test(`a copy that is ${what} goes once compared`, () => {
  const items = [photo(), photo({ ...small, ...copy })];
  const looks = [look(), look()];
  const first = run(items, looks);
  assert.equal(first.auto.length, 0);
  assert.equal(first.toCheck.length, 1);
  const key = pairKey(items[1], items[0]);
  assert.equal(run(items, looks, { checked: new Map([[key, true]]) }).auto.length, 1);
  const no = run(items, looks, { checked: new Map([[key, false]]) });
  assert.equal(no.auto.length + no.toCheck.length, 0);
  assert.equal(no.cards.length, 1);
});
test('an identical upload goes without a comparison', () => {
  assert.equal(pair({ w: 4000, h: 3000, size: 5e6, name: 'other.jpg', ts: TAKEN + 9e8 }).auto.length, 1);
});
test('two shots seconds apart are never automatic', () => {
  const r = pair({ w: 4000, h: 3000, size: 4.9e6, name: 'IMG_2.jpg', ts: TAKEN + 3000 });
  assert.equal(r.auto.length + r.toCheck.length, 0);
});
test('of two shots in a row, the sharper one is kept', () => {
  const items = [photo({ size: 6e6 }), photo({ name: 'IMG_2.jpg', ts: TAKEN + 3000 })];
  const { cards } = run(items, [look(1, { sharp: 100 }), look(1, { sharp: 500 })]);
  assert.equal(cards[0].best, items[1].dedupKey);
});
test('photos someone chose to keep together stay together', () => {
  const items = [photo(), photo({ ...small, name: 'x.jpg' })];
  const checked = new Map([[pairKey(items[1], items[0]), true]]);
  const looks = [look(), look()];
  assert.equal(run(items, looks, { checked, settled: new Set([`copies:${items[0].dedupKey}`]) }).auto.length, 0);
  assert.equal(run(items, looks, { checked, apart: [new Set(items.map((i) => i.dedupKey))] }).auto.length, 0);
});

test('photos of other people are never suggested', () => {
  const r = pair({ owned: false });
  assert.equal(r.auto.length + r.cards.length, 0);
});
test('two entries with one dedupKey are one photo', () => {
  const a = photo();
  const r = run([a, photo({ ...small, dedupKey: a.dedupKey })], [look(), look()]);
  assert.equal(r.auto.length + r.cards.length, 0);
});
test('a small local change is not the same picture', () => {
  const changed = look();
  for (let i = 0; i < 12; i++) changed.grey[i] = 255 - changed.grey[i];
  assert.equal(pair({}, {}, [look(), changed]).auto.length, 0);
});
test('screenshots wait until they are old enough', () => {
  const shot = (ts) => run([photo({ name: 'Screenshot_1.png', ts })], [look()]).cards.length;
  assert.equal(shot(TAKEN), 1);
  assert.equal(shot(NOW - 864e5), 0);
});
test('favourites are not suggested on their own', () => {
  assert.equal(run([photo({ name: 'Screenshot_1.png', favorite: true })], [look()]).cards.length, 0);
});
test('stem drops copy markers only', () => {
  assert.equal(stem('IMG_1 (2).JPG'), 'img_1');
  assert.equal(stem('IMG_1~2.jpg'), 'img_1~2');
});
test('unknown ownership counts as not owned', () => {
  assert.equal(libraryItem(['k', ['u', 1, 1], 1, 'd', 0, 1]).owned, false);
});

test('reading a list fails when it stops halfway', async () => {
  const pages = { null: { items: [1], next: 'a' }, a: { items: [], next: null } };
  await assert.rejects(all(async (p) => pages[p]));
  assert.deepEqual(await all(async (p) => pages[p], { allowEmptyEnd: true }), [1]);
});

function fake({ favourites = [], trash = [], refuse = [], lose = [], albumFails = false } = {}) {
  const state = new Set(trash);
  const calls = [];
  return {
    calls, state,
    google: {
      all,
      favorites: async () => ({ items: favourites.map((dedupKey) => ({ dedupKey })), next: null }),
      trash: async () => ({ items: [...state].map((dedupKey) => ({ dedupKey })), next: null }),
      addToAlbum: async (_, keys, album) => {
        calls.push(['album', album, keys]);
        if (albumFails) throw new Error('no');
      },
      moveToTrash: async (_, keys) => {
        calls.push(['trash', keys]);
        if (keys.some((k) => refuse.includes(k))) throw Object.assign(new Error('refused'), { rejected: true });
        keys.filter((k) => !lose.includes(k)).forEach((k) => state.add(k));
      },
    },
  };
}
const planOf = (...keys) => ({ account: 'a', items: keys.map((k) => (typeof k === 'string' ? { dedupKey: k, keeper: null, albums: [] } : k)) });
const go = (plan, f, o = {}) => execute(plan, { google: f.google, trial: false, log: async () => {}, wait: async () => {}, ...o });

test('favourites are spared even if they were planned', async () => {
  const f = fake({ favourites: ['x'] });
  const r = await go(planOf('x', 'y'), f);
  assert.deepEqual(r.done, ['y']);
  assert.ok(!f.state.has('x'));
});
test('a copy stays when its original is in trash or going there', async () => {
  const copy = (k) => ({ dedupKey: `c-${k}`, keeper: { dedupKey: k, mediaKey: k }, albums: [] });
  const r = await go(planOf(copy('gone'), copy('going'), 'going'), fake({ trash: ['gone'] }));
  assert.deepEqual(r.done, ['going']);
});
test('the first batch is limited and unlocks the next', async () => {
  const f = fake();
  const r = await go(planOf(...Array.from({ length: 25 }, (_, i) => `k${i}`)), f, { trial: true });
  assert.equal(r.done.length, 10);
  assert.equal(r.held, 15);
  assert.equal(r.trialPassed, true);
});
test('photos that never reach trash are not reported as done', async () => {
  const r = await go(planOf('a', 'b'), fake({ lose: ['b'] }), { trial: true });
  assert.deepEqual(r.done, ['a']);
  assert.equal(r.trialPassed, false);
});
test('refused photos are singled out', async () => {
  const r = await go(planOf('a', 'b', 'c', 'd'), fake({ refuse: ['c'] }));
  assert.deepEqual(r.done.sort(), ['a', 'b', 'd']);
  assert.equal(r.skipped[0].key, 'c');
});
test('albums come before trash, and a failure there stops the trash', async () => {
  const item = { dedupKey: 'c', keeper: { dedupKey: 'k', mediaKey: 'mk' }, albums: ['trip'] };
  const ok = fake();
  await go(planOf(item), ok);
  assert.deepEqual(ok.calls, [['album', 'trip', ['mk']], ['trash', ['c']]]);
  const bad = fake({ albumFails: true });
  assert.deepEqual((await go(planOf(item), bad)).done, []);
  assert.equal(bad.state.size, 0);
});
