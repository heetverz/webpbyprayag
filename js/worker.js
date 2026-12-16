/* Web Worker: one image at a time.
   fetch original (read-only) -> decode with EXIF orientation -> fit inside max box
   (uniform scale of the WHOLE image: no crop, no stretch) -> encode WebP -> send to engine. */
'use strict';

function computeFit(w, h, maxW, maxH, enabled, upscale) {
  let s = 1;
  if (enabled) {
    const sx = maxW > 0 ? maxW / w : Infinity;
    const sy = maxH > 0 ? maxH / h : Infinity;
    s = Math.min(sx, sy);
    if (!isFinite(s)) s = 1;
    if (!upscale) s = Math.min(s, 1);
  }
  let ow = Math.max(1, Math.round(w * s)), oh = Math.max(1, Math.round(h * s));
  if (enabled && maxW > 0 && ow > maxW) ow = maxW;
  if (enabled && maxH > 0 && oh > maxH) oh = maxH;
  return [ow, oh];
}

self.onmessage = async (e) => {
  const { id, srcUrl, saveUrl, settings } = e.data;
  let quality = e.data.quality;
  let bmp = null, scaled = null, canvas = null;
  try {
    // input: a File/Blob from the user's own folder, or a URL served by the engine
    let blob = e.data.blob;
    if (!blob) {
      const res = await fetch(srcUrl, { cache: 'no-store' });
      if (!res.ok) {
        let msg = 'Couldn\'t read the original file.';
        try { msg = (await res.json()).error || msg; } catch (x) { /* not json */ }
        throw new Error(msg);
      }
      blob = await res.blob();
    }

    try {
      bmp = await createImageBitmap(blob, { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'default' });
    } catch (x) {
      throw new Error('The file is damaged or too large to open, so it couldn\'t be converted.');
    }
    const w = bmp.width, h = bmp.height;
    const [ow, oh] = computeFit(w, h, settings.maxW, settings.maxH, settings.resize, !settings.noUpscale);
    if (ow > 16383 || oh > 16383) throw new Error('WebP can\'t be larger than 16383 px on a side. Set a maximum width and height.');

    let source = bmp;
    if (ow !== w || oh !== h) {
      scaled = await createImageBitmap(bmp, { resizeWidth: ow, resizeHeight: oh, resizeQuality: 'high', premultiplyAlpha: 'none' });
      bmp.close(); bmp = null;
      source = scaled;
    }

    canvas = new OffscreenCanvas(ow, oh);
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!settings.transparency) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, ow, oh); }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, ow, oh); // full image -> full canvas
    if (scaled) { scaled.close(); scaled = null; }
    if (bmp) { bmp.close(); bmp = null; }

    // The WebP must never be bigger than the original.
    // - "Full quality" (100): Chrome treats 100 as LOSSLESS, which makes a JPEG 3-5x bigger,
    //   so start at near-max lossy 95 and step down 92, 90, 85.
    // - Then the slider quality, then lower in steps of 5 down to MIN_Q, until the WebP is
    //   no bigger than the original. If even MIN_Q is bigger, the smallest result is kept.
    const MIN_Q = 50;
    const base = Math.max(1, Math.min(99, quality >= 100 ? (settings.quality || 90) : quality));
    const tries = [];
    if (quality >= 100) [95, 92, 90, 85].forEach((q) => { if (q > base) tries.push(q); });
    for (let q = base; q >= MIN_Q || q === base; q -= 5) tries.push(q);
    let out = null, used = tries[0], best = null, bestQ = 0;
    for (const q of tries) {
      out = await canvas.convertToBlob({ type: 'image/webp', quality: q / 100 });
      if (out.type !== 'image/webp') throw new Error('This browser can\'t make WebP files. Use Chrome or Edge.');
      used = q;
      if (!best || out.size < best.size) { best = out; bestQ = q; }
      if (out.size <= blob.size) break;
    }
    if (out.size > blob.size) { out = best; used = bestQ; }
    quality = used;
    canvas.width = canvas.height = 0; canvas = null;

    if (!saveUrl) { // the page saves it into the user's folder
      self.postMessage({ id, result: { blob: out, origW: w, origH: h, outW: ow, outH: oh, quality } });
      return;
    }
    const save = await fetch(saveUrl, { method: 'POST', body: out, headers: { 'Content-Type': 'image/webp' } });
    const r = await save.json().catch(() => ({ error: 'The engine sent an unreadable reply.' }));
    if (!save.ok || r.error) throw new Error(r.error || 'Saving failed.');
    self.postMessage({ id, result: Object.assign(r, { origW: w, origH: h, outW: ow, outH: oh, quality }) });
  } catch (err) {
    if (bmp) bmp.close();
    if (scaled) scaled.close();
    self.postMessage({ id, error: (err && err.message) || 'Conversion failed.' });
  }
};
