import { call, isDemo } from './bridge.js';
import { analyze, CATEGORIES } from './analyze.js';
import { checkPairs, readLibrary, readLooks } from './scan.js';
import { openStore } from './db.js';
import { bytes, day, plural } from './format.js';

const DAY = 864e5;
const MAX_PLAN = 2000;
const RULES = 2; // raise when more goes automatically, so an old approval doesn't cover it
const view = document.getElementById('view');

const s = {
  account: null, store: null, error: null,
  library: null, looks: new Map(), decisions: new Map(),
  auto: [], cards: [], toCheck: [], checked: new Map(), byKey: new Map(),
  settings: { months: 6, autoApproved: false, kept: [], apart: [] }, // kept: never suggest these again. apart: groups kept side by side.
  scanning: null, applying: false, session: null,
};

// ---------- small helpers ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else if (v !== null && v !== false) el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

let toastTimer;
function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 4000);
}

// ---------- thumbnails ----------

const thumbCache = new Map();
let waiting = [];

function thumb(item, size) {
  const key = `${item.mediaKey}@${size}`;
  if (!thumbCache.has(key)) {
    if (thumbCache.size > 600) thumbCache.delete(thumbCache.keys().next().value);
    thumbCache.set(key, new Promise((done) => {
      if (!waiting.length) setTimeout(flushThumbs, 15);
      waiting.push({ item, size, done });
    }));
  }
  return thumbCache.get(key);
}

async function flushThumbs() {
  const batch = waiting;
  waiting = [];
  const sizes = Map.groupBy(batch, (b) => b.size);
  for (const [size, group] of sizes) {
    for (let i = 0; i < group.length; i += 30) loadThumbs(group.slice(i, i + 30), size);
  }
}

async function loadThumbs(group, size) {
  const get = (list) => call('thumbs', { account: s.account, urls: list.map((g) => g.item.thumb), size }).catch(() => list.map(() => null));
  const got = await get(group);
  group.forEach(async (g, i) => {
    let src = got[i];
    if (!src) {
      // Google's image addresses expire. Ask for a new one, once.
      const url = await call('freshThumb', { account: s.account, key: g.item.mediaKey }).catch(() => null);
      if (url) {
        g.item.thumb = url;
        [src] = await get([g]);
      }
    }
    if (!src) thumbCache.delete(`${g.item.mediaKey}@${size}`);
    g.done(src);
  });
}

const lazy = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) {
    lazy.unobserve(e.target);
    e.target.load();
  }
}, { rootMargin: '300px' });

/** A picture, or for videos a still that turns into the playing video once it has loaded. */
function image(item, size, { now = false, onstate = () => {} } = {}) {
  const img = h('img', { alt: item.name || `Photo from ${day(item.ts)}`, draggable: false });
  img.load = async () => {
    const src = await thumb(item, size);
    if (src) img.src = src;
    else img.alt = 'Preview unavailable';
  };
  if (now) img.load();
  else lazy.observe(img);
  if (item.duration) {
    img.start = () => play(item, img, now && size > 400, onstate);
    onScreen.observe(img);
  }
  return img;
}

// ---------- videos ----------

const SMALL = 4e6; // bytes to load for a tile
const LARGE = 16e6; // and for the swipe card
const clips = new Map();
const line = [];
let loading = 0;

function pump() {
  while (loading < 2 && line.length) {
    const job = line.shift();
    if (!job.wanted()) {
      job.done(null);
      continue;
    }
    loading++;
    job.run().then(job.done, job.fail).finally(() => {
      loading--;
      pump();
    });
  }
}

async function fetchClip(item, cap) {
  const get = () => call('video', { account: s.account, url: item.thumb, cap });
  const res = await get().catch(async (e) => {
    const url = await call('freshThumb', { account: s.account, key: item.mediaKey }).catch(() => null);
    if (!url || url === item.thumb) throw e;
    item.thumb = url;
    return get();
  });
  const raw = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0));
  return { url: URL.createObjectURL(new Blob([raw], { type: res.type })), truncated: res.truncated };
}

/** Loads a clip once. `wanted` drops it from the line when its card is gone by then. */
function clip(item, large, wanted) {
  const key = `${item.mediaKey}@${large ? LARGE : SMALL}`;
  if (!clips.has(key)) {
    const job = new Promise((done, fail) => {
      line[large ? 'unshift' : 'push']({ wanted, done, fail, run: () => fetchClip(item, large ? LARGE : SMALL) });
      pump();
    });
    clips.set(key, job);
    const forget = () => clips.delete(key);
    job.then((c) => c ?? forget(), forget);
    if (clips.size > 30) {
      const [old, first] = clips.entries().next().value;
      clips.delete(old);
      first.then((c) => c && URL.revokeObjectURL(c.url), () => {});
    }
  }
  return clips.get(key);
}

// Videos play only while they can be seen.
const onScreen = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    target.visible = isIntersecting;
    if (target.tagName === 'VIDEO') isIntersecting && !target.held ? target.play().catch(() => {}) : target.pause();
    else if (isIntersecting) target.start();
  }
}, { threshold: 0.25 });

