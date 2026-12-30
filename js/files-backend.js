/* Image mode: JPG/PNG files chosen with "Choose images…" or dropped on the page are
   converted in the browser. One image is saved as photo.webp; several are saved
   together as images-webp.zip. Nothing is uploaded and the originals are only read. */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};

  const IMG = /\.(jpe?g|png|webp)$/i;
  const isWebp = (n) => /\.webp$/i.test(n);
  const webpName = (n) => n.replace(/\.[^.]+$/, '') + '.webp';
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

  let files = [];
  let job = null;
  let saveHandle = null;
  let savedPath = '';

  W.isImageFile = (f) => !!f && (IMG.test(f.name) || /^image\/(jpeg|png|webp)$/.test(f.type));

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  function isWebpBytes(b) {
    const s = (a, z) => String.fromCharCode.apply(null, b.subarray(a, z));
    return b.length >= 12 && s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP';
  }

  W.FilesJob = {
    demo: false,
    zip: true,   // output is a download, like ZIP mode
    files: true,

    /** Image Files chosen in the browser or dropped on the page. */
    useFiles(list) {
      files = [...list].filter(W.isImageFile);
      job = null; saveHandle = null; savedPath = '';
      return files.length;
    },
    get name() { return files.length === 1 ? files[0].name : files.length + ' images'; },
    get serverPath() { return ''; },

    async scan() { return this.rescan(); },
    async rescan() {
      if (!files.length) throw new Error('Choose JPG or PNG images first.');
      const items = files.map((f) => ({ rel: f.name, size: f.size, file: f }));
      items.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));
      // same output name twice (photo.jpg + photo.png): JPG/PNG before an existing .webp, then first in order
      const order = items.map((_, i) => i).sort((a, b) => (isWebp(items[a].rel) - isWebp(items[b].rel)) || a - b);
      const seen = new Set();
      for (const i of order) { const k = webpName(items[i].rel).toLowerCase(); items[i].dup = seen.has(k); seen.add(k); }
      const single = items.length === 1;
      const outName = single ? webpName(items[0].rel) : 'images-webp.zip';
      job = { items, outputs: new Map(), settings: null, outName, single };
      return {
        jobId: 'files', root: single ? items[0].rel : items.length + ' images', zip: true, files: true, single, outName,
        total: items.length, ignored: 0, folders: 1, subdirs: 0,
        totalSize: items.reduce((t, it) => t + it.size, 0),
        duplicates: items.filter((it) => it.dup).length, existing: 0,
        copies: items.filter((it) => isWebp(it.rel) && !it.dup).length,
        items: items.map((it, i) => ({ i, rel: it.rel, size: it.size }))
      };
    },

    /** Called from the Convert click: asks where to save before anything is converted. */
    async plan(jobId, settings) {
      if (!job) throw new Error('Choose JPG or PNG images first.');
      if (!saveHandle && typeof window.showSaveFilePicker === 'function') {
        try {
          saveHandle = await window.showSaveFilePicker({
            suggestedName: job.outName, id: 'webp-files-out',
            types: job.single
              ? [{ description: 'WebP image', accept: { 'image/webp': ['.webp'] } }]
              : [{ description: 'ZIP file', accept: { 'application/zip': ['.zip'] } }]
          });
        } catch (e) {
          if (e && e.name === 'AbortError') throw new Error('Choose where to save ' + job.outName + ' to start.');
          saveHandle = null; // can't ask: downloaded at the end
        }
      }
      job.settings = settings;
      return { convert: job.items.filter((it) => !it.dup).length, duplicates: job.items.filter((it) => it.dup).length, existing: 0 };
    },

    async convert(jobId, i) {
      const it = job.items[i];
      const out = job.single ? webpName(it.rel) : job.outName + ' › ' + webpName(it.rel);
      try {
        if (it.dup) return { i, status: 'skip', out, reason: 'Duplicate name: another image already makes ' + webpName(it.rel) + '.' };
        if (isWebp(it.rel)) {
          const bytes = new Uint8Array(await it.file.arrayBuffer());
          if (!isWebpBytes(bytes)) return { i, status: 'fail', error: 'This .webp file is damaged or isn\'t a real WebP, so it wasn\'t copied.' };
          job.outputs.set(i, { name: webpName(it.rel), blob: new Blob([bytes], { type: 'image/webp' }), crc: W.ZipLib.crc32(bytes) });
          return { i, status: 'ok', copied: true, out, outSize: bytes.length };
        }
        const ext = ((it.rel.match(/\.([^.]+)$/) || [])[1] || '').toLowerCase();
        const blob = it.file.type ? it.file : new Blob([it.file], { type: MIME[ext] || 'application/octet-stream' });
        const s = job.settings;
        const q = s.smallQ && blob.size < s.smallKB * 1024 ? 100 : s.quality;
        const r = await W.converterPool.run({ blob, quality: q, settings: s });
        const crc = job.single ? 0 : W.ZipLib.crc32(new Uint8Array(await r.blob.arrayBuffer()));
        job.outputs.set(i, { name: webpName(it.rel), blob: r.blob, crc });
        return { i, status: 'ok', out, origW: r.origW, origH: r.origH, outW: r.outW, outH: r.outH, outSize: r.blob.size, quality: r.quality || q };
      } catch (e) {
        return { i, status: 'fail', error: (e && e.message) || 'Conversion failed.' };
      }
    },

    async verify(jobId, offset, limit) {
      const items = [];
      for (let i = offset; i < Math.min(job.items.length, offset + limit); i++) {
        items.push({ i, state: job.items[i].dup ? 'dup' : job.outputs.has(i) ? 'ok' : 'missing' });
      }
      return { items, next: offset + limit < job.items.length ? offset + limit : null };
    },

    /** Save the .webp (one image) or images-webp.zip (several). */
    async finalize() {
      if (!job || !job.outputs.size) return null;
      const outs = [...job.outputs.entries()].sort((a, b) => a[0] - b[0]).map(([, f]) => f);
      const blob = job.single ? outs[0].blob : W.ZipLib.buildZip(outs);
      if (saveHandle) {
        const w = await saveHandle.createWritable();
        try { await w.write(blob); await w.close(); } catch (e) { try { await w.abort(); } catch (x) { /* ignore */ } throw e; }
        savedPath = saveHandle.name;
        return { name: saveHandle.name, path: saveHandle.name, size: blob.size };
      }
      download(blob, job.outName);
      savedPath = job.outName;
      return { name: job.outName, path: job.outName, size: blob.size, downloaded: true };
    },

    /** Download one converted image again (from the report). */
    downloadOne(i) {
      const f = job && job.outputs.get(i);
      if (f) download(f.blob, f.name);
      return !!f;
    },

    async openFolder() {
      return { ok: true, zip: true, path: savedPath || (job && job.outName) };
    },

    async saveReport(jobId, csv) {
      const d = new Date(); const p = (n) => String(n).padStart(2, '0');
      const name = 'webp-report-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.csv';
      download(new Blob(['﻿' + csv], { type: 'text/csv' }), name);
      return { ok: true, path: name + ' (Downloads)' };
    }
  };
})();
