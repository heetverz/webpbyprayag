/* ZIP mode: the images inside a .zip are converted in the browser and saved as a
   new ZIP next to it (photos.zip -> photos-webp.zip). Inside the new ZIP every
   folder that had images gets its own "webp" folder, as in folder mode.
   The original ZIP is only read.
   - A ZIP chosen with "Choose ZIP…" or dropped on the page: the browser asks where
     to save photos-webp.zip (or downloads it if it can't ask).
   - A ZIP path pasted on the main computer: the engine reads it and saves
     photos-webp.zip in the same folder. */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};

  const IMG = /\.(jpe?g|png|webp)$/i;
  const OUT = 'webp';
  const isWebp = (n) => /\.webp$/i.test(n);
  const webpName = (n) => n.replace(/\.[^.]+$/, '') + '.webp';
  const folderOf = (rel) => { const p = rel.lastIndexOf('/'); return p < 0 ? '' : rel.slice(0, p); };
  const baseName = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
  const outRel = (rel) => { const f = folderOf(rel); return (f ? f + '/' : '') + OUT + '/' + webpName(baseName(rel)); };
  const outZipName = (name) => name.replace(/\.zip$/i, '') + '-webp.zip';
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

  let src = null;        // { name, size, read }
  let serverPath = '';   // set when the ZIP is a path on the main computer
  let job = null;
  let saveHandle = null; // where photos-webp.zip goes (browser save window)
  let savedPath = '';

  function isWebpBytes(b) {
    const s = (a, z) => String.fromCharCode.apply(null, b.subarray(a, z));
    return b.length >= 12 && s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP';
  }

  async function engine(name, body) {
    const res = await fetch('api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({ error: 'The engine sent an unreadable reply.' }));
    if (!res.ok || d.error) throw new Error(d.error || 'Request failed.');
    return d;
  }

  function serverSource(info) {
    const url = 'api/zipdata?path=' + encodeURIComponent(info.path);
    return {
      name: info.name, size: info.size,
      async read(o, n) {
        if (n <= 0) return new Uint8Array(0);
        const res = await fetch(url, { headers: { Range: 'bytes=' + o + '-' + (o + n - 1) }, cache: 'no-store' });
        if (!res.ok) throw new Error('Couldn\'t read the ZIP file.');
        return new Uint8Array(await res.arrayBuffer());
      }
    };
  }

  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  W.ZipJob = {
    demo: false,
    zip: true,

    /** A .zip File chosen in the browser or dropped on the page. */
    useFile(file) {
      src = W.fileSource(file); serverPath = ''; saveHandle = null; savedPath = ''; job = null;
    },
    /** A .zip path on the computer running the engine (pasted path). */
    async usePath(path) {
      const info = await engine('zip-info', { path });
      src = serverSource(info); serverPath = info.path; saveHandle = null; savedPath = ''; job = null;
      return info;
    },
    get name() { return src ? src.name : ''; },
    get serverPath() { return serverPath; },

    async scan(path, recursive) { return this.rescan(recursive); },
    async rescan(recursive) {
      if (!src) throw new Error('Choose a ZIP file first.');
      const zip = await W.ZipLib.openZip(src);
      const items = []; let ignored = 0; const dirs = new Set(); let subdirs = 0;
      for (const en of zip.entries) {
        const parts = en.name.split('/').filter(Boolean);
        if (!parts.length || en.dir) continue;
        // Mac resource files and anything already inside a webp folder
        if (parts[0] === '__MACOSX' || parts[parts.length - 1].startsWith('._')) continue;
        if (parts.slice(0, -1).some((p) => p.toLowerCase() === OUT)) continue;
        if (parts.length > 1) { if (!dirs.has(parts[0])) { dirs.add(parts[0]); subdirs++; } }
        if (!IMG.test(en.name)) { ignored++; continue; }
        if (recursive === false && parts.length > 1) continue;
        items.push({ rel: parts.join('/'), size: en.usize, en });
      }
      items.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));
      // same output name twice in one folder: JPG/PNG before an existing .webp, then first in order
      const order = items.map((_, i) => i).sort((a, b) => (isWebp(items[a].rel) - isWebp(items[b].rel)) || a - b);
      const seen = new Set();
      for (const i of order) { const k = outRel(items[i].rel).toLowerCase(); items[i].dup = seen.has(k); seen.add(k); }
      job = { zip, items, outputs: new Map(), settings: null, outName: outZipName(src.name) };
      const folders = new Set(items.map((it) => folderOf(it.rel))).size;
      return {
        jobId: 'zip', root: src.name + '/', zip: true, outName: job.outName,
        total: items.length, ignored, folders: Math.max(1, folders), subdirs,
        totalSize: items.reduce((t, it) => t + it.size, 0),
        duplicates: items.filter((it) => it.dup).length, existing: 0,
        copies: items.filter((it) => isWebp(it.rel) && !it.dup).length,
        items: items.map((it, i) => ({ i, rel: it.rel, size: it.size }))
      };
    },

    /** Called from the Convert click: asks where to save before anything is converted. */
    async plan(jobId, settings) {
      if (!job) throw new Error('Choose a ZIP file first.');
      if (!serverPath && !saveHandle && typeof window.showSaveFilePicker === 'function') {
        try {
          saveHandle = await window.showSaveFilePicker({
            suggestedName: job.outName, id: 'webp-zip-out',
            types: [{ description: 'ZIP file', accept: { 'application/zip': ['.zip'] } }]
          });
        } catch (e) {
          if (e && e.name === 'AbortError') throw new Error('Choose where to save ' + job.outName + ' to start.');
          saveHandle = null; // can't ask: the ZIP is downloaded at the end
        }
      }
      job.settings = settings;
      return { convert: job.items.filter((it) => !it.dup).length, duplicates: job.items.filter((it) => it.dup).length, existing: 0 };
    },

    async convert(jobId, i) {
      const it = job.items[i];
      const out = job.outName + ' › ' + outRel(it.rel);
      try {
        if (it.dup) return { i, status: 'skip', out, reason: 'Duplicate name: another image in this folder already makes ' + webpName(baseName(it.rel)) + '.' };
        const bytes = await W.ZipLib.readEntry(job.zip, it.en);
        if (isWebp(it.rel)) {
          if (!isWebpBytes(bytes)) return { i, status: 'fail', error: 'This .webp file is damaged or isn\'t a real WebP, so it wasn\'t copied.' };
          job.outputs.set(i, { name: outRel(it.rel), blob: new Blob([bytes], { type: 'image/webp' }), crc: it.en.crc });
          return { i, status: 'ok', copied: true, out, outSize: bytes.length };
        }
        const ext = (it.rel.match(/\.([^.]+)$/) || [])[1].toLowerCase();
        const blob = new Blob([bytes], { type: MIME[ext] || 'application/octet-stream' });
        const s = job.settings;
        const q = s.smallQ && blob.size < s.smallKB * 1024 ? 100 : s.quality;
        const r = await W.converterPool.run({ blob, quality: q, settings: s });
        const crc = W.ZipLib.crc32(new Uint8Array(await r.blob.arrayBuffer()));
        job.outputs.set(i, { name: outRel(it.rel), blob: r.blob, crc });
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

    /** Write photos-webp.zip with everything converted so far. */
    async finalize() {
      if (!job || !job.outputs.size) return null;
      const files = [...job.outputs.entries()].sort((a, b) => a[0] - b[0]).map(([, f]) => f);
      const blob = W.ZipLib.buildZip(files);
      if (serverPath) {
        const res = await fetch('api/zipsave?path=' + encodeURIComponent(serverPath), { method: 'POST', body: blob, headers: { 'Content-Type': 'application/zip' } });
        const d = await res.json().catch(() => ({ error: 'The engine sent an unreadable reply.' }));
        if (!res.ok || d.error) throw new Error(d.error || 'Saving the ZIP failed.');
        savedPath = d.path;
        return { name: job.outName, path: d.path, size: blob.size };
      }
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

    async openFolder() {
      if (serverPath && savedPath) { await engine('reveal', { path: savedPath }); return { ok: true, path: savedPath }; }
      return { ok: true, zip: true, path: savedPath || (job && job.outName) };
    },

    async saveReport(jobId, csv) {
      const d = new Date(); const p = (n) => String(n).padStart(2, '0');
      const name = (job ? job.outName.replace(/\.zip$/i, '') : 'webp') + '-report-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.csv';
      download(new Blob(['﻿' + csv], { type: 'text/csv' }), name);
      return { ok: true, path: name + ' (Downloads)' };
    }
  };
})();