async function play(item, img, large, onstate) {
  if (img.starting) return;
  img.starting = true;
  onstate('Loading video…');
  let got;
  try {
    got = await clip(item, large, () => img.isConnected && img.visible);
  } catch (e) {
    onStillOnly(img, onstate, e.message);
    return;
  }
  img.starting = false;
  if (!got || !img.isConnected) return;
  const video = h('video', { muted: true, loop: true, playsInline: true, src: got.url, poster: img.src, 'aria-label': img.alt });
  let shown = false;
  video.addEventListener('loadeddata', () => {
    if (shown || !img.isConnected) return;
    shown = true;
    onScreen.unobserve(img);
    img.replaceWith(video);
    onScreen.observe(video);
    onstate(got.truncated ? 'Playing the first part.' : '', video);
  });
  video.addEventListener('error', () => {
    // A cut-off file can end in an error instead of looping.
    if (shown && got.truncated && video.currentTime > 1) {
      video.load();
      video.play().catch(() => {});
    } else {
      if (shown) video.replaceWith(img);
      onStillOnly(img, onstate, 'This browser could not play the video.');
    }
  });
}

function onStillOnly(img, onstate, why) {
  onScreen.unobserve(img);
  img.title = why;
  onstate(why);
}

/** Sound, pause and position for the video on the swipe card. */
function videoControls(video) {
  const pause = h('button', { onclick: () => {
    video.held = !video.paused;
    if (video.held) video.pause();
    else video.play();
    pause.textContent = video.held ? 'Play' : 'Pause';
  } }, 'Pause');
  const sound = h('button', { onclick: () => {
    video.muted = !video.muted;
    sound.textContent = video.muted ? 'Sound on' : 'Mute';
  } }, 'Sound on');
  const seek = h('input', { type: 'range', min: 0, max: 1, step: 0.001, value: 0, 'aria-label': 'Position in video' });
  const length = () => (Number.isFinite(video.duration) ? video.duration : 0);
  seek.addEventListener('input', () => { if (length()) video.currentTime = seek.value * length(); });
  // The arrow keys belong to swiping.
  seek.addEventListener('change', () => seek.blur());
  video.addEventListener('timeupdate', () => { if (length()) seek.value = video.currentTime / length(); });
  return [pause, sound, seek];
}

// ---------- data ----------

const saveMeta = (key, value) => s.store.put('meta', [[key, value]]);
const saveSettings = () => saveMeta('settings', s.settings);

function refresh() {
  if (!s.library) return;
  const kept = new Set(s.settings.kept);
  const apart = [...s.settings.apart, ...[...s.decisions.values()].filter((d) => d.action === 'done' && d.kept?.length > 1).map((d) => d.kept)];
  const settled = new Set([...s.decisions].filter(([, d]) => d.action === 'done').map(([id]) => id));
  const { auto, cards, toCheck } = analyze(s.library.items.filter((i) => !kept.has(i.dedupKey)), {
    looks: s.looks, albums: s.library.albums, sensitive: s.library.sensitive, found: s.library.found, months: s.settings.months,
    checked: s.checked, settled, apart: apart.map((keys) => new Set(keys)),
  });
  s.auto = auto;
  s.cards = cards;
  s.toCheck = toCheck;
  s.byKey = new Map(s.library.items.map((i) => [i.dedupKey, i]));
}

const undecided = (kind) => s.cards.filter((c) => (!kind || c.kind === kind) && (s.decisions.get(c.id)?.action ?? 'later') === 'later');
const albumsOf = (item) => s.library.albums.get(item.dedupKey) ?? [];
const isSensitive = (item) => s.library.sensitive.has(item.dedupKey);
const scanAge = () => Date.now() - (s.library?.scannedAt ?? 0);

/** Everything waiting to be trashed, as the extension wants it. */
function bin() {
  const out = new Map();
  const add = (item, reason, keep, source) => {
    const has = new Set(keep ? albumsOf(keep).map((a) => a.key) : []);
    out.set(item.dedupKey, {
      item, source,
      plan: {
        dedupKey: item.dedupKey, thumb: item.thumb, name: item.name, freed: item.freed, reason,
        keeper: keep ? { dedupKey: keep.dedupKey, mediaKey: keep.mediaKey } : null,
        albums: keep ? albumsOf(item).filter((a) => !a.shared && !has.has(a.key)).map((a) => a.key) : [],
      },
    });
  };
  if (s.settings.autoApproved) for (const { item, keep } of s.auto) add(item, 'Copy', keep, 'auto');
  for (const [id, d] of s.decisions) {
    if (d.action !== 'done') continue;
    const keep = s.byKey.get(d.keeper) ?? null;
    for (const key of d.trash) if (s.byKey.has(key)) add(s.byKey.get(key), CATEGORIES[d.kind].label, d.kind === 'copies' ? keep : null, id);
  }
  return [...out.values()];
}

async function decide(card, action, trash = []) {
  const kept = card.items.filter((i) => !trash.includes(i.dedupKey));
  const best = kept.find((i) => i.dedupKey === card.best) ?? kept[0];
  const d = { action, trash, kept: kept.map((i) => i.dedupKey), kind: card.kind, keeper: best?.dedupKey ?? null, size: card.items.length, at: Date.now() };
  s.decisions.set(card.id, d);
  await s.store.put('decisions', [[card.id, d]]);
}

async function undecide(id) {
  s.decisions.delete(id);
  await s.store.del('decisions', [id]);
}

// ---------- connect and scan ----------

