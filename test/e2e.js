// Loads the real extension in Chromium against a fake photos.google.com.
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const docs = path.resolve(import.meta.dirname, '../docs');
const ID = (await readFile(`${docs}/js/bridge.js`, 'utf8')).match(/EXTENSION_ID = '(\w+)'/)[1];
const SITE = 'https://bingsubandit.github.io/photo-cleanup/';
const ACCOUNT = 'someone@example.com';
const profile = await mkdtemp(path.join(tmpdir(), 'photo-cleanup-'));

const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: true, viewport: { width: 1100, height: 850 },
  args: [`--disable-extensions-except=${docs}`, `--load-extension=${docs}`],
});
ctx.setDefaultTimeout(8000);
const errors = [];
ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));

// ---- fake Google, filled from the demo library ----
const trash = new Set();
const added = [];
let lib;
const pics = new Map();
const films = new Map();
let noVideo = false;
const raw = (i) => {
  const ext = {};
  if (i.favorite) ext[163238866] = [true];
  if (i.duration) ext[76647426] = [i.duration];
  return [i.mediaKey, [`https://photos.fife.usercontent.google.com/pw/${i.mediaKey}`, i.w, i.h], i.ts, i.dedupKey, 0, i.created, null, [], null, null, null, null, null, false, ext];
};
const rows = (list) => list.filter((i) => !trash.has(i.dedupKey)).map(raw);
const rpcs = {
  lcxiM: ([page]) => (page ? [rows(lib.items.slice(40)), null, '1'] : [rows(lib.items.slice(0, 40)), 'page-2', '1']),
  EWgK9e: (r) => [[null, r[0][0][0].map(([k]) => {
    const i = lib.items.find((x) => x.mediaKey === k);
    return [k, [null, null, '', i.name, null, null, i.ts, 0, i.created, i.size, [1, i.size, 2]]];
  })]],
  Z5xsfc: () => [lib.albums.map((a) => [a.mediaKey, ['x'], { 72930366: [null, a.title, [], a.count, a.shared] }]), null],
  snAcKc: ([key]) => [null, lib.albums.find((a) => a.mediaKey === key).members.map(raw), null, []],
  EzkLib: ([q]) => [rows(q === 'Favorites' ? lib.items.filter((i) => i.favorite) : (lib.found[q] ?? [])), null],
  VrseUb: ([key]) => [raw(lib.items.find((i) => i.mediaKey === key))],
  zy0IHe: () => [lib.items.filter((i) => trash.has(i.dedupKey)).map(raw), null],
  XwAOJf: ([, mode, keys]) => (keys.forEach((k) => (mode === 1 ? trash.add(k) : trash.delete(k))), [[]]),
  E1Cajb: ([keys, album]) => (added.push([album, keys]), [[]]),
};
await ctx.route('https://photos.google.com/**', async (route) => {
  const req = route.request();
  if (!req.url().includes('batchexecute')) return route.fulfill({
    contentType: 'text/html',
    body: `<title>Fake Photos</title><script>window.WIZ_global_data={SNlM0e:'tok',oPEP7c:'${ACCOUNT}',FdrFJe:'1',cfb2h:'b',eptZe:'/_/PhotosUi/'}</script>`,
  });
  const form = new URLSearchParams(req.postData());
  assert.equal(form.get('at'), 'tok');
  const [[[rpcid, payload]]] = JSON.parse(form.get('f.req'));
  const data = JSON.stringify(rpcs[rpcid](JSON.parse(payload)));
  return route.fulfill({ contentType: 'application/json', body: `)]}'\n\n${data.length}\n${JSON.stringify([['wrb.fr', rpcid, data, null, null, null, 'generic']])}\n` });
});
await ctx.route('https://photos.fife.usercontent.google.com/**', (route) => {
  const [, key, format] = route.request().url().match(/pw\/(demo-\d+)=(.*)/);
  // The smallest version is missing, as Google sometimes does.
  if (format === 'm18' || (noVideo && /^(m22|dv)$/.test(format))) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': 'https://photos.google.com', 'access-control-allow-credentials': 'true' } });
  if (format === 'm22') return route.fulfill({ contentType: 'video/webm', body: films.get(key), headers: { 'access-control-allow-origin': 'https://photos.google.com', 'access-control-allow-credentials': 'true' } });
  return route.fulfill({ contentType: 'image/jpeg', body: pics.get(key), headers: { 'access-control-allow-origin': 'https://photos.google.com', 'access-control-allow-credentials': 'true' } });
});
await ctx.route(`${SITE}**`, async (route) => {
  const file = new URL(route.request().url()).pathname.replace('/photo-cleanup/', '') || 'index.html';
  const type = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml' }[file.split('.').pop()];
  return route.fulfill({ contentType: type, body: await readFile(path.join(docs, file)) });
});

async function approve(page, button = '#go') {
  const popup = ctx.waitForEvent('page');
  await page.click('text=Move to Google Photos trash');
  const win = await popup;
  await win.waitForSelector('#go:enabled');
  if (process.env.SHOTS) {
    await win.waitForTimeout(500);
    await win.screenshot({ path: `${process.env.SHOTS}/confirm.png` });
  }
  await win.click(button);
  if (button === '#go') await win.waitForSelector('#go', { state: 'hidden', timeout: 20000 });
  if (!win.isClosed()) await win.close();
}
const toast = (page, text) => page.waitForFunction((t) => document.getElementById('toast').textContent.includes(t), text, { timeout: 20000 });

