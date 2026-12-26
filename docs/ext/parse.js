// Turns Google Photos' internal responses into plain objects.
// Field positions come from Google Photos Toolkit (MIT, see NOTICE).
const ext = (d) => {
  const last = d?.at?.(-1);
  return last && typeof last === 'object' ? last : {};
};

export function libraryItem(d) {
  const flags = Array.isArray(d?.[7]) ? d[7] : null;
  return {
    mediaKey: d?.[0],
    thumb: d?.[1]?.[0],
    w: d?.[1]?.[1],
    h: d?.[1]?.[2],
    ts: d?.[2],
    dedupKey: d?.[3],
    created: d?.[5],
    archived: !!d?.[13],
    favorite: !!ext(d)[163238866]?.[0],
    duration: ext(d)[76647426]?.[0] ?? null,
    description: ext(d)[396644657]?.[0] ?? '',
    live: !!ext(d)[146008172],
    // Unknown ownership counts as "not mine", which protects the item.
    owned: flags !== null && !flags.some((f) => Array.isArray(f) && f.includes(27)),
  };
}

const list = (rows, fn) => (Array.isArray(rows) ? rows.map(fn) : []);

export const libraryPage = (d) => ({
  items: list(d?.[0], libraryItem),
  next: d?.[1] ?? null,
  lastTs: parseInt(d?.[2], 10) || null,
});
export const searchPage = (d) => ({ items: list(d?.[0], libraryItem), next: d?.[1] ?? null });
export const trashPage = (d) => ({
  items: list(d?.[0], (i) => ({ mediaKey: i?.[0], dedupKey: i?.[3] })),
  next: d?.[1] ?? null,
});
export const albumsPage = (d) => ({
  items: list(d?.[0], (a) => {
    const m = ext(a)[72930366];
    return {
      mediaKey: a?.[0],
      title: m?.[1] ?? 'Untitled album',
      count: m?.[3] ?? 0,
      // Missing metadata counts as shared, which protects its photos.
      shared: m ? !!m[4] : true,
      authKey: m?.[5] ?? null,
    };
  }),
  next: d?.[1] ?? null,
});
export const albumPage = (d) => ({
  items: list(d?.[1], (i) => ({ mediaKey: i?.[0], dedupKey: i?.[3] })),
  next: d?.[2] || null,
});
export const infoList = (d) =>
  list(d?.[0]?.[1], (i) => {
    const m = i?.[1];
    const space = m?.at?.(-1);
    return {
      mediaKey: i?.[0],
      name: m?.[3] ?? '',
      size: typeof m?.[9] === 'number' ? m[9] : null,
      // What deleting it would really give back. Zero for photos that don't count towards storage.
      freed: space?.[0] === 1 ? (space?.[1] ?? 0) : 0,
      fullDescription: m?.[2] ?? '',
    };
  });