async function connect(open) {
  s.error = null;
  try {
    const { account } = await call('status', { open });
    if (account !== s.account) {
      s.account = account;
      s.store = await openStore(account);
      const [library, settings, looks, decisions, checked] = await Promise.all([s.store.get('meta', 'library'), s.store.get('meta', 'settings'), s.store.map('looks'), s.store.map('decisions'), s.store.get('meta', 'checked')]);
      Object.assign(s, { library: library ?? null, looks, decisions, checked: checked ?? new Map() });
      Object.assign(s.settings, settings);
      if (s.settings.rules !== RULES) {
        Object.assign(s.settings, { rules: RULES, autoApproved: false });
        await saveSettings();
      }
      refresh();
    }
  } catch (e) {
    s.error = e;
  }
  render();
  if (!s.error && s.toCheck.length) scan('check');
}

/** full: everything. looks: photos not seen yet. check: only compare likely copies. */
async function scan(mode) {
  if (s.scanning || s.applying) return;
  s.scanning = { text: 'Starting…', part: null, stop: false };
  render();
  const progress = (text, part = null) => {
    Object.assign(s.scanning, { text, part });
    const t = document.getElementById('scan-text');
    if (t) t.textContent = text;
    const bar = document.getElementById('scan-bar');
    if (bar && part !== null) bar.value = part;
  };
  try {
    if (mode === 'full') {
      const library = await readLibrary(call, s.account, progress);
      await saveMeta('library', library);
      s.library = library;
      // A new library can hold new copies, so the sample needs a fresh look.
      s.settings.autoApproved = false;
      await saveSettings();
    }
    const stopped = () => s.scanning.stop;
    const failed = mode === 'check' ? 0 : await readLooks(call, s.account, s.library.items, s.looks, {
      progress, stopped, save: (rows) => s.store.put('looks', rows),
    });
    progress('Sorting…', 1);
    await new Promise((r) => setTimeout(r, 30));
    refresh();
    const before = s.auto.length;
    if (s.toCheck.length && !stopped()) {
      await checkPairs(call, s.account, s.toCheck, s.checked, { progress, stopped, save: () => saveMeta('checked', s.checked) });
      refresh();
    }
    if (s.auto.length > before && s.settings.autoApproved) {
      s.settings.autoApproved = false;
      await saveSettings();
    }
    if (failed) toast(`${plural(failed, 'photo')} could not be previewed. They are left alone unless Google's search or the file name picks them up.`);
  } catch (e) {
    toast(e.message);
    refresh();
  }
  s.scanning = null;
  render();
}

// ---------- views ----------

const go = (hash) => {
  if (location.hash === hash) render();
  else location.hash = hash;
};

function connectView() {
  const missing = s.error?.code === 'missing';
  return [
    h('h1', {}, 'Clear out Google Photos, one swipe at a time'),
    h('p', {}, 'Finds duplicates, old screenshots, receipts and bad shots. Your photos stay in this browser, and nothing goes to trash until you confirm it.'),
    s.error && h('p', { className: 'note', role: 'alert' }, s.error.message),
    missing && h('ol', { className: 'steps' },
      h('li', {}, 'On a computer, download photo-cleanup.zip from ', h('a', { href: 'https://github.com/bingsubandit/photo-cleanup/releases/latest', target: '_blank', rel: 'noopener' }, 'the latest release'), ' and unzip it.'),
      h('li', {}, 'In Chrome, open chrome://extensions and turn on Developer mode.'),
      h('li', {}, 'Choose Load unpacked and pick the unzipped photo-cleanup folder.'),
      h('li', {}, 'Open Google Photos in a tab, sign in, then come back and connect.')),
    h('div', { className: 'row' },
      h('button', { className: 'primary', onclick: () => connect(true) }, 'Connect to Google Photos'),
      h('button', { onclick: () => (location.search = '?demo') }, 'Try the demo')),
  ];
}

function scanPanel() {
  if (!s.scanning) return null;
  const { text, part } = s.scanning;
  return h('div', { className: 'note' },
    h('p', { id: 'scan-text' }, text),
    h('progress', { id: 'scan-bar', max: 1, ...(part === null ? {} : { value: part }), 'aria-label': 'Scan progress' }),
    h('div', { className: 'row' },
      h('span', { className: 'muted' }, 'Keep this page and the Google Photos tab open.'),
      part !== null && h('button', { onclick: () => { s.scanning.stop = true; } }, 'Pause and use what is done')));
}

