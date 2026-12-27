// Talks to Google Photos through a signed-in photos.google.com tab.
// Everything here runs in the extension; pageRpc and pageThumbs run inside the tab.
import * as parse from './parse.js';

export class GoogleError extends Error {
  constructor(message, code, rejected = false) {
    super(message);
    this.code = code;
    this.rejected = rejected;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pageProbe() {
  const g = window.WIZ_global_data;
  return g?.SNlM0e && g?.oPEP7c ? { account: g.oPEP7c } : null;
}

async function pageRpc(rpcid, payload, account) {
  const g = window.WIZ_global_data;
  if (!g?.SNlM0e || g.oPEP7c !== account) return { error: 'This tab is signed in to a different account.', code: 'account' };
  const query = new URLSearchParams({
    rpcids: rpcid,
    'source-path': location.pathname,
    'f.sid': g.FdrFJe,
    bl: g.cfb2h,
    pageId: 'none',
    rt: 'c',
  });
  const body = new URLSearchParams({
    'f.req': JSON.stringify([[[rpcid, payload, null, 'generic']]]),
    at: g.SNlM0e,
  });
  try {
    const res = await fetch(`https://photos.google.com${g.eptZe}data/batchexecute?${query}`, {
      method: 'POST',
      body,
      credentials: 'include',
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) return { error: `Google answered with HTTP ${res.status}.`, code: 'http' };
    const line = (await res.text()).split('\n').find((l) => l.includes('wrb.fr'));
    if (!line) return { error: 'Google sent an answer this app does not understand.', code: 'format' };
    const envelope = JSON.parse(line)?.[0];
    if (typeof envelope?.[2] === 'string' && envelope[2]) return { data: envelope[2] };
    const status = Array.isArray(envelope?.[5]) ? envelope[5][0] : envelope?.[5];
    return { error: `Google refused the request (${status ?? 'no reason given'}).`, code: 'rejected', rejected: typeof status === 'number' };
  } catch (e) {
    return { error: `Could not reach Google Photos: ${e.message}`, code: 'network' };
  }
}

async function pageThumbs(urls) {
  return Promise.all(
    urls.map(async (url) => {
      try {
        const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(15000) });
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise((done) => {
          const r = new FileReader();
          r.onload = () => done(r.result);
          r.onerror = () => done(null);
          r.readAsDataURL(blob);
        });
      } catch {
        return null;
      }
    })
  );
}

/** Reads a video up to `cap` bytes. Tries each address until one gives a video. */
async function readVideo(urls, cap) {
  const errors = [];
  for (const url of urls) {
    const name = url.slice(url.lastIndexOf('=') + 1);
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 90000);
    try {
      const res = await fetch(url, { credentials: 'include', signal: stop.signal });
      const type = (res.headers.get('content-type') ?? '').split(';')[0];
      if (!res.ok || !/^video\/|^application\/octet-stream$/.test(type)) {
        stop.abort();
        errors.push(`${name}: ${res.ok ? type || 'no type' : `HTTP ${res.status}`}`);
        continue;
      }
      const reader = res.body.getReader();
      const parts = [];
      let size = 0;
      let truncated = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        size += value.length;
        if (size >= cap) {
          truncated = true;
          stop.abort();
          break;
        }
      }
      const all = new Uint8Array(await new Blob(parts).arrayBuffer());
      let text = '';
      for (let i = 0; i < all.length; i += 32768) text += String.fromCharCode(...all.subarray(i, i + 32768));
      return { data: btoa(text), type: type.startsWith('video/') ? type : 'video/mp4', truncated };
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: errors.join(', ') };
}

async function inTab(tabId, func, args = []) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args });
  return res?.result ?? null;
}

let cached = null; // { tabId, account }

async function waitLoaded(tabId) {
  for (let i = 0; i < 60; i++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete') return;
    await sleep(500);
  }
}

/** Finds a signed-in tab. With open, creates one when there is none. */
export async function connect(account = null, open = false) {
  if (cached && (!account || cached.account === account)) {
    const probe = await inTab(cached.tabId, pageProbe).catch(() => null);
    if (probe?.account === cached.account) return cached;
  }
  cached = null;
  const tabs = await chrome.tabs.query({ url: 'https://photos.google.com/*' });
  for (const tab of tabs) {
    if (tab.discarded) continue;
    const probe = await inTab(tab.id, pageProbe).catch(() => null);
    if (probe && (!account || probe.account === account)) return (cached = { tabId: tab.id, account: probe.account });
  }
  if (open) {
    const tab = await chrome.tabs.create({ url: 'https://photos.google.com/', active: false });
    await waitLoaded(tab.id);
    const probe = await inTab(tab.id, pageProbe).catch(() => null);
    if (probe && (!account || probe.account === account)) return (cached = { tabId: tab.id, account: probe.account });
    await chrome.tabs.update(tab.id, { active: true });
    throw new GoogleError('Sign in to Google Photos in the tab that just opened, then connect again.', 'signin');
  }
  throw new GoogleError('Keep a signed-in Google Photos tab open, then connect again.', 'notab');
}

