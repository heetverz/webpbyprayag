/* API client for the local Node engine (server/server.js, /api/*).
   Without the engine on a web address, the page runs in web mode (browser only).
   Opened from disk (file://), a Demo backend with sample data is used so the
   interface can be previewed. Demo never touches files. */
(function () {
  'use strict';

  const W = window.WebpApp = window.WebpApp || {};

  /* Same fit math as js/worker.js */
  W.computeFit = function (w, h, maxW, maxH, enabled, upscale) {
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
  };

  /* Clean a pasted path. Returns { path, notes[] }.
     Handles: "quoted" paths from Explorer's Copy as path, file:/// links,
     %20 and other URL escapes, forward slashes on Windows paths, doubled
     slashes, trailing slashes, and a pasted image path (uses its folder). */
  W.normalizePath = function (raw) {
    const notes = [];
    let p = String(raw || '').replace(/[\r\n\t]+/g, ' ').trim();
    if (!p) return { path: '', notes };

    // several lines / paths pasted: keep the first
    const multi = p.match(/^"([^"]+)"\s+"/);
    if (multi) { p = multi[1]; notes.push('used the first of several paths'); }

    // surrounding quotes (straight or curly), possibly repeated
    const q = /^["'\u201c\u201d\u2018\u2019]+|["'\u201c\u201d\u2018\u2019]+$/g;
    if (q.test(p)) { p = p.replace(q, '').trim(); notes.push('quotes removed'); }

    // file:/// URL
    if (/^file:\/\//i.test(p)) {
      p = p.replace(/^file:\/\/\/?/i, '');
      if (/^localhost\//i.test(p)) p = p.slice(10);
      if (!/^[A-Za-z]:/.test(p) && !p.startsWith('/')) p = '/' + p;
      notes.push('file link converted');
    }
    // URL escapes such as %20
    if (/%[0-9A-Fa-f]{2}/.test(p)) {
      try { p = decodeURIComponent(p); notes.push('%20 and other codes decoded'); } catch (e) { /* keep as is */ }
    }
    // backslash-escaped spaces from a terminal: D:\My\ Folder or /home/me/My\ Folder
    if (/\\ /.test(p) && !/^[A-Za-z]:\\/.test(p)) { p = p.replace(/\\ /g, ' '); notes.push('escaped spaces fixed'); }

    const win = /^\/?[A-Za-z]:[\\/]?/.test(p) || p.startsWith('\\\\');
    if (win) {
      p = p.replace(/^\/([A-Za-z]:)/, '$1');                     // /D:/x -> D:/x
      if (p.includes('/')) { p = p.replace(/\//g, '\\'); notes.push('slashes fixed'); }
      const unc = p.startsWith('\\\\');
      p = (unc ? '\\\\' : '') + p.slice(unc ? 2 : 0).replace(/\\{2,}/g, '\\');
      p = p.replace(/^([a-z]):/, (m, d) => d.toUpperCase() + ':');
      if (/^[A-Za-z]:$/.test(p)) p += '\\';
      if (p.length > 3 && p.endsWith('\\')) p = p.replace(/\\+$/, '');
    } else {
      p = p.replace(/\/{2,}/g, '/');
      if (p.length > 1) p = p.replace(/\/+$/, '');
    }

    // a pasted image file -> its folder
    if (/\.(jpe?g|png|webp|gif)$/i.test(p)) {
      const cut = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
      if (cut > 0) { p = p.slice(0, cut); if (/^[A-Za-z]:$/.test(p)) p += '\\'; notes.push('used the folder of the pasted file'); }
    }
    return { path: p, notes };
  };

  /* ---------------- real backend ---------------- */
  async function call(name, body) {
    const res = await fetch('api/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    let data;
    try { data = await res.json(); } catch (e) { throw new Error('The engine sent an unreadable reply (HTTP ' + res.status + ').'); }
    if (res.status === 401 && data.needLogin && W.showLogin) W.showLogin();
    if (!res.ok || data.error) throw new Error(data.error || ('Request failed (HTTP ' + res.status + ').'));
    return data;
  }

  /* One image: the engine decides (skip / copy / fail / convert); conversion runs in a Web Worker. */
  async function convertOne(jobId, i) {
    const d = await call('item', { jobId, i });
    if (d.action !== 'convert') return d;
    const q = 'job=' + encodeURIComponent(jobId) + '&i=' + i;
    // absolute URLs: inside the worker, relative URLs would resolve against js/worker.js
    const abs = (p) => new URL(p, location.href).href;
    const r = await W.converterPool.run({ srcUrl: abs('api/source?' + q), saveUrl: abs('api/save?' + q), quality: d.quality, settings: d.settings });
    r.i = i;
    return r;
  }

  const Real = {
    demo: false,
    env: () => call('env'),
    login: (pin) => call('login', { pin }),
    browse: (path) => call('browse', { path }),
    pickFolder: (start) => call('pick-folder', { start }),
    scan: (path, recursive) => call('scan', { path, recursive }),
    plan: (jobId, settings) => call('plan-output', { jobId, settings }),
    convert: (jobId, i) => convertOne(jobId, i).catch((e) => ({ i, status: 'fail', error: e.message })),
    verify: (jobId, offset, limit) => call('verify', { jobId, offset, limit }),
    openFolder: (jobId, rel) => call('open-folder', { jobId, rel }),
    saveReport: (jobId, csv) => call('report', { jobId, csv })
  };

  /* ---------------- demo backend ---------------- */
  let seed = 7;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const demoTree = {
    'C:\\': ['Users', 'Program Files', 'Windows'],
    'C:\\Users': ['Public', 'IT 13'],
    'C:\\Users\\IT 13': ['Desktop', 'Documents', 'Downloads', 'Pictures'],
    'D:\\': ['MCP', 'Shopify', 'Clients'],
    'D:\\Shopify': ['products', 'banners', 'collections'],
    'D:\\Shopify\\products': ['Men', 'Women', 'Kids', 'Accessories'],
    'D:\\Shopify\\products\\Men': ['Jeans', 'Shirts'],
    'D:\\Shopify\\products\\Women': ['Dresses', 'Tops'],
    'D:\\Clients': ['Verz', 'Archive']
  };

  const words = ['classic', 'slim', 'cotton', 'linen', 'denim', 'summer', 'everyday', 'relaxed', 'organic', 'premium'];
  const things = ['shirt', 'jeans', 'dress', 'cap', 'tee', 'hoodie', 'skirt', 'jacket', 'scarf', 'belt'];
  const shapes = [[3000, 3000], [3000, 2000], [2000, 3000], [4000, 1000], [2400, 3000], [1200, 1200], [800, 600], [5000, 5000], [1600, 2400]];

  let demoJob = null;

  function makeDemoJob(root, recursive) {
    seed = 11;
    const folders = recursive
      ? ['', 'Men', 'Men\\Jeans', 'Men\\Shirts', 'Women', 'Women\\Dresses', 'Women\\Tops', 'Kids', 'Accessories']
      : [''];
    const items = [];
    folders.forEach((f, fi) => {
      const n = 14 + Math.floor(rnd() * 26);
      for (let k = 0; k < n; k++) {
        const base = pick(words) + '-' + pick(things) + '-' + String(100 + fi * 40 + k).padStart(3, '0');
        const roll = rnd();
        const ext = roll < 0.65 ? 'jpg' : roll < 0.92 ? 'png' : 'webp';
        const [w, h] = pick(shapes);
        const big = w * h > 4e6;
        const size = Math.round(big ? 900e3 + rnd() * 3.2e6 : 60e3 + rnd() * 380e3);
        items.push({ rel: (f ? f + '\\' : '') + base + '.' + ext, size, w, h, ext });
      }
    });
    // a duplicate name pair and a broken file, so every state shows
    items.push({ rel: 'Men\\classic-shirt-777.jpg', size: 512e3, w: 3000, h: 3000, ext: 'jpg' });
    items.push({ rel: 'Men\\classic-shirt-777.png', size: 1.4e6, w: 3000, h: 3000, ext: 'png' });
    items.push({ rel: 'Kids\\scan-old-04.jpg', size: 2.1e6, w: 0, h: 0, ext: 'jpg', broken: true });
    items.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));
    items.forEach((it, i) => { it.i = i; });

    const seen = new Set();
    let dups = 0;
    items.forEach((it) => {
      const key = it.rel.replace(/\.(jpe?g|png|webp)$/i, '').toLowerCase();
      if (seen.has(key)) { it.dup = true; dups++; } else seen.add(key);
    });
    demoJob = { id: 'demo', root, items };
    const withImages = new Set(items.map((it) => folderOf(it.rel)));
    return {
      jobId: 'demo', root,
      total: items.length, ignored: 23, folders: folders.length + 2,
      foldersWithImages: withImages.size,
      totalSize: items.reduce((s, it) => s + it.size, 0),
      duplicates: dups, existing: 0, copies: items.filter((it) => it.ext === 'webp' && !it.dup).length,
      items: items.map(({ i, rel, size }) => ({ i, rel, size }))
    };
  }

  function folderOf(rel) { const p = Math.max(rel.lastIndexOf('\\'), rel.lastIndexOf('/')); return p < 0 ? '' : rel.slice(0, p); }
  function outRel(rel) { const f = folderOf(rel); const name = rel.slice(f ? f.length + 1 : 0).replace(/\.(jpe?g|png)$/i, '.webp'); return (f ? f + '\\' : '') + 'webp\\' + name; }

  const Demo = {
    demo: true,
    async env() {
      await wait(150);
      return { php: 'preview', driver: 'Preview', webp: true, os: 'Windows', memoryLimit: '1024M' };
    },
    async browse(path) {
      await wait(90);
      if (!path) return { path: '', parent: null, dirs: ['C:\\', 'D:\\'].map((d) => ({ name: d, path: d })) };
      const kids = demoTree[path] || [];
      const parent = /^[A-Z]:\\$/.test(path) ? '' : (path.slice(0, path.lastIndexOf('\\')) || '').replace(/^([A-Z]:)$/, '$1\\');
      return { path, parent, dirs: kids.map((n) => ({ name: n, path: path.replace(/\\$/, '') + '\\' + n })) };
    },
    async pickFolder() {
      // The real desktop dialog needs the PHP engine; preview uses the in-page browser.
      return { unsupported: true };
    },
    async scan(path, recursive) {
      if (!path) throw new Error('Enter or choose a folder first.');
      await wait(500);
      return makeDemoJob(path, recursive);
    },
    async plan(jobId, settings) {
      await wait(150);
      demoJob.settings = settings;
      return { convert: demoJob.items.filter((it) => !it.dup).length, duplicates: demoJob.items.filter((it) => it.dup).length, existing: 0, webpFolders: new Set(demoJob.items.map((it) => folderOf(it.rel))).size };
    },
    async convert(jobId, i) {
      const it = demoJob.items[i];
      const s = demoJob.settings;
      await wait(35 + rnd() * 70);
      if (it.dup) return { i, status: 'skip', reason: 'Duplicate name: another image in this folder already makes ' + outRel(it.rel).split('\\').pop() };
      if (it.broken) return { i, status: 'fail', error: 'The file is damaged or isn\'t a real JPG, so it couldn\'t be read.' };
      if (it.ext === 'webp') return { i, status: 'ok', copied: true, origW: it.w, origH: it.h, outW: it.w, outH: it.h, outSize: it.size, out: outRel(it.rel) };
      const [ow, oh] = W.computeFit(it.w, it.h, s.maxW, s.maxH, s.resize, !s.noUpscale);
      const q = s.smallQ && it.size < s.smallKB * 1024 ? 100 : s.quality;
      const area = (ow * oh) / (it.w * it.h);
      const ratio = (q === 100 ? 0.75 : 0.06 + (q / 100) * 0.16) * (it.ext === 'png' ? 0.6 : 1);
      const outSize = Math.max(4000, Math.round(it.size * area * ratio * (0.8 + rnd() * 0.4)));
      return { i, status: 'ok', origW: it.w, origH: it.h, outW: ow, outH: oh, outSize, quality: q, out: outRel(it.rel) };
    },
    async verify(jobId, offset, limit) {
      await wait(120);
      const slice = demoJob.items.slice(offset, offset + limit);
      return {
        items: slice.map((it) => ({ i: it.i, state: it.dup ? 'dup' : (it.broken ? 'missing' : 'ok') })),
        next: offset + limit < demoJob.items.length ? offset + limit : null
      };
    },
    async openFolder() { await wait(60); return { ok: true, demo: true }; },
    async saveReport() { await wait(150); return { ok: true, path: demoJob.root + '\\webp\\webp-report.csv' }; }
  };

  /* pick backend: try the real engine once.
     No engine but a real web address (e.g. GitHub Pages): web mode, where the
     browser converts folders and ZIP files on this device by itself.
     Opened as a file (file://): preview with sample data. */
  W.api = Real;
  W.connect = async function () {
    if (location.protocol === 'file:') { W.api = Demo; return Demo.env(); }
    try {
      const env = await Real.env();
      if (!env || !env.engine) throw new Error('no engine');
      W.api = Real;
      return env;
    } catch (e) {
      W.api = W.Device;
      return { web: true, local: false, engine: 'Browser', version: '', urls: [] };
    }
  };
  W.folderOf = folderOf;
})();