function homeView() {
  if (!s.account) return connectView();
  if (!s.library) return [
    h('h1', {}, 'Ready to scan'),
    h('p', {}, `Connected as ${s.account}. The first scan looks at every photo, so a big library takes a while. You can pause and carry on later.`),
    scanPanel() ?? h('button', { className: 'primary', onclick: () => scan('full') }, 'Scan my library'),
  ];

  const waitingCards = undecided();
  const pending = bin();
  const autoGain = s.auto.reduce((n, a) => n + a.item.freed, 0);
  const cardGain = waitingCards.reduce((n, c) => n + c.gain, 0);
  const unseen = s.library.items.filter((i) => i.thumb && !s.looks.has(i.mediaKey)).length;
  const kinds = Object.entries(CATEGORIES).map(([kind, c]) => ({ kind, ...c, cards: undecided(kind) })).filter((k) => k.cards.length);
  const held = [...Map.groupBy(undecided('copies'), mainReason)].sort((a, b) => b[1].length - a[1].length);
  const start = (label, session) => h('button', { onclick: () => startSession(session) }, label);

  return [
    h('h1', {}, waitingCards.length || s.auto.length ? `Up to ${bytes(autoGain + cardGain)} to win back` : 'All clear'),
    h('p', { className: 'muted' }, `${plural(s.library.items.length, 'item')} scanned on ${day(s.library.scannedAt)} for ${s.account}. Photos that don't count towards your storage add nothing to the total.`),
    scanPanel(),
    s.auto.length > 0 && [
      h('h2', {}, 'Copies'),
      h('ul', { className: 'list' }, h('li', {},
        h('span', { className: 'grow' }, h('strong', {}, `${s.auto.length.toLocaleString('en')} with an equal or better original`),
          h('span', { className: 'muted' }, s.settings.autoApproved ? 'Approved and waiting in the bin.' : 'Check a sample, then they all go in one step.')),
        h('span', { className: 'num' }, bytes(autoGain)),
        h('button', { className: s.settings.autoApproved ? '' : 'primary', onclick: () => go('#copies') }, s.settings.autoApproved ? 'View' : 'Check a sample'))),
    ],
    held.length > 0 && [
      h('h2', {}, 'Copies that need your eye'),
      h('p', { className: 'muted' }, 'Grouped by why they were held back. Look over a group and bin it in one go.'),
      h('ul', { className: 'list' }, held.map(([why, cards]) => h('li', {},
        h('strong', { className: 'grow' }, why),
        h('span', { className: 'num' }, cards.length.toLocaleString('en')),
        h('span', { className: 'num muted' }, bytes(cards.reduce((n, c) => n + c.gain, 0))),
        h('button', { onclick: () => go(`#held/${encodeURIComponent(why)}`), 'aria-label': `Review together: ${why}` }, 'Review together')))),
    ],
    kinds.length > 0 && [
      h('h2', {}, 'Your call'),
      h('div', { className: 'row' }, start('50 swipes', { limit: 50 }), start('Free 1 GB', { goal: 1e9 }), start('Go through everything', {})),
      h('ul', { className: 'list' }, kinds.map((k) => h('li', {},
        h('span', { className: 'grow' }, h('strong', {}, k.label), h('span', { className: 'muted' }, k.hint)),
        h('span', { className: 'num' }, k.cards.length.toLocaleString('en')),
        h('span', { className: 'num muted' }, bytes(k.cards.reduce((n, c) => n + c.gain, 0))),
        h('button', { onclick: () => startSession({ kind: k.kind }), 'aria-label': `Swipe through ${k.label}` }, 'Swipe'),
        h('button', { style: k.cards[0].items.length > 1 ? 'visibility: hidden' : '', onclick: () => go(`#grid/${k.kind}`), 'aria-label': `Show ${k.label} as a grid` }, 'Grid')))),
    ],
    pending.length > 0 && h('div', { className: 'row' }, h('button', { className: 'danger', onclick: () => go('#bin') }, `Review ${plural(pending.length, 'photo')} in the bin`)),
    h('h2', {}, 'Scan'),
    h('div', { className: 'row' },
      h('label', {}, 'Suggest screenshots, receipts and forwards older than ',
        h('select', { onchange: async (e) => { s.settings.months = Number(e.target.value); await saveSettings(); refresh(); render(); } },
          [[1, '1 month'], [6, '6 months'], [12, '1 year'], [24, '2 years']].map(([v, t]) => h('option', { value: v, selected: v === s.settings.months }, t))))),
    !s.scanning && h('div', { className: 'row' },
      s.toCheck.length > 0 && h('button', { onclick: () => scan('check') }, `Compare ${s.toCheck.length.toLocaleString('en')} likely copies`),
      unseen > 0 && h('button', { onclick: () => scan('looks') }, `Carry on (${unseen.toLocaleString('en')} photos not looked at)`),
      h('button', { onclick: () => scan('full') }, 'Scan again')),
  ];
}

const mainReason = (card) => Object.values(card.why)[0];
const HELD_PAGE = 100;