export async function rpc(account, rpcid, request) {
  let last;
  let refusals = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(2000 * attempt);
    const { tabId } = await connect(account);
    const res = await inTab(tabId, pageRpc, [rpcid, JSON.stringify(request), account]).catch((e) => ({ error: e.message, code: 'tab' }));
    if (typeof res?.data === 'string') return JSON.parse(res.data);
    last = new GoogleError(res?.error ?? 'The Google Photos tab stopped answering.', res?.code ?? 'tab', !!res?.rejected);
    if (last.rejected) break;
    if (last.code === 'rejected') refusals++;
    cached = null;
  }
  // No payload and no reason, three times over: Google does this for items it won't touch.
  if (refusals === 3) last.rejected = true;
  throw last;
}

export const library = async (acc, { page = null, ts = null }) =>
  parse.libraryPage(await rpc(acc, 'lcxiM', [page, ts, 500, null, 1, 3]));
export const search = async (acc, { query, page = null }) => parse.searchPage(await rpc(acc, 'EzkLib', [String(query), null, page]));
export const favorites = async (acc, { page = null }) =>
  parse.searchPage(await rpc(acc, 'EzkLib', ['Favorites', [[5, '8', 0, 9]], page]));
export const trash = async (acc, { page = null }) => parse.trashPage(await rpc(acc, 'zy0IHe', [page]));
export const albums = async (acc, { page = null }) =>
  parse.albumsPage(await rpc(acc, 'Z5xsfc', [page, null, null, null, 1, null, null, 100, [2], 5]));
export const album = async (acc, { key, page = null, authKey = null }) =>
  parse.albumPage(await rpc(acc, 'snAcKc', [key, page, null, authKey]));

export async function info(acc, { keys }) {
  const fields = Array(36).fill(null);
  fields[24] = [];
  fields[35] = [];
  return parse.infoList(await rpc(acc, 'EWgK9e', [[[keys.map((k) => [k])], [fields]]]));
}

/** A new thumbnail address for one item. Google's expire after a while. */
export const freshThumb = async (acc, { key }) => {
  const d = await rpc(acc, 'VrseUb', [key, null, null, null, null]);
  return d?.[0]?.[1]?.[0] ?? null;
};

function imageAddress(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:' || !/(^|\.)(googleusercontent|google)\.com$/.test(url.hostname)) throw new GoogleError('Not a Google image address.', 'url');
  return u;
}

export async function thumbs(acc, { urls, size }) {
  const px = Math.min(2000, Math.max(32, Math.round(Number(size)) || 200));
  const safe = urls.slice(0, 60).map((u) => `${imageAddress(u)}=w${px}-h${px}-k-no`);
  const { tabId } = await connect(acc);
  return (await inTab(tabId, pageThumbs, [safe])) ?? safe.map(() => null);
}

/** The start of a video. Small versions first; dv is the documented one, but large. */
export async function video(acc, { url, cap }) {
  const urls = ['m18', 'm22', 'dv'].map((f) => `${imageAddress(url)}=${f}`);
  const limit = Math.min(16e6, Math.max(1e6, Number(cap) || 4e6));
  const { tabId } = await connect(acc);
  const inPage = await inTab(tabId, readVideo, [urls, limit]);
  if (inPage?.data) return inPage;
  // Google may redirect to a server the page can't read from. The extension can.
  const direct = await readVideo(urls, limit);
  if (direct.data) return direct;
  throw new GoogleError(`Google did not send the video (${inPage?.error ?? 'no answer'}; ${direct.error}).`, 'video');
}

export const addToAlbum = (acc, mediaKeys, albumKey) => rpc(acc, 'E1Cajb', [mediaKeys, albumKey]);
export const moveToTrash = (acc, keys) => rpc(acc, 'XwAOJf', [null, 1, keys, 3]);
export const restore = (acc, keys) => rpc(acc, 'XwAOJf', [null, 3, keys, 2]);

/** Reads every page of a list. Throws rather than return part of it. */
export async function all(fetchPage, { allowEmptyEnd = false } = {}) {
  const items = [];
  const seen = new Set();
  let page = null;
  do {
    const res = await fetchPage(page);
    items.push(...res.items);
    if (page && !res.next && !res.items.length && !allowEmptyEnd) throw new GoogleError('A list from Google stopped halfway.', 'paging');
    page = res.next;
    if (page && seen.has(page)) throw new GoogleError('Google repeated a page of results.', 'paging');
    if (page) seen.add(page);
  } while (page);
  return items;
}
