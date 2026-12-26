import * as google from './google.js';
import { execute, TRIAL } from './execute.js';
import { bytes, plural } from '../js/format.js';

const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get('id');
const key = `plan:${id}`;
const plan = (await chrome.storage.session.get(key))[key];
const PAGE = 60;
let shown = 0;

async function showMore() {
  const items = plan.items.slice(shown, shown + PAGE);
  shown += items.length;
  $('more').hidden = shown >= plan.items.length;
  $('more').textContent = `Show more (${plan.items.length - shown} left)`;
  const imgs = items.map((item) => {
    const fig = document.createElement('figure');
    const img = document.createElement('img');
    img.alt = item.name || 'Photo';
    const cap = document.createElement('figcaption');
    cap.textContent = item.reason;
    fig.append(img, cap);
    $('grid').append(fig);
    return img;
  });
  try {
    const usable = items.map((item, i) => [item.thumb, imgs[i]]).filter(([t]) => t);
    const data = await google.thumbs(plan.account, { urls: usable.map(([t]) => t), size: 240 });
    data.forEach((src, i) => src && (usable[i][1].src = src));
  } catch (e) {
    $('status').textContent = e.message;
  }
}

if (!plan || plan.state !== 'waiting') {
  $('title').textContent = 'This request is no longer active';
  $('sub').textContent = 'Close this window and start again from Photo Cleanup.';
  $('cancel').textContent = 'Close';
  $('cancel').onclick = () => window.close();
} else {
  const { trialPassed = {} } = await chrome.storage.local.get('trialPassed');
  const trial = !trialPassed[plan.account];
  const n = plan.items.length;
  $('title').textContent = `Move ${plural(n, 'photo')} to trash?`;
  $('sub').textContent = `${plan.account}. Frees ${bytes(plan.items.reduce((s, i) => s + i.freed, 0))} once the trash empties. Synced phones will lose them too.`;
  if (trial && n > TRIAL) {
    $('trial').hidden = false;
    $('trial').textContent = `This is your first batch, so only ${TRIAL} photos will move. Check them in Google Photos' trash before you do the rest.`;
  }
  const count = trial ? Math.min(n, TRIAL) : n;
  $('go').textContent = `Move ${plural(count, 'photo')} to trash`;
  $('go').disabled = false;
  $('more').onclick = showMore;
  $('cancel').onclick = () => window.close();
  showMore();

  $('go').onclick = async () => {
    $('go').disabled = $('cancel').disabled = true;
    const save = (patch) => chrome.storage.session.set({ [key]: Object.assign(plan, patch) });
    await save({ state: 'running' });
    addEventListener('beforeunload', guard);
    const batch = { id, account: plan.account, at: Date.now(), keys: [], freed: 0 };
    const log = async (items) => {
      batch.keys.push(...items.map((i) => i.dedupKey));
      batch.freed += items.reduce((s, i) => s + i.freed, 0);
      const { log: old = [] } = await chrome.storage.local.get('log');
      await chrome.storage.local.set({ log: [batch, ...old.filter((b) => b.id !== id)].slice(0, 200) });
    };
    let result;
    try {
      result = await execute(plan, { google, trial, log, progress: (t) => ($('status').textContent = t) });
      if (result.trialPassed) await chrome.storage.local.set({ trialPassed: { ...trialPassed, [plan.account]: true } });
    } catch (e) {
      result = { done: [], skipped: [], held: 0, error: e.message };
    }
    await save({ state: 'finished', result });
    removeEventListener('beforeunload', guard);
    $('title').textContent = `${plural(result.done.length, 'photo')} in trash`;
    $('status').textContent = [result.error, result.skipped.length && `${result.skipped.length} left alone.`, result.held && `${result.held} waiting for the next batch.`].filter(Boolean).join(' ');
    $('go').hidden = true;
    $('cancel').disabled = false;
    $('cancel').textContent = 'Close';
  };
}
function guard(e) {
  e.preventDefault();
}