function heldView(arg = '') {
  const why = decodeURIComponent(arg);
  const all = undecided('copies').filter((c) => mainReason(c) === why);
  if (!all.length) return [h('h1', {}, 'Nothing left here'), h('button', { onclick: () => go('#home') }, 'Back to overview')];
  const cards = all.slice(0, HELD_PAGE);
  const isShared = (i) => albumsOf(i).some((a) => a.shared);
  const pairs = cards.flatMap((card) => {
    const keep = card.items.find((i) => i.dedupKey === card.best);
    return card.items.filter((i) => i !== keep).map((item) => ({ card, keep, item }));
  });
  const out = new Set(pairs.filter(({ item }) => !item.favorite && !isShared(item) && !isSensitive(item)));
  const apply = async () => {
    buttons.forEach((b) => { b.disabled = true; });
    const n = out.size;
    // Groups where everything stays are left for later.
    for (const [card, list] of Map.groupBy([...out], (p) => p.card)) await decide(card, 'done', list.map((p) => p.item.dedupKey));
    toast(`${plural(n, 'photo')} added to the bin.`);
    render();
    scrollTo(0, 0);
  };
  const buttons = [0, 1].map(() => h('button', { className: 'danger', onclick: apply }));
  const flip = [];
  const count = () => buttons.forEach((b) => {
    b.textContent = `Put ${out.size} in the bin`;
    b.disabled = !out.size;
  });
  const side = (label, i) => h('figure', {}, image(i, 400), h('figcaption', {}, label, h('br'), `${i.w} × ${i.h}, ${bytes(i.size ?? 0)}`, h('br'), i.name, h('br'), new Date(i.ts).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'medium' })));
  const list = pairs.map((p) => {
    const label = h('strong', {});
    const btn = h('button', { disabled: p.item.favorite, onclick: () => { if (!out.delete(p)) out.add(p); paint(); count(); } });
    const paint = () => {
      const trash = out.has(p);
      label.textContent = trash ? 'Trash' : p.item.favorite ? 'Keep (favourite)' : 'Keep';
      label.className = trash ? 'warn' : '';
      btn.textContent = trash ? 'Keep both' : 'Trash this copy';
    };
    flip.push(paint);
    paint();
    const notes = [isShared(p.item) && 'In a shared album. Others lose it too.', isSensitive(p.item) && 'Might be an ID, warranty or tax paper.'].filter(Boolean);
    return h('div', { className: 'pair' }, h('div', {}, side(h('strong', {}, 'Keep'), p.keep), side(label, p.item)), notes.map((t) => h('p', { className: 'warn' }, t)), btn);
  });
  count();
  const markAll = (on) => {
    out.clear();
    if (on) pairs.filter((p) => !p.item.favorite).forEach((p) => out.add(p));
    flip.forEach((f) => f());
    count();
  };
  return [
    h('h1', {}, why),
    h('p', {}, `The better version is on the left. Choose "Keep both" on any pair that isn't a real duplicate.${all.length > HELD_PAGE ? ` Showing ${HELD_PAGE} of ${all.length.toLocaleString('en')}; the next ones follow after this.` : ''}`),
    h('div', { className: 'row' }, buttons[0], h('button', { onclick: () => markAll(true) }, 'Mark all for trash'), h('button', { onclick: () => markAll(false) }, 'Keep all')),
    h('div', { className: 'pairs' }, list),
    h('div', { className: 'row' }, buttons[1]),
  ];
}

let sample = null;
function copiesView() {
  if (!s.auto.length) return [h('h1', {}, 'No clear-cut copies'), h('p', {}, 'Anything less certain is in your swipe pile.')];
  const approved = s.settings.autoApproved;
  if (!sample || sample.of !== s.auto) sample = { of: s.auto, all: false, pairs: [...s.auto].sort(() => Math.random() - 0.5).slice(0, 12) };
  const pairs = sample.all ? s.auto.slice(0, 300) : sample.pairs;
  const keepBoth = async (item) => {
    s.settings.kept.push(item.dedupKey);
    // One wrong match means the rest need a new look.
    s.settings.autoApproved = false;
    await saveSettings();
    refresh();
    render();
  };
  const side = (label, i) => h('figure', {}, image(i, 400), h('figcaption', {}, h('strong', {}, label), h('br'), `${i.w} × ${i.h}, ${bytes(i.size ?? 0)}`, h('br'), i.name || day(i.ts)));
  return [
    h('h1', {}, approved ? 'These copies are in the bin' : 'Do these matches look right?'),
    h('p', {}, `Each pair shows the same picture, and the one to keep is as good or better. ${sample.all || s.auto.length <= 12 ? '' : `This is a random 12 of ${s.auto.length.toLocaleString('en')}. `}Favourites and anything in a shared album are left out.`),
    h('div', { className: 'pairs' }, pairs.map(({ item, keep }) => h('div', { className: 'pair' },
      h('div', {}, side('Keep', keep), side('Trash', item)),
      h('button', { onclick: () => keepBoth(item) }, 'Keep both')))),
    h('div', { className: 'row' },
      !approved && h('button', { className: 'primary', onclick: async () => { s.settings.autoApproved = true; await saveSettings(); go('#bin'); } }, `All good, put ${s.auto.length.toLocaleString('en')} in the bin`),
      approved && h('button', { onclick: async () => { s.settings.autoApproved = false; await saveSettings(); render(); } }, 'Take them out of the bin'),
      !sample.all && s.auto.length > 12 && h('button', { onclick: () => { sample.all = true; render(); } }, 'Show all')),
  ];
}

// ---------- swiping ----------

function startSession({ kind = null, limit = Infinity, goal = Infinity }) {
  const cards = undecided(kind);
  // Cards put off earlier come last.
  const queue = [...cards.filter((c) => !s.decisions.has(c.id)), ...cards.filter((c) => s.decisions.has(c.id))];
  s.session = { queue, at: 0, limit, goal, freed: 0, past: [], offered: new Set() };
  go('#swipe');
}

function habit(kind) {
  const past = [...s.decisions.values()].filter((d) => d.kind === kind && d.size === 1 && d.action !== 'later');
  const trashed = past.filter((d) => d.trash.length).length;
  const left = undecided(kind).filter((c) => c.items.length === 1).length;
  return past.length >= 8 && trashed / past.length >= 0.9 && left >= 5 ? { trashed, total: past.length, left } : null;
}

