// A made-up library, so the app can be tried without touching real photos.
const DAY = 864e5;
const NOW = Date.now();

function random(seed) {
  seed = Math.imul(seed, 2654435761) >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const paint = {
  scene(c, w, h, r) {
    const hue = r() * 360;
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, `hsl(${hue} 55% 45%)`);
    sky.addColorStop(1, `hsl(${hue + 40} 70% 82%)`);
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    c.fillStyle = `hsl(${hue + 50} 90% 92%)`;
    c.beginPath();
    c.arc(w * (0.15 + r() * 0.7), h * (0.15 + r() * 0.2), w * (0.04 + r() * 0.06), 0, 7);
    c.fill();
    for (let layer = 0; layer < 4; layer++) {
      c.fillStyle = `hsl(${hue + 160 + layer * 12} 35% ${48 - layer * 11}%)`;
      c.beginPath();
      c.moveTo(0, h);
      const base = 0.45 + layer * 0.13;
      for (let x = 0; x <= 10; x++) c.lineTo((x / 10) * w, h * (base + (r() - 0.5) * 0.18));
      c.lineTo(w, h);
      c.fill();
    }
    for (let i = 0; i < 26; i++) {
      const x = r() * w;
      const y = h * (0.75 + r() * 0.22);
      const s = h * (0.03 + r() * 0.06);
      c.fillStyle = `hsl(${hue + 130} 40% ${12 + r() * 16}%)`;
      c.beginPath();
      c.moveTo(x, y - s * 2);
      c.lineTo(x - s * 0.6, y);
      c.lineTo(x + s * 0.6, y);
      c.fill();
    }
  },
  screen(c, w, h, r) {
    c.fillStyle = '#f4f5f7';
    c.fillRect(0, 0, w, h);
    c.fillStyle = `hsl(${r() * 360} 60% 42%)`;
    c.fillRect(0, 0, w, h * 0.1);
    for (let i = 0; i < 7; i++) {
      const mine = r() > 0.5;
      const bw = w * (0.35 + r() * 0.35);
      c.fillStyle = mine ? '#cfe6d4' : '#fff';
      c.fillRect(mine ? w * 0.95 - bw : w * 0.05, h * (0.14 + i * 0.115), bw, h * 0.085);
      c.fillStyle = '#55606b';
      for (let l = 0; l < 2; l++) c.fillRect((mine ? w * 0.95 - bw : w * 0.05) + w * 0.03, h * (0.16 + i * 0.115 + l * 0.025), bw * (0.5 + r() * 0.3), h * 0.01);
    }
  },
  receipt(c, w, h, r) {
    c.fillStyle = '#6d5a48';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#fbfaf5';
    c.fillRect(w * 0.2, h * 0.05, w * 0.6, h * 0.9);
    c.fillStyle = '#222';
    c.font = `700 ${h * 0.045}px monospace`;
    c.textAlign = 'center';
    c.fillText(['CORNER MARKET', 'CAFE LUNA', 'CITY HARDWARE'][Math.floor(r() * 3)], w / 2, h * 0.13);
    c.font = `${h * 0.03}px monospace`;
    for (let i = 0; i < 12; i++) {
      c.textAlign = 'left';
      c.fillText(['Coffee', 'Bread', 'Milk', 'Screws', 'Soap', 'Apples'][Math.floor(r() * 6)], w * 0.25, h * (0.22 + i * 0.05));
      c.textAlign = 'right';
      c.fillText((r() * 20).toFixed(2), w * 0.75, h * (0.22 + i * 0.05));
    }
  },
  code(c, w, h, r) {
    c.fillStyle = '#ddd';
    c.fillRect(0, 0, w, h);
    const n = 21;
    const s = (Math.min(w, h) * 0.7) / n;
    c.fillStyle = '#111';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (r() > 0.5) c.fillRect(w / 2 + (x - n / 2) * s, h / 2 + (y - n / 2) * s, s + 0.5, s + 0.5);
  },
  meme(c, w, h, r) {
    paint.scene(c, w, h, r);
    c.fillStyle = '#fff';
    c.strokeStyle = '#000';
    c.textAlign = 'center';
    c.font = `900 ${h * 0.11}px Impact, sans-serif`;
    c.lineWidth = h * 0.015;
    for (const [t, y] of [['ONE DOES NOT SIMPLY', 0.15], ['DELETE A MEME', 0.93]]) {
      c.strokeText(t, w / 2, h * y, w * 0.94);
      c.fillText(t, w / 2, h * y, w * 0.94);
    }
  },
  black(c, w, h) {
    c.fillStyle = '#050506';
    c.fillRect(0, 0, w, h);
  },
};

const art = new Map(); // mediaKey -> { type, seed, blur, shift }
const items = [];
const albums = [{ mediaKey: 'album-trip', title: 'Summer trip', count: 0, shared: false, members: [] }];
const found = { Screenshots: [], Receipts: [], 'QR code': [], Memes: [], Warranty: [] };

function add(type, seed, o = {}) {
  const n = items.length + 1;
  const portrait = ['screen', 'receipt'].includes(type);
  const item = {
    mediaKey: `demo-${n}`,
    dedupKey: `key-${n}`,
    thumb: `demo:demo-${n}`,
    w: portrait ? 1080 : 4000,
    h: portrait ? 2340 : 3000,
    ts: NOW - (200 + seed * 9) * DAY,
    created: NOW - (200 + seed * 9) * DAY,
    name: `IMG_${1000 + seed}.jpg`,
    size: Math.round(2.4e6 + ((seed * 7919) % 40) * 1e5),
    favorite: false, owned: true, live: false, archived: false, duration: null, description: '', fullDescription: '',
    ...o.item,
  };
  item.freed = o.free ? 0 : item.size;
  art.set(item.mediaKey, { type, seed, blur: o.blur, shift: o.shift ?? 0 });
  items.push(item);
  return item;
}

