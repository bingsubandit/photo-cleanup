// Carries out an approved plan. `google` and `log` are passed in so tests can fake them.
export const TRIAL = 10;
const CHUNK = 100;

/** Sends a chunk. When Google refuses it, halves it to single out the refused items. */
async function send(fn, keys, refused) {
  try {
    await fn(keys);
  } catch (e) {
    if (!e.rejected) throw e;
    if (keys.length === 1) {
      refused.add(keys[0]);
      return;
    }
    const mid = keys.length >> 1;
    await send(fn, keys.slice(0, mid), refused);
    await send(fn, keys.slice(mid), refused);
  }
}

export async function execute(plan, { google, trial, log, progress = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const acc = plan.account;
  const skipped = [];
  const done = [];
  // final: asking again would not change the answer, so the app stops suggesting it.
  const skip = (item, why, final = false) => skipped.push({ key: item.dedupKey, why, final });

  progress('Checking favourites and trash…');
  const favourites = new Set((await google.all((page) => google.favorites(acc, { page }))).map((i) => i.dedupKey));
  const listTrash = async () => new Set((await google.all((page) => google.trash(acc, { page }))).map((i) => i.dedupKey));
  const before = await listTrash();
  const planned = new Set(plan.items.map((i) => i.dedupKey));

  let todo = [];
  for (const item of plan.items) {
    if (before.has(item.dedupKey)) done.push(item.dedupKey);
    else if (favourites.has(item.dedupKey)) skip(item, 'It is a favourite.', true);
    else if (item.keeper && (before.has(item.keeper.dedupKey) || planned.has(item.keeper.dedupKey))) skip(item, 'The copy to keep is also going to trash.');
    else todo.push(item);
  }
  let held = 0;
  if (trial && todo.length > TRIAL) {
    held = todo.length - TRIAL;
    todo = todo.slice(0, TRIAL);
  }

  // The kept copy joins the albums first, so a photo never drops out of one.
  const byAlbum = new Map();
  for (const item of todo) {
    if (item.keeper) for (const a of item.albums) byAlbum.set(a, [...(byAlbum.get(a) ?? []), item]);
  }
  const albumFailed = new Set();
  for (const [album, items] of byAlbum) {
    progress('Adding kept copies to albums…');
    try {
      await google.addToAlbum(acc, [...new Set(items.map((i) => i.keeper.mediaKey))], album);
    } catch {
      items.forEach((i) => albumFailed.add(i));
    }
  }
  todo = todo.filter((i) => !albumFailed.has(i));
  albumFailed.forEach((i) => skip(i, 'Could not add the kept copy to its album.'));

  const refused = new Set();
  let error = null;
  const sent = [];
  for (let i = 0; i < todo.length; i += CHUNK) {
    const chunk = todo.slice(i, i + CHUNK);
    progress(`Moving to trash: ${i} of ${todo.length}`);
    // Logged before sending, so an interrupted batch can still be restored.
    await log(chunk);
    sent.push(...chunk);
    try {
      await send((keys) => google.moveToTrash(acc, keys), chunk.map((c) => c.dedupKey), refused);
    } catch (e) {
      error = e.message;
      break;
    }
  }

  // Only what Google's own trash lists counts as done.
  let pending = sent.filter((i) => !refused.has(i.dedupKey));
  refused.forEach((key) => skipped.push({ key, why: 'Google refused to trash it.', final: true }));
  for (let attempt = 0; pending.length && attempt < 4; attempt++) {
    progress('Checking that everything arrived in trash…');
    if (attempt) await wait(2500);
    const now = await listTrash();
    pending = pending.filter((i) => (now.has(i.dedupKey) ? (done.push(i.dedupKey), false) : true));
  }
  pending.forEach((i) => skip(i, 'It did not show up in trash.'));

  const trialPassed = trial && !error && sent.length > 0 && !pending.length && !refused.size;
  return { done, skipped, held, error, trialPassed };
}