let act = null; // what the keyboard does on the current card
function swipeView() {
  const q = s.session;
  if (!q) return [h('h1', {}, 'Nothing picked yet'), h('button', { className: 'primary', onclick: () => startSession({}) }, 'Start swiping')];
  const card = q.queue[q.at];
  const undoButton = h('button', { className: 'quiet', disabled: !q.past.length, onclick: undo }, 'Undo', h('kbd', {}, 'Z'));
  if (!card || q.at >= q.limit || q.freed >= q.goal) {
    const n = bin().length;
    return [h('div', { className: 'swipe' },
      h('h1', {}, card ? 'That is this round done' : 'You reached the end'),
      h('p', {}, `${plural(q.at, 'card')} decided, ${bytes(q.freed)} marked for trash.`),
      h('div', { className: 'row' },
        n > 0 && h('button', { className: 'danger', onclick: () => go('#bin') }, `Review ${plural(n, 'photo')} in the bin`),
        card && h('button', { onclick: () => { q.limit = q.goal = Infinity; render(); } }, 'Keep going'), undoButton))];
  }

  q.queue.slice(q.at + 1, q.at + 4).forEach((c) => c.items.slice(0, 6).forEach((i) => thumb(i, c.items.length > 1 ? 400 : 1000)));

  const group = card.items.length > 1;
  const picks = new Set(card.items.filter((i) => i.dedupKey === card.best || i.favorite).map((i) => i.dedupKey));
  const advance = async (action) => {
    act = null;
    const trash = action !== 'trash' ? [] : card.items.filter((i) => !group || !picks.has(i.dedupKey)).map((i) => i.dedupKey);
    const gain = card.items.reduce((n, i) => n + (trash.includes(i.dedupKey) ? i.freed : 0), 0);
    q.past.push({ id: card.id, before: s.decisions.get(card.id), gain });
    q.at++;
    q.freed += gain;
    await decide(card, action === 'later' ? 'later' : 'done', trash);
    render();
  };

  const stage = h('div', { className: 'stage' }, h('span', { className: 'stamp t' }, 'Trash'), h('span', { className: 'stamp k' }, 'Keep'));
  const one = card.items[0];
  const trashLabel = h('span', {});
  const videoBox = h('div', { className: 'video-box', role: 'status' });
  const label = () => {
    const n = card.items.length - picks.size;
    trashLabel.textContent = group ? (n ? `Trash ${n}` : 'Trash none') : 'Trash';
  };
  if (group) {
    stage.append(h('div', { className: 'grid' }, card.items.map((i) => {
      const tag = h('span', { className: 'tag' });
      const btn = h('button', { className: 'pick', onclick: () => {
        if (i.favorite) return toast('This one is a favourite, so it stays.');
        if (!picks.delete(i.dedupKey)) picks.add(i.dedupKey);
        paint();
      } }, image(i, 400, { now: true }), tag, h('figcaption', {}, `${i.w} × ${i.h}, ${bytes(i.size ?? 0)}`, h('br'), day(i.ts)));
      const paint = () => {
        const keep = picks.has(i.dedupKey);
        tag.textContent = i.favorite ? 'Favourite' : keep ? 'Keep' : 'Trash';
        btn.classList.toggle('out', !keep);
        btn.setAttribute('aria-pressed', keep);
        label();
      };
      paint();
      return btn;
    })));
  } else stage.append(image(one, 1000, { now: true, onstate: (text, video) => {
    videoBox.replaceChildren(...(video ? videoControls(video) : []), h('span', { className: 'muted' }, text));
  } }));
  label();
  drag(stage, advance);
  act = advance;

  const shared = card.items.some((i) => albumsOf(i).some((a) => a.shared));
  const names = [...new Set(card.items.flatMap((i) => albumsOf(i).map((a) => a.title)))];
  const offer = habit(card.kind);
  return [h('div', { className: 'swipe' },
    h('div', { className: 'swipe-head' },
      h('strong', {}, CATEGORIES[card.kind].label),
      h('span', { className: 'muted' }, `${q.at + 1} of ${Math.min(q.queue.length, q.limit)}`)),
    offer && !q.offered.has(card.kind) && h('div', { className: 'note' },
      h('p', {}, `You trashed ${offer.trashed} of ${offer.total} here. Go through the other ${offer.left} together?`),
      h('button', { onclick: () => go(`#grid/${card.kind}`) }, 'Show them all'),
      h('button', { className: 'quiet', onclick: () => { q.offered.add(card.kind); render(); } }, 'Not now')),
    stage,
    !group && one.duration && videoBox,
    h('div', { className: 'facts' },
      group ? h('div', {}, 'Tap a photo to switch between keep and trash.') : h('div', {}, [one.name, day(one.ts), bytes(one.size ?? 0), one.duration && `${Math.round(one.duration / 1000)} s video`].filter(Boolean).join(', ')),
      card.why && h('div', {}, `Why you're asked: ${[...new Set(Object.values(card.why))].join(', ').toLowerCase()}.`),
      card.gain === 0 && h('div', { className: 'muted' }, "Doesn't count towards your storage."),
      names.length > 0 && h('div', {}, `In album: ${names.join(', ')}`),
      shared && h('div', { className: 'warn' }, 'In a shared album. Others lose it too.'),
      card.items.some(isSensitive) && h('div', { className: 'warn' }, 'Might be an ID, warranty or tax paper.'),
      !isDemo && h('a', { href: `https://photos.google.com/photo/${encodeURIComponent((card.items.find((i) => i.dedupKey === card.best) ?? one).mediaKey)}`, target: '_blank', rel: 'noopener' }, 'Open in Google Photos')),
    h('div', { className: 'controls' },
      h('button', { className: 'danger', onclick: () => advance('trash') }, trashLabel, h('kbd', {}, '←')),
      h('button', { onclick: () => advance('later') }, 'Later', h('kbd', {}, '↑')),
      h('button', { className: 'primary', onclick: () => advance('keep') }, group ? 'Keep all' : 'Keep', h('kbd', {}, '→'))),
    undoButton)];
}

