// The only door between the Photo Cleanup page and Google Photos.
// The page can read. It cannot trash anything: it can only submit a plan,
// which the person approves in confirm.html, a window the page can't touch.
import * as google from './google.js';

const READS = ['library', 'search', 'albums', 'album', 'info', 'thumbs', 'video', 'freshThumb'];
const MAX_PLAN = 2000;

const ops = {
  async status({ open }) {
    const { account } = await google.connect(null, !!open);
    return { account, version: chrome.runtime.getManifest().version };
  },

  async plan({ account, items }) {
    if (typeof account !== 'string' || !Array.isArray(items) || !items.length || items.length > MAX_PLAN) throw new Error('Invalid plan.');
    const id = crypto.randomUUID();
    const clean = items.map((i) => {
      if (typeof i.dedupKey !== 'string' || !i.dedupKey) throw new Error('Invalid plan.');
      return {
        dedupKey: i.dedupKey,
        thumb: String(i.thumb ?? ''),
        name: String(i.name ?? '').slice(0, 200),
        freed: Number(i.freed) || 0,
        reason: String(i.reason ?? '').slice(0, 80),
        keeper: i.keeper ? { dedupKey: String(i.keeper.dedupKey), mediaKey: String(i.keeper.mediaKey) } : null,
        albums: (i.albums ?? []).map(String).slice(0, 100),
      };
    });
    await chrome.storage.session.set({ [`plan:${id}`]: { id, account, items: clean, state: 'waiting' } });
    const win = await chrome.windows.create({ url: chrome.runtime.getURL(`ext/confirm.html?id=${id}`), type: 'popup', width: 760, height: 780 });
    await chrome.storage.session.set({ [`window:${id}`]: win.id });
    return { id };
  },

  async planResult({ id }) {
    const got = await chrome.storage.session.get([`plan:${id}`, `window:${id}`]);
    const plan = got[`plan:${id}`];
    if (!plan) return { state: 'cancelled' };
    if (plan.state === 'finished') return { state: 'finished', result: plan.result };
    const open = got[`window:${id}`] ? await chrome.windows.get(got[`window:${id}`]).then(() => true, () => false) : true;
    if (open) return { state: plan.state };
    // The window may have finished between the two reads.
    const again = (await chrome.storage.session.get(`plan:${id}`))[`plan:${id}`];
    if (again?.state === 'finished') return { state: 'finished', result: again.result };
    return { state: plan.state === 'running' ? 'interrupted' : 'cancelled' };
  },

  async history({ account }) {
    const { log = [] } = await chrome.storage.local.get('log');
    return log.filter((b) => b.account === account).map(({ keys, ...b }) => ({ ...b, count: keys.length }));
  },

  async restore({ account, id }) {
    const { log = [] } = await chrome.storage.local.get('log');
    const batch = log.find((b) => b.id === id && b.account === account);
    if (!batch) throw new Error('That batch is not in the log.');
    const want = new Set(batch.keys);
    const inTrash = (await google.all((page) => google.trash(account, { page }))).map((i) => i.dedupKey).filter((k) => want.has(k));
    for (let i = 0; i < inTrash.length; i += 100) await google.restore(account, inTrash.slice(i, i + 100));
    const fresh = (await chrome.storage.local.get('log')).log ?? [];
    await chrome.storage.local.set({ log: fresh.map((b) => (b.id === id ? { ...b, restored: Date.now() } : b)) });
    return { keys: inTrash, missing: want.size - inTrash.length };
  },
};
for (const name of READS) ops[name] = ({ account, ...args }) => google[name](account, args);

function handle(msg, reply) {
  if (!msg || !Object.hasOwn(ops, msg.op)) {
    reply({ ok: false, error: 'Unknown request.' });
    return false;
  }
  Promise.resolve()
    .then(() => ops[msg.op](msg.args ?? {}))
    .then(
      (data) => reply({ ok: true, data }),
      (e) => reply({ ok: false, error: e.message, code: e.code ?? null })
    );
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => (sender.id === chrome.runtime.id ? handle(msg, reply) : false));
// Chrome only lets the address in externally_connectable reach this listener.
chrome.runtime.onMessageExternal.addListener((msg, sender, reply) =>
  sender.url?.startsWith('https://bingsubandit.github.io/photo-cleanup/') ? handle(msg, reply) : false
);
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('index.html') }));