try {
  const page = await ctx.newPage();
  await page.goto(SITE);
  const dump = await page.evaluate(async () => {
    const d = await import('./js/demo.js');
    const videos = d.library.items.filter((i) => i.duration);
    return { films: await Promise.all(videos.map(async (i) => [i.mediaKey, (await d.film(i.mediaKey)).data])), lib: d.library, pics: d.library.items.map((i) => [i.mediaKey, d.picture(i.mediaKey, 200)]) };
  });
  lib = dump.lib;
  dump.films.forEach(([k, data]) => films.set(k, Buffer.from(data, 'base64')));
  dump.pics.forEach(([k, url]) => pics.set(k, Buffer.from(url.split(',')[1], 'base64')));

  // Opened here because tabs the extension opens can load before the fake is in place.
  const photos = await ctx.newPage();
  await photos.goto('https://photos.google.com/');
  await page.bringToFront();
  await page.click('text=Connect to Google Photos');
  await page.click('text=Scan my library');
  await page.waitForSelector('text=Your call', { timeout: 30000 });
  assert.match(await page.innerText('main'), /17 with an equal or better original/);
  console.log('ok  website connects and scans through the extension');

  const refused = await page.evaluate((id) => chrome.runtime.sendMessage(id, { op: 'moveToTrash', args: {} }), ID);
  assert.equal(refused.ok, false);
  console.log('ok  website cannot trash directly');

  await page.click('button:text-is("Check a sample")');
  await page.click('text=All good');
  await approve(page, '#cancel');
  await toast(page, 'Cancelled');
  assert.equal(trash.size, 0);
  console.log('ok  cancelling moves nothing');

  await approve(page);
  await toast(page, '10 photos in trash');
  assert.equal(trash.size, 10);
  console.log('ok  first batch stops at 10');

  await approve(page);
  await toast(page, '7 photos in trash');
  assert.equal(trash.size, 17);
  assert.deepEqual(new Set(added.flatMap(([, k]) => k)), new Set(['demo-1', 'demo-2', 'demo-3']));
  assert.ok(lib.items.filter((i) => trash.has(i.dedupKey)).every((i) => i.w === 1600));
  console.log('ok  only the small copies went, and originals joined their albums');

  await page.click('text=Overview');
  await page.click('[aria-label="Swipe through Screenshots"]');
  await page.waitForSelector('text=1 of 12');
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('text=2 of 12');
  await page.keyboard.press('z');
  await page.waitForSelector('text=1 of 12');
  const box = await page.locator('.stage').boundingBox();
  await page.mouse.move(box.x + 300, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 200, { steps: 5 });
  await page.mouse.up();
  await page.waitForSelector('text=2 of 12');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('text=3 of 12');
  await page.click('text=Bin (1)');
  await approve(page);
  await toast(page, '1 photo in trash');
  assert.equal(trash.size, 18);
  console.log('ok  keyboard, drag and undo');

  await page.click('text=History');
  await page.click('button:text-is("Restore") >> nth=0');
  await toast(page, '1 photo restored');
  assert.equal(trash.size, 17);
  console.log('ok  restore');

  await page.click('text=Overview');
  await page.click('[aria-label="Review together: May be two shots in a row"]');
  await page.waitForSelector('.pair');
  assert.equal(await page.locator('.pair').count(), 5);
  if (process.env.SHOTS) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${process.env.SHOTS}/held.png` });
  }
  await page.click('.pair button >> nth=0');
  await page.click('text=Put 4 in the bin');
  await page.waitForSelector('text=Bin (4)');
  assert.equal(await page.locator('.pair').count(), 1);
  await page.click('text=Bin (4)');
  await approve(page);
  await toast(page, '4 photos in trash');
  assert.equal(trash.size, 21);
  assert.ok(['key-18', 'key-19', 'key-20'].every((k) => !trash.has(k)));
  console.log('ok  held-back copies can be binned together');

  await page.click('text=Overview');
  await page.click('[aria-label="Swipe through Large videos"]');
  const playing = () => page.waitForFunction(() => {
    const v = document.querySelector('.stage > video');
    return v && !v.paused && v.muted && v.currentTime > 0.3;
  });
  await playing();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/video.png` });
  await page.click('.video-box >> text=Pause');
  assert.ok(await page.evaluate(() => document.querySelector('.stage > video').paused));
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('text=2 of 4');
  await playing();
  await page.click('text=Overview');
  await page.click('[aria-label="Show Large videos as a grid"]');
  await page.waitForFunction(() => [...document.querySelectorAll('.pick video')].filter((v) => v.currentTime > 0.2).length === 3);
  console.log('ok  videos play by themselves in the swipe card and grid');

  noVideo = true;
  await page.reload();
  await page.click('text=Overview');
  await page.click('[aria-label="Swipe through Large videos"]');
  await page.waitForSelector('.video-box >> text=Google did not send the video', { timeout: 20000 });
  assert.equal(await page.locator('.stage > img').count(), 1);
  console.log('ok  a video that fails keeps its still and says why');

  const local = await ctx.newPage();
  await local.goto(`chrome-extension://${ID}/index.html`);
  await local.waitForSelector('text=Ready to scan');
  console.log('ok  app also runs inside the extension');
  assert.deepEqual(errors, []);
} catch (e) {
  console.error(e.message, errors);
  for (const p of ctx.pages()) console.error(p.url(), (await p.innerText('body').catch(() => '')).slice(0, 400));
  process.exitCode = 1;
} finally {
  await ctx.close();
  await rm(profile, { recursive: true, force: true });
}