async function undo() {
  const q = s.session;
  const last = q?.past.pop();
  if (!last) return;
  q.at--;
  q.freed -= last.gain;
  if (last.before) {
    s.decisions.set(last.id, last.before);
    await s.store.put('decisions', [[last.id, last.before]]);
  } else await undecide(last.id);
  render();
}

function drag(stage, advance) {
  let from = null;
  const [t, k] = stage.querySelectorAll('.stamp');
  const reset = () => {
    from = null;
    stage.classList.remove('dragging');
    stage.style.transform = '';
    t.style.opacity = k.style.opacity = 0;
  };
  stage.addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('.pick')) return;
    from = { x: e.clientX, y: e.clientY };
    stage.setPointerCapture(e.pointerId);
    stage.classList.add('dragging');
  });
  stage.addEventListener('pointermove', (e) => {
    if (!from) return;
    const x = e.clientX - from.x;
    const y = Math.min(0, e.clientY - from.y);
    stage.style.transform = `translate(${x}px, ${y}px) rotate(${x / 30}deg)`;
    t.style.opacity = Math.min(1, Math.max(0, -x / 100));
    k.style.opacity = Math.min(1, Math.max(0, x / 100));
  });
  stage.addEventListener('pointerup', (e) => {
    if (!from) return;
    const x = e.clientX - from.x;
    const y = e.clientY - from.y;
    reset();
    if (x < -100) advance('trash');
    else if (x > 100) advance('keep');
    else if (y < -100) advance('later');
  });
  stage.addEventListener('pointercancel', reset);
}

