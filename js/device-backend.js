/* "Own folder" mode: the user picks a folder on THIS device with the browser's folder
   window (Chrome/Edge). Images are read from it and WebP files are written into a
   "webp" folder inside each folder that has images, on this device. Nothing is sent
   to the computer running the engine. Originals are only read. */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};

  const IMG = /\.(jpe?g|png|webp)$/i;
  const SEP = /Win/i.test(navigator.platform || navigator.userAgent) ? '\\' : '/';
  const OUT = 'webp';
  const isWebp = (n) => /\.webp$/i.test(n);
  const webpName = (n) => n.replace(/\.[^.]+$/, '') + '.webp';

  W.canUseOwnFolders = typeof window.showDirectoryPicker === 'function';

  let job = null;
  let chosenDir = null; // folder picked in the folder window, scanned next

  async function walk(dir, parts, recursive, acc) {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') {
        if (name.toLowerCase() === OUT) continue;
        if (!parts.length) acc.subdirs++;
        if (!recursive) continue;
        acc.folders++;
        await walk(h, parts.concat(name), recursive, acc);
      } else if (IMG.test(name)) {
        let size = 0;
        try { size = (await h.getFile()).size; } catch (e) { /* unreadable */ }
        acc.items.push({ rel: parts.concat(name).join(SEP), name, size, fh: h, dh: dir, folderKey: parts.join('/').toLowerCase() });
      } else acc.ignored++;
    }
  }

  async function existingOut(it) {
    try {
      const wd = await it.dh.getDirectoryHandle(OUT);
      const fh = await wd.getFileHandle(webpName(it.name));
      return await fh.getFile();
    } catch (e) { return null; }
  }

  async function plan() {
    // same name twice in one folder: JPG/PNG before an existing .webp, then first in order
    const order = job.items.map((_, i) => i).sort((a, b) => (isWebp(job.items[a].name) - isWebp(job.items[b].name)) || a - b);
    const seen = new Set();
    let existing = 0;
    for (const i of order) {
      const it = job.items[i];
      const k = it.folderKey + '/' + webpName(it.name).toLowerCase();
      it.dup = seen.has(k);
      if (!it.dup) { seen.add(k); if (await existingOut(it)) existing++; }
    }
    return existing;
  }

  async function writeOut(it, blob) {
    const wd = await it.dh.getDirectoryHandle(OUT, { create: true });
    const fh = await wd.getFileHandle(webpName(it.name), { create: true });
    const w = await fh.createWritable(); // written to a temp file, swapped in on close
    try { await w.write(blob); await w.close(); } catch (e) { try { await w.abort(); } catch (x) { /* ignore */ } throw e; }
  }

  const outRel = (it) => it.rel.slice(0, it.rel.length - it.name.length) + OUT + SEP + webpName(it.name);

  async function isWebpFile(file) {
    const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const s = (a, z) => String.fromCharCode.apply(null, b.subarray(a, z));
    return b.length >= 12 && s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP';
  }

  function explain(e) {
    if (e && e.name === 'NotAllowedError') return 'The browser wasn\'t allowed to save in this folder. Choose the folder again and click "Edit files" / "Allow".';
    if (e && e.name === 'QuotaExceededError') return 'The disk is full.';
    if (e && e.name === 'NoModificationAllowedError') return 'The file is open in another program or the folder is read-only.';
    return (e && e.message) || 'Something went wrong.';
  }

  W.Device = {
    demo: false,
    device: true,

    async choose() {
      const dir = await window.showDirectoryPicker({ id: 'webp-source', mode: 'readwrite' });
      const perm = await dir.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') throw new Error('The browser needs permission to save the WebP files in this folder.');
      chosenDir = dir;
      return dir;
    },

    /** A folder dropped on the page (permission already granted). */
    use(dir) { chosenDir = dir; },

    async scanHandle(dir, recursive) {
      chosenDir = dir;
      const acc = { items: [], ignored: 0, folders: 1, subdirs: 0 };
      await walk(dir, [], recursive, acc);
      acc.items.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));
      job = { root: dir.name, dir, recursive, items: acc.items, settings: null };
      const existing = await plan();
      const dups = acc.items.filter((it) => it.dup).length;
      return {
        jobId: 'device', root: dir.name, total: acc.items.length, ignored: acc.ignored, folders: acc.folders, subdirs: acc.subdirs,
        totalSize: acc.items.reduce((s, it) => s + it.size, 0), duplicates: dups, existing,
        copies: acc.items.filter((it) => isWebp(it.name) && !it.dup).length,
        items: acc.items.map((it, i) => ({ i, rel: it.rel, size: it.size }))
      };
    },

    async scan(path, recursive) {
      return this.rescan(recursive);
    },
    rescan(recursive) {
      if (!chosenDir) throw new Error('Click Choose folder… to pick a folder on this device.');
      return this.scanHandle(chosenDir, recursive !== false);
    },

    async plan(jobId, settings) {
      job.settings = settings;
      const existing = await plan();
      return { convert: job.items.filter((it) => !it.dup).length, duplicates: job.items.filter((it) => it.dup).length, existing };
    },

    async convert(jobId, i) {
      const it = job.items[i];
      const s = job.settings;
      const out = outRel(it);
      try {
        if (it.dup) return { i, status: 'skip', out, reason: 'Duplicate name: another image in this folder already makes ' + webpName(it.name) + '.' };
        if (s.existing === 'skip') {
          const ex = await existingOut(it);
          if (ex) return { i, status: 'skip', out, outSize: ex.size, reason: 'A WebP with this name already exists, so it was left as is.' };
        }
        const file = await it.fh.getFile();
        if (isWebp(it.name)) {
          if (!(await isWebpFile(file))) return { i, status: 'fail', error: 'This .webp file is damaged or isn\'t a real WebP, so it wasn\'t copied.' };
          await writeOut(it, file);
          return { i, status: 'ok', copied: true, out, outSize: file.size };
        }
        const q = s.smallQ && file.size < s.smallKB * 1024 ? 100 : s.quality;
        const r = await W.converterPool.run({ blob: file, quality: q, settings: s });
        await writeOut(it, r.blob);
        return { i, status: 'ok', out, origW: r.origW, origH: r.origH, outW: r.outW, outH: r.outH, outSize: r.blob.size, quality: r.quality || q };
      } catch (e) {
        return { i, status: 'fail', error: explain(e) };
      }
    },

    async verify(jobId, offset, limit) {
      const items = [];
      for (let i = offset; i < Math.min(job.items.length, offset + limit); i++) {
        const it = job.items[i];
        if (it.dup) { items.push({ i, state: 'dup' }); continue; }
        const f = await existingOut(it);
        items.push({ i, state: !f ? 'missing' : (await isWebpFile(f)) ? 'ok' : 'invalid' });
      }
      return { items, next: offset + limit < job.items.length ? offset + limit : null };
    },

    async openFolder(jobId, rel) {
      return { ok: true, device: true, path: job.root + (rel ? SEP + rel : '') + SEP + OUT };
    },

    async saveReport(jobId, csv) {
      const d = new Date(); const p = (n) => String(n).padStart(2, '0');
      const name = 'webp-report-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.csv';
      const wd = await job.dir.getDirectoryHandle(OUT, { create: true });
      const fh = await wd.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(new Blob(['﻿' + csv], { type: 'text/csv' }));
      await w.close();
      return { ok: true, path: job.root + SEP + OUT + SEP + name };
    }
  };
})();