for (let i = 1; i <= 24; i++) add('scene', i, { item: { favorite: i % 8 === 0 } });
for (let i = 1; i <= 14; i++) {
  const o = items[i - 1];
  const copy = add('scene', i, { item: { ts: o.ts, name: `IMG_${1000 + i} (1).jpg`, w: 1600, h: 1200, size: 4e5 + i * 9e3 } });
  if (i < 4) albums[0].members.push(copy);
}
for (let i = 3; i <= 5; i++) add('scene', i + 10, { item: { name: `IMG-20240${i}01-WA000${i}.jpg`, w: 1600, h: 1200, size: 3e5 } });
for (let i = 18; i <= 20; i++) add('scene', i, { item: { ts: items[i - 1].ts + 3000, name: `NEXT_${i}.jpg`, size: 2e6 } });
for (let b = 0; b < 3; b++) for (let i = 0; i < 4; i++) add('scene', 40 + b, { shift: i * 0.012, blur: i === 2 ? 0.006 : 0, item: { name: `BURST_${b}${i}.jpg`, ts: NOW - (300 + b) * DAY + i * 2000 } });
for (let i = 0; i < 12; i++) found.Screenshots.push(add('screen', 60 + i, { item: { name: `Screenshot_${60 + i}.png`, size: 9e5 + i * 5e4 } }));
for (let i = 0; i < 6; i++) found.Receipts.push(add('receipt', 80 + i));
found.Warranty.push(found.Receipts[2]);
for (let i = 0; i < 3; i++) found['QR code'].push(add('code', 90 + i));
for (let i = 0; i < 5; i++) found.Memes.push(add('meme', 100 + i, { item: { name: `received_${i}.jpg`, size: 2.2e5 } }));
for (let i = 0; i < 3; i++) add('scene', 110 + i, { blur: 0.05 });
add('black', 114);
for (let i = 0; i < 4; i++) add('scene', 120 + i, { item: { name: `VID_${i}.mp4`, duration: 45000 + i * 60000, size: 1.8e8 + i * 2.6e8, w: 3840, h: 2160 } });
albums[0].count = albums[0].members.length;

export function picture(key, size) {
  const { type, seed, blur, shift } = art.get(key);
  const item = items.find((i) => i.mediaKey === key);
  const k = Math.min(size / item.w, size / item.h);
  const c = document.createElement('canvas');
  c.width = Math.round(item.w * k);
  c.height = Math.round(item.h * k);
  const ctx = c.getContext('2d');
  if (blur) ctx.filter = `blur(${blur * size}px)`;
  ctx.translate(shift * c.width, 0);
  paint[type](ctx, c.width, c.height, random(seed));
  return c.toDataURL('image/jpeg', 0.9);
}

const films = new Map();
/** Two seconds of the scene drifting by. */
export function film(key) {
  if (!films.has(key)) films.set(key, (async () => {
    const still = new Image();
    still.src = picture(key, 480);
    await still.decode();
    const c = document.createElement('canvas');
    c.width = still.width;
    c.height = still.height;
    const ctx = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(24), { mimeType: 'video/webm' });
    const parts = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const ended = new Promise((r) => { rec.onstop = r; });
    rec.start();
    const begin = performance.now();
    await new Promise((r) => {
      const timer = setInterval(() => {
        const t = (performance.now() - begin) / 2000;
        const x = Math.sin(t * Math.PI * 2) * c.width * 0.06;
        ctx.drawImage(still, x - c.width * 0.08, -c.height * 0.08, c.width * 1.16, c.height * 1.16);
        if (t >= 1) {
          clearInterval(timer);
          r();
        }
      }, 40);
    });
    rec.stop();
    await ended;
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { data: btoa(text), type: 'video/webm', truncated: false };
  })());
  return films.get(key);
}

export const library = { items, albums, found };

let result = null;
const history = [];
const page = (list) => ({ items: list, next: null });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function demoCall(op, a) {
  await wait(op === 'thumbs' ? 30 : 5);
  switch (op) {
    case 'status': return { account: 'demo@example.com', version: 'demo' };
    case 'library': return { ...page(items.map((i) => ({ ...i }))), lastTs: null };
    case 'info': return [];
    case 'albums': return page(albums);
    case 'album': return page(albums.find((x) => x.mediaKey === a.key).members);
    case 'search': return page(found[a.query] ?? []);
    case 'thumbs': return a.urls.map((u) => picture(u.slice(5), a.size));
    case 'video': return film(a.url.slice(5));
    case 'plan': {
      const id = String(history.length + 1);
      history.unshift({ id, at: Date.now(), count: a.items.length, freed: a.items.reduce((s, i) => s + i.freed, 0), keys: a.items.map((i) => i.dedupKey) });
      result = { done: history[0].keys, skipped: [], held: 0, error: null };
      return { id };
    }
    case 'planResult': return { state: 'finished', result };
    case 'history': return history;
    case 'restore': {
      const b = history.find((x) => x.id === a.id);
      b.restored = Date.now();
      return { keys: b.keys, missing: 0 };
    }
    default: throw new Error(`Unknown request: ${op}`);
  }
}