addEventListener('keydown', (e) => {
  if (!location.hash.startsWith('#swipe') || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  const action = { ArrowLeft: 'trash', ArrowRight: 'keep', ArrowUp: 'later' }[e.key];
  if (action && act) {
    e.preventDefault();
    act(action);
  } else if (e.key.toLowerCase() === 'z') undo();
});

// ---------- grid, bin, history ----------

function gridView(kind) {
  const cards = CATEGORIES[kind] ? undecided(kind).filter((c) => c.items.length === 1).slice(0, 200) : [];
  if (!cards.length) return [h('h1', {}, 'Nothing left here'), h('button', { onclick: () => go('#home') }, 'Back to overview')];
  const out = new Set(cards.filter((c) => !isSensitive(c.items[0]) && !albumsOf(c.items[0]).some((a) => a.shared)));
  const button = h('button', { className: 'danger', onclick: async () => {
    button.disabled = true;
    for (const c of out) await decide(c, 'done', [c.items[0].dedupKey]);
    toast(`${plural(out.size, 'photo')} added to the bin.`);
    go('#home');
  } });
  const count = () => { button.textContent = `Put ${out.size} in the bin`; button.disabled = !out.size; };
  count();
  return [
    h('h1', {}, CATEGORIES[kind].label),
    h('p', {}, 'Tap anything you want to keep. Possible documents and photos in shared albums start as keep. What you keep here stays in your swipe pile.'),
    h('div', { className: 'row' }, button),
    h('div', { className: 'grid' }, cards.map((c) => {
      const i = c.items[0];
      const tag = h('span', { className: 'tag' });
      const btn = h('button', { className: 'pick', onclick: () => { if (!out.delete(c)) out.add(c); paint(); } }, image(i, 400), tag, h('figcaption', {}, `${day(i.ts)}, ${bytes(i.size ?? 0)}`));
      const paint = () => {
        tag.textContent = out.has(c) ? 'Trash' : 'Keep';
        btn.classList.toggle('out', out.has(c));
        btn.setAttribute('aria-pressed', !out.has(c));
        count();
      };
      paint();
      return btn;
    })),
  ];
}

async function apply() {
  const items = bin().slice(0, MAX_PLAN);
  s.applying = true;
  render();
  try {
    const { id } = await call('plan', { account: s.account, items: items.map((b) => b.plan) });
    let res;
    do {
      await new Promise((r) => setTimeout(r, isDemo ? 50 : 800));
      res = await call('planResult', { id });
    } while (res.state === 'waiting' || res.state === 'running');
    if (res.state === 'finished') await settle(res.result);
    else toast(res.state === 'cancelled' ? 'Cancelled. Nothing was moved.' : 'The window closed early. Scan again to see what was moved.');
  } catch (e) {
    toast(e.message);
  }
  s.applying = false;
  render();
}

async function settle({ done, skipped, held, error }) {
  const gone = new Set(done);
  s.library.items = s.library.items.filter((i) => !gone.has(i.dedupKey));
  await saveMeta('library', s.library);
  s.settings.kept.push(...skipped.filter((x) => x.final).map((x) => x.key));
  await saveSettings();
  s.settings.apart.push(...[...s.decisions.values()].filter((d) => d.trash.length && d.kept?.length > 1).map((d) => d.kept));
  await saveSettings();
  const finished = [...s.decisions].filter(([, d]) => d.trash.length && d.trash.every((k) => gone.has(k) || s.settings.kept.includes(k))).map(([id]) => id);
  finished.forEach((id) => s.decisions.delete(id));
  await s.store.del('decisions', finished);
  s.session = null;
  refresh();
  toast([`${plural(done.length, 'photo')} in trash.`, skipped.length && `${skipped.length} left alone: ${skipped[0].why}`, held && `${held} still in the bin.`, error].filter(Boolean).join(' '));
}

function binView() {
  const items = bin();
  if (!items.length) return [h('h1', {}, 'The bin is empty'), h('p', {}, 'Photos you mark for trash wait here until you confirm.')];
  const stale = scanAge() > DAY && items.some((b) => b.source === 'auto');
  const remove = async (b) => {
    if (b.source === 'auto') {
      s.settings.kept.push(b.item.dedupKey);
      await saveSettings();
      refresh();
    } else {
      const d = s.decisions.get(b.source);
      const trash = d.trash.filter((k) => k !== b.item.dedupKey);
      s.decisions.set(b.source, { ...d, trash });
      await s.store.put('decisions', [[b.source, { ...d, trash }]]);
    }
    render();
  };
  return [
    h('h1', {}, `${plural(items.length, 'photo')} in the bin, ${bytes(items.reduce((n, b) => n + b.item.freed, 0))}`),
    h('p', {}, isDemo ? 'This is the demo, so nothing real happens.' : "The extension asks you to confirm in its own window, then moves them to Google Photos' trash. Google normally keeps them there for 60 days. Synced phones lose them too."),
    stale && h('p', { className: 'note' }, 'Your scan is more than a day old. Scan again first, so no copy goes after its original was deleted.'),
    items.length > MAX_PLAN && h('p', { className: 'note' }, `Batches hold up to ${MAX_PLAN.toLocaleString('en')} photos. Repeat for the rest.`),
    h('div', { className: 'row' },
      h('button', { className: 'danger', disabled: stale || s.applying || !!s.scanning, onclick: apply }, s.applying ? 'Waiting for the confirmation window…' : 'Move to Google Photos trash'),
      stale && h('button', { onclick: () => go('#home') }, 'Go to scan')),
    h('div', { className: 'grid' }, items.slice(0, 300).map((b) => h('figure', {}, image(b.item, 400), h('figcaption', {}, b.plan.reason), h('button', { disabled: s.applying, onclick: () => remove(b) }, 'Keep')))),
  ];
}

function historyView() {
  const box = h('div', {}, 'Loading…');
  call('history', { account: s.account }).then((log) => {
    if (!log.length) return box.replaceChildren('Nothing has been moved to trash yet.');
    box.replaceChildren(h('ul', { className: 'list' }, log.map((b) => h('li', {},
      h('span', { className: 'grow' }, h('strong', {}, plural(b.count, 'photo')), h('span', { className: 'muted' }, `${new Date(b.at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}, ${bytes(b.freed)}`)),
      b.restored ? h('span', { className: 'muted' }, 'Restored') : h('button', { onclick: async (e) => {
        e.target.disabled = true;
        e.target.textContent = 'Restoring…';
        try {
          const { keys, missing } = await call('restore', { account: s.account, id: b.id });
          s.settings.kept.push(...keys);
          await saveSettings();
          toast(`${plural(keys.length, 'photo')} restored.${missing ? ` ${missing} no longer in trash.` : ''} Scan again to see them here.`);
        } catch (err) {
          toast(err.message);
        }
        render();
      } }, 'Restore')))));
  }, (e) => box.replaceChildren(e.message));
  return [h('h1', {}, 'History'), h('p', {}, 'Every batch this browser moved to trash. Restoring works until Google empties the trash.'), box];
}

// ---------- routing ----------

const VIEWS = { home: homeView, copies: copiesView, swipe: swipeView, grid: gridView, held: heldView, bin: binView, history: historyView };

function render() {
  act = null;
  const [name, arg] = location.hash.slice(1).split('/');
  const ready = s.account && s.library;
  const page = VIEWS[name] && (ready || (name === 'history' && s.account)) ? name : 'home';
  const n = ready ? bin().length : 0;
  document.getElementById('nav').replaceChildren(...(ready ? [['home', 'Overview'], ['swipe', 'Swipe'], ['bin', n ? `Bin (${n})` : 'Bin'], ['history', 'History']] : [])
    .map(([id, text]) => h('a', { href: `#${id}`, 'aria-current': id === page ? 'page' : null }, text)));
  view.replaceChildren(...[VIEWS[page](arg)].flat(3).filter((c) => c !== null && c !== undefined && c !== false));
}

addEventListener('hashchange', () => {
  render();
  scrollTo(0, 0);
  view.focus({ preventScroll: true });
});
addEventListener('beforeunload', (e) => {
  if (s.scanning && !isDemo) e.preventDefault();
});

render();
connect(false);
