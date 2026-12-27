// Reduces a thumbnail to a few numbers that can be compared quickly.
const SIDE = 32;

function greys(canvas, w, h) {
  const { data } = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114;
  return out;
}

function draw(img, w, h) {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

function decode(dataUrl) {
  const [head, body] = dataUrl.split(',');
  const raw = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return createImageBitmap(new Blob([raw], { type: head.slice(5).split(';')[0] }));
}

/** Largest and average colour difference between two pictures, over 8 x 8 pixel blocks. */
export async function compare(urlA, urlB) {
  const [a, b] = await Promise.all([decode(urlA), decode(urlB)]);
  const k = 256 / Math.max(a.width, a.height);
  const w = Math.max(8, Math.round(a.width * k));
  const h = Math.max(8, Math.round(a.height * k));
  const [pa, pb] = [a, b].map((img) => draw(img, w, h).getContext('2d').getImageData(0, 0, w, h).data);
  a.close();
  b.close();
  const across = Math.ceil(w / 8);
  const sums = new Float64Array(across * Math.ceil(h / 8));
  const counts = new Uint32Array(sums.length);
  let total = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2])) / 3;
      const block = (y >> 3) * across + (x >> 3);
      sums[block] += d;
      counts[block]++;
      total += d;
    }
  return { avg: total / (w * h), worst: Math.max(...sums.map((s, i) => s / counts[i])) };
}

// Measured on real photos: recompressed copies reach 2.3 and 5. Edits, crops and changed text start at 10 for the worst block.
export const isSamePicture = ({ avg, worst }) => avg <= 4 && worst <= 9;

export async function measure(dataUrl) {
  const img = await decode(dataUrl);

  const small = draw(img, SIDE, SIDE);
  const grey = greys(small, SIDE, SIDE);
  const mean = grey.reduce((s, v) => s + v, 0) / grey.length;
  const sd = Math.sqrt(grey.reduce((s, v) => s + (v - mean) ** 2, 0) / grey.length);

  const tiny = greys(draw(small, 9, 8), 9, 8);
  const hash = [0, 0, 0, 0];
  for (let bit = 0; bit < 64; bit++) {
    const at = (bit >> 3) * 9 + (bit & 7);
    if (tiny[at] > tiny[at + 1]) hash[bit >> 4] |= 1 << (bit & 15);
  }

  // Variance of the Laplacian: low when nothing in the picture has a sharp edge.
  const { width: w, height: h } = img;
  const full = greys(draw(img, w, h), w, h);
  let sum = 0;
  let sq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = 4 * full[i] - full[i - 1] - full[i + 1] - full[i - w] - full[i + w];
      sum += l;
      sq += l * l;
      n++;
    }
  img.close();
  return { grey, mean, sd, hash, sharp: n ? sq / n - (sum / n) ** 2 : 0 };
}
