/* UI wiring: settings, scan, run, cross-check, report. */
(function () {
  'use strict';
  const W = window.WebpApp;
  const $ = (s) => document.getElementById(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const R = W.Results;
  const RING = 540.35;

  const state = { job: null, proc: null, existing: 'skip', running: false, startedAt: 0 };

  /* ---------- toasts ---------- */
  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    $('toasts').appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }

  /* ---------- settings ---------- */
  const KEYS = ['optRecursive', 'optResize', 'maxW', 'maxH', 'optLimitH', 'quality', 'optSmallQ', 'smallKB', 'optAlpha', 'optParallel', 'optBatch'];
  function settings() {
    return {
      recursive: $('optRecursive').checked,
      resize: $('optResize').checked,
      maxW: parseInt($('maxW').value, 10) || 0,
      maxH: $('optLimitH').checked ? parseInt($('maxH').value, 10) || 0 : 0,
      noUpscale: true, // never enlarge: only images larger than the max size are resized
      quality: parseInt($('quality').value, 10) || 90,
      smallQ: $('optSmallQ').checked,
      smallKB: parseInt($('smallKB').value, 10) || 300,
      transparency: $('optAlpha').checked,
      existing: state.existing,
      parallel: parseInt($('optParallel').value, 10) || 2,
      refresh: parseInt($('optBatch').value, 10) || 50
    };
  }
  function save() {
    try {
      const o = {}; KEYS.forEach((k) => { const el = $(k); o[k] = el.type === 'checkbox' ? el.checked : el.value; });
      // a folder or ZIP picked in the browser can't be reopened from its name, so it isn't remembered
      const browserOnly = W.api && (W.api.device || (W.api.zip && !W.api.serverPath));
      o.v = 3; o.existing = state.existing; o.src = browserOnly ? '' : $('srcPath').value;
      localStorage.setItem('webp-settings', JSON.stringify(o));
    } catch (e) { /* storage unavailable */ }
  }
  function load() {
    try {
      const o = JSON.parse(localStorage.getItem('webp-settings') || 'null');
      if (!o) return;
      if ((o.v || 0) < 3 && String(o.quality) === '80') o.quality = '90'; // v3: default quality 90
      KEYS.forEach((k) => { if (o[k] === undefined) return; const el = $(k); if (el.type === 'checkbox') el.checked = o[k]; else el.value = o[k]; });
      if (o.existing) setExisting(o.existing);
      if (o.src) $('srcPath').value = o.src;
    } catch (e) { /* ignore */ }
  }
  function setExisting(v) {
    state.existing = v;
    document.querySelectorAll('[data-exist]').forEach((b) => b.setAttribute('aria-checked', b.dataset.exist === v));
  }

  /* ---------- live UI bits ---------- */
  function syncQuality() {
    const q = $('quality');
    $('qualityOut').textContent = q.value + '%';
    q.style.setProperty('--p', ((q.value - 1) / 99 * 100) + '%');
  }
  function syncResize() {
    document.querySelectorAll('[data-resize]').forEach((el) => el.classList.toggle('disabled-block', !$('optResize').checked));
    renderFit();
  }

  const EXAMPLES = [[3000, 3000], [3000, 2000], [2000, 3000], [4000, 1000], [800, 600]];
  let fitSel = 1;
  function renderFit() {
    $('maxH').disabled = !$('optLimitH').checked;
    const s = settings();
    const list = EXAMPLES.map(([w, h], k) => {
      const [ow, oh] = W.computeFit(w, h, s.maxW, s.maxH, s.resize, !s.noUpscale);
      return '<li data-k="' + k + '" class="' + (k === fitSel ? 'on' : '') + '"><span>' + w + ' × ' + h + '</span><b>' + ow + ' × ' + oh + '</b></li>';
    }).join('');
    const [w, h] = EXAMPLES[fitSel];
    const [ow, oh] = W.computeFit(w, h, s.maxW, s.maxH, s.resize, !s.noUpscale);
    // draw max box and output image to scale
    const bw = s.resize && s.maxW ? s.maxW : Math.max(ow, 1);
    const bh = s.resize && s.maxH ? s.maxH : Math.max(oh, 1);
    const big = Math.max(bw, bh, ow, oh);
    const k = 84 / big;
    const BX = 60 - bw * k / 2, BY = 48 - bh * k / 2;
    const IX = 60 - ow * k / 2, IY = 48 - oh * k / 2;
    $('fitPreview').innerHTML =
      '<svg viewBox="0 0 120 96" role="img" aria-label="Output ' + ow + ' by ' + oh + ' inside the maximum box">'
      + (s.resize ? '<rect class="box" x="' + BX.toFixed(1) + '" y="' + BY.toFixed(1) + '" width="' + (bw * k).toFixed(1) + '" height="' + (bh * k).toFixed(1) + '" rx="2"/>' : '')
      + '<rect class="img" x="' + IX.toFixed(1) + '" y="' + IY.toFixed(1) + '" width="' + (ow * k).toFixed(1) + '" height="' + (oh * k).toFixed(1) + '" rx="3"/></svg>'
      + '<ul aria-label="Examples: original to output">' + list + '</ul>';
  }

  function renderTree(scan) {
    const sep = scan && (scan.zip || (scan.root.includes('/') && !scan.root.includes('\\'))) ? '/' : '\\';
    const root = scan ? (scan.zip ? scan.outName.replace(/\.zip$/i, '') : scan.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || scan.root) : 'products';
    let sub = 'Men';
    let a = 'shirt.jpg', b = 'jeans.png';
    if (scan && scan.items.length) {
      const top = scan.items.find((it) => !W.folderOf(it.rel));
      const nested = scan.items.find((it) => W.folderOf(it.rel));
      if (top) a = top.rel;
      if (nested) { sub = W.folderOf(nested.rel); b = nested.rel.slice(sub.length + 1); }
    }
    const webp = (n) => n.replace(/\.(jpe?g|png)$/i, '.webp');
    const showSub = !scan || scan.items.some((it) => W.folderOf(it.rel));
    const cap = scan && scan.zip
      ? 'Saved as a new ZIP, <b>' + esc(scan.outName) + '</b>. Inside it, each folder gets its own webp folder. The original ZIP isn\'t changed.'
      : 'Each folder gets its own webp folder. File names stay the same.';
    $('rowLayout').hidden = !(scan && scan.files && !scan.single);
    $('rowExisting').hidden = !!(scan && scan.files);
    if (scan && scan.files) {
      const one = scan.items[0] ? scan.items[0].rel : 'photo.jpg';
      const separate = W.FilesJob.layout === 'files';
      $('layoutNote').textContent = separate
        ? (typeof window.showDirectoryPicker === 'function' ? 'One .webp per image, saved in a folder you choose' : 'One .webp per image, each downloaded')
        : 'One ZIP file with every WebP inside';
      $('tree').innerHTML = '<span class="cap">' + (scan.single
        ? 'Saved as <b>' + esc(scan.outName) + '</b> (you choose where, or it goes to Downloads). The original isn\'t changed.'
        : separate ? 'Each image is saved as its own .webp file, with the same name. The originals aren\'t changed.'
        : 'Saved together as <b>' + esc(scan.outName) + '</b> (you choose where, or it goes to Downloads). The originals aren\'t changed.') + '</span>'
        + '<span class="t">' + esc(one) + '</span><span class="arrow">→</span><span class="t w">' + esc(webp(one).replace(/\.webp$/i, '') + '.webp') + '</span>';
      return;
    }
    $('tree').innerHTML =
      '<span class="cap">' + cap + '</span>'
      + '<span class="t f">' + esc(root) + sep + '</span><span class="arrow"></span><span class="t w">' + esc(root) + sep + 'webp' + sep + '</span>'
      + '<span class="t">&nbsp;&nbsp;' + esc(a) + '</span><span class="arrow">→</span><span class="t">&nbsp;&nbsp;' + esc(webp(a)) + '</span>'
      + (showSub
        ? '<span class="t f">&nbsp;&nbsp;' + esc(sub) + sep + '</span><span class="arrow"></span><span class="t w">&nbsp;&nbsp;' + esc(sub) + sep + 'webp' + sep + '</span>'
        + '<span class="t">&nbsp;&nbsp;&nbsp;&nbsp;' + esc(b) + '</span><span class="arrow">→</span><span class="t">&nbsp;&nbsp;&nbsp;&nbsp;' + esc(webp(b)) + '</span>'
        : '');
  }

  function showPane(name) {
    document.querySelectorAll('.stage .pane').forEach((p) => { p.hidden = p.dataset.state !== name; });
  }

  /* ---------- scan ---------- */
  async function scan() {
    const path = $('srcPath').value.trim();
    if (!path) { toast('Choose a folder first.'); return; }
    const box = $('scanSummary');
    box.hidden = false; box.textContent = 'Scanning ' + path + '…';
    $('btnStart').disabled = true;
    try {
      const own = W.api.device || W.api.zip; // picked in the browser: scan the chosen folder / ZIP again
      let r = own ? await W.api.rescan($('optRecursive').checked) : await W.api.scan(path, $('optRecursive').checked);
      // Parent folder with images only in its subfolders: include subfolders automatically.
      if (r.total === 0 && r.subdirs > 0 && !$('optRecursive').checked) {
        $('optRecursive').checked = true;
        save();
        toast('The images are in subfolders, so "Include subfolders" was turned on.');
        box.textContent = 'Scanning ' + path + ' and its subfolders…';
        r = own ? await W.api.rescan(true) : await W.api.scan(path, true);
      }
      state.job = r;
      save();
      const folders = new Set(r.items.map((it) => W.folderOf(it.rel))).size;
      box.innerHTML = '<b>' + W.fmtNum(r.total) + ' image' + (r.total === 1 ? '' : 's') + '</b>' + (r.files ? '' : ' in ' + W.fmtNum(folders) + ' folder' + (folders === 1 ? '' : 's')) + ', ' + W.fmtBytes(r.totalSize) + '. '
        + (r.total ? 'Average image size: <b>' + (r.totalSize / r.total / 1048576).toFixed(r.totalSize / r.total < 1048576 ? 2 : 1) + ' MB</b>. ' : '')
        + bigInfo(r.items)
        + (r.copies ? W.fmtNum(r.copies) + ' already WebP, copied into the webp folder as they are. ' : '')
        + (r.ignored ? W.fmtNum(r.ignored) + ' other files ignored.' : '')
        + (r.duplicates ? '<span class="warn">' + r.duplicates + ' image' + (r.duplicates === 1 ? ' has' : 's have') + ' the same name as another image in its folder (for example photo.jpg and photo.png or photo.webp). Only one is saved, the other is listed as skipped.</span>' : '');
      $('readyCount').textContent = W.fmtNum(r.total);
      $('readyLabel').textContent = r.total === 1 ? 'image ready' : 'images ready';
      $('btnStart').textContent = 'Convert ' + W.fmtNum(r.total) + ' images';
      $('btnStart').disabled = r.total === 0;
      $('dropTitle').textContent = path;
      $('dropSub').textContent = r.files ? 'Drop more images here to replace this list, or click to choose a folder.' : r.zip ? 'Click to choose a folder, or drop another ZIP here.' : 'Click to choose a different folder.';
      if (r.files) $('btnStart').textContent = r.total === 1 ? 'Convert image' : 'Convert ' + W.fmtNum(r.total) + ' images';
      renderTree(r);
      if (r.total === 0) toast(r.zip ? 'No JPG or PNG images found in this ZIP.' : 'No JPG or PNG images found in this folder.');
    } catch (e) {
      box.innerHTML = '<span class="warn">' + esc(e.message) + '</span>';
      state.job = null;
    }
  }

  /* ---------- folder path: choose, paste, type ---------- */
  function setPath(raw, opts) {
    // On another device a typed path can't be opened by the browser: guide to the folder window instead.
    if (W.serverApi && !W.serverApi.local) {
      const { path } = W.normalizePath(raw);
      const note = $('pathNote');
      note.className = 'path-note bad';
      note.textContent = path
        ? 'Browsers can\'t open a folder from a typed path. In the folder window, paste it into the address bar at the top: ' + path
        : 'Click Choose folder… or Choose ZIP… to pick images on this device.';
      note.hidden = false;
      if (path) {
        try { navigator.clipboard.writeText(path).catch(() => {}); } catch (e) { /* ignore */ }
        if (/\.zip$/i.test(path)) { if (!(opts && opts.noScan)) chooseZip(); }
        else if (W.canUseOwnFolders && !(opts && opts.noScan)) chooseFolder();
      }
      return '';
    }
    const { path, notes } = W.normalizePath(raw);
    // a typed/pasted path to a .zip on the computer running the engine
    if (/\.zip$/i.test(path) && W.serverApi && !W.api.demo) {
      $('srcPath').value = path;
      $('btnClear').hidden = false;
      $('pathNote').hidden = true;
      if (!(opts && opts.noScan)) openZipPath(path);
      return path;
    }
    // a typed/pasted path is a folder on the computer running the engine
    if (W.serverApi) W.api = W.serverApi;
    $('srcPath').readOnly = false;
    const input = $('srcPath');
    input.value = path;
    $('btnClear').hidden = !path;
    const note = $('pathNote');
    if (path && notes.length && !(opts && opts.quiet)) {
      note.className = 'path-note'; note.textContent = 'Path cleaned: ' + notes.join(', ') + '.'; note.hidden = false;
    } else note.hidden = true;
    if (path && !(opts && opts.noScan)) scan();
    return path;
  }

  async function chooseFolder() {
    // Preferred: the browser's own folder window, on whatever device is using the page.
    if (W.canUseOwnFolders && !W.api.demo) {
      let dir;
      try { dir = await W.Device.choose(); } catch (e) {
        if (e && e.name === 'AbortError') return; // closed the window
        toast(e.message || 'The folder couldn\'t be opened.');
        return;
      }
      W.api = W.Device;
      $('pathNote').hidden = true;
      $('srcPath').value = dir.name;
      $('srcPath').readOnly = true;
      $('btnClear').hidden = true;
      $('pathNote').hidden = true;
      scan();
      return;
    }
    if (!W.serverApi || !W.serverApi.local) {
      toast(window.isSecureContext ? 'This browser can\'t open folders. Use Chrome or Edge on a computer, or click Choose ZIP….'
        : 'To use folders on this device, open the https:// address shown on the main computer.');
      return;
    }
    const start = $('srcPath').value.trim();
    let r;
    try { r = await W.api.pickFolder(start); } catch (e) { r = { unsupported: true, error: e.message }; }
    if (r && r.path) { setPath(r.path, { quiet: true }); return; }
    if (r && r.cancelled) return;
    if (r && r.error) toast('The desktop folder window isn\'t available here, so the built-in browser is used.');
    const p = await W.pickFolder(start);
    if (p) setPath(p, { quiet: true });
  }

  /* ---------- single images ---------- */
  function chooseImages() {
    if (W.api.demo) { toast('Converting images needs the real tool (start.bat) or the web version.'); return; }
    if (state.running) return;
    $('imgInput').value = '';
    $('imgInput').click();
  }

  function openImageFiles(list) {
    if (!list || !list.length) return;
    if (W.api.demo) { toast('Converting images needs the real tool (start.bat) or the web version.'); return; }
    const n = W.FilesJob.useFiles(list);
    if (!n) { toast('Choose JPG, PNG or WebP images.'); return; }
    if (n < list.length) toast((list.length - n) + ' file' + (list.length - n === 1 ? ' isn\'t an image' : 's aren\'t images') + ' and will be ignored.');
    W.api = W.FilesJob;
    $('srcPath').value = W.FilesJob.name;
    $('srcPath').readOnly = true;
    $('btnClear').hidden = true;
    $('pathNote').hidden = true;
    showPane('idle'); $('results').hidden = true;
    scan();
  }

  /* ---------- ZIP files ---------- */
  function chooseZip() {
    if (W.api.demo) { toast('ZIP files need the real tool (start.bat) or the web version.'); return; }
    $('zipInput').value = '';
    $('zipInput').click();
  }

  function openZipFile(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) { toast('That isn\'t a .zip file.'); return; }
    W.ZipJob.useFile(file);
    W.api = W.ZipJob;
    $('srcPath').value = file.name;
    $('srcPath').readOnly = true;
    $('btnClear').hidden = true;
    $('pathNote').hidden = true;
    scan();
  }

  async function openZipPath(path) {
    const box = $('scanSummary');
    box.hidden = false; box.textContent = 'Opening ' + path + '…';
    try {
      await W.ZipJob.usePath(path);
      W.api = W.ZipJob;
      scan();
    } catch (e) {
      box.innerHTML = '<span class="warn">' + esc(e.message) + '</span>';
      state.job = null;
      $('btnStart').disabled = true;
    }
  }

  /** Drop a ZIP or a folder on the page. */
  async function onDrop(e) {
    e.preventDefault();
    $('drop').classList.remove('over');
    if (state.running) return;
    const item = e.dataTransfer.items && e.dataTransfer.items[0];
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    const dropped = [...(e.dataTransfer.files || [])]; // read now: the list is emptied after the first await
    if (item && item.kind === 'file' && typeof item.getAsFileSystemHandle === 'function' && W.canUseOwnFolders && !W.api.demo) {
      let h = null;
      try { h = await item.getAsFileSystemHandle(); } catch (x) { h = null; }
      if (h && h.kind === 'directory') {
        try {
          if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') { toast('The browser needs permission to save the WebP files in this folder.'); return; }
        } catch (x) { toast('The browser needs permission to save the WebP files in this folder.'); return; }
        W.api = W.Device;
        $('srcPath').value = h.name; $('srcPath').readOnly = true; $('btnClear').hidden = true; $('pathNote').hidden = true;
        W.Device.use(h);
        scan();
        return;
      }
    }
    if (file && /\.zip$/i.test(file.name)) { openZipFile(file); return; }
    const imgs = dropped.filter(W.isImageFile);
    if (imgs.length) { openImageFiles(imgs); return; }
    toast('Drop JPG or PNG images, a folder or a .zip file here.');
  }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) { toast('The clipboard is empty. Copy a folder path first.'); return; }
      setPath(text);
    } catch (e) {
      $('srcPath').focus();
      toast('Press Ctrl+V to paste the path into the box.');
    }
  }

  /* ---------- run ---------- */
  async function start(indexes) {
    if (!state.job || state.running) return;
    const s = settings();
    if (s.resize && !s.maxW && !s.maxH) { toast('Enter a maximum width or height, or turn resizing off.'); return; }
    if ($('btnStart').dataset.blocked) { toast('This browser can\'t create WebP files. Open this page in Chrome or Edge.'); return; }
    if (!W.api.demo) W.converterPool.resize(s.parallel);
    save();
    try {
      const p = await W.api.plan(state.job.jobId, s);
      if (p.existing && s.existing === 'skip') toast(W.fmtNum(p.existing) + ' WebP files already exist and will be skipped.');
    } catch (e) { toast(e.message); return; }

    if (!indexes) R.reset(state.job.items, state.job.root, state.job.folders);
    const list = indexes || state.job.items.map((it) => it.i);
    state.running = true;
    state.startedAt = performance.now();
    showPane('running');
    $('results').hidden = true;
    lock(true);

    state.proc = new W.BatchProcessor({
      indexes: list,
      concurrency: s.parallel,
      refreshEvery: s.refresh,
      worker: (i) => W.api.convert(state.job.jobId, i),
      onResult: (res, refresh) => { R.set(res); if (refresh && !$('results').hidden) R.render(); },
      onProgress: progress,
      onDone: finished
    });
    state.proc.start();
  }

  function progress(p) {
    const frac = p.total ? p.done / p.total : 0;
    $('ringFg').style.strokeDashoffset = (RING * (1 - frac)).toFixed(1);
    $('pct').textContent = Math.floor(frac * 100) + '%';
    $('runState').textContent = p.cancelled ? 'Stopping…' : p.paused ? 'Paused' : 'Converting';
    $('stage').classList.toggle('paused', p.paused);
    $('cDone').textContent = W.fmtNum(p.done);
    $('cLeft').textContent = W.fmtNum(p.left);
    $('cFail').textContent = W.fmtNum(p.failed);
    $('cFail').classList.toggle('has', p.failed > 0);
    const row = R.rows[p.current];
    if (row) $('nowFile').textContent = row.rel;
    if (p.done > 2 && !p.paused) {
      const perImg = p.elapsed / p.done;
      const rate = Math.round(60000 / perImg);
      $('eta').textContent = W.fmtNum(rate) + ' images a minute, about ' + dur(perImg * p.left) + ' left';
    } else if (p.paused) $('eta').textContent = 'Images already started will finish, then it waits.';
    $('btnPause').hidden = p.paused;
    $('btnResume').hidden = !p.paused;
  }

  function dur(ms) {
    const s = Math.round(ms / 1000);
    if (s < 60) return s + ' sec';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' min ' + (s % 60) + ' sec';
    return Math.floor(m / 60) + ' hr ' + (m % 60) + ' min';
  }

  async function finished(info) {
    state.running = false;
    lock(false);
    $('runState').textContent = 'Checking…';
    $('nowFile').textContent = 'Checking every image has its WebP…';
    $('eta').textContent = '\u00a0';
    await verify();
    state.zipOut = null;
    if (W.api.finalize) {
      $('runState').textContent = 'Saving…';
      $('nowFile').textContent = 'Writing the WebP ZIP…';
      try {
        state.zipOut = await W.api.finalize();
        if (state.zipOut) toast((state.zipOut.downloaded ? 'Downloaded ' : 'Saved ') + state.zipOut.name + ' (' + W.fmtBytes(state.zipOut.size) + ').');
      } catch (e) {
        state.zipOut = { error: e.message || 'Saving the ZIP failed.' };
        toast('The WebP ZIP couldn\'t be saved: ' + state.zipOut.error);
      }
    }
    showDone(info);
  }

  async function verify() {
    if (!state.job) return;
    let offset = 0;
    try {
      while (offset !== null) {
        const r = await W.api.verify(state.job.jobId, offset, 500);
        r.items.forEach((v) => { const row = R.rows[v.i]; if (row) row.verify = v.state; });
        offset = r.next;
      }
    } catch (e) { toast('Check failed: ' + e.message); }
  }

  /** Warning shown after a scan when some originals are very large (slow, need a lot of memory). */
  const BIG_MB = 20;
  function bigInfo(items) {
    const big = items.filter((it) => it.size >= BIG_MB * 1048576);
    if (!big.length) return '';
    const top = big.reduce((a, b) => (b.size > a.size ? b : a));
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return '<span class="warn">' + W.fmtNum(big.length) + ' image' + (big.length === 1 ? ' is' : 's are') + ' larger than ' + BIG_MB + ' MB'
      + ' (largest: ' + esc(top.rel) + ', ' + W.fmtBytes(top.size) + '). They take longer to convert; keep "Resize large images" on. </span>';
  }

  function showDone(info) {
    const s = R.stats();
    const folders = s.webpFolders.size;
    const missing = R.rows.filter((r) => r.verify === 'missing' || r.verify === 'invalid' || (r.status === 'wait' && r.verify !== 'dup'));
    $('doneKicker').textContent = info && info.cancelled ? 'Stopped' : 'Finished in ' + dur(info ? info.elapsed : 0);
    $('doneKicker').classList.toggle('warn', !!(info && info.cancelled) || s.fail > 0);
    $('doneHead').textContent = W.fmtNum(s.ok) + ' image' + (s.ok === 1 ? '' : 's') + (W.api.files ? ' converted' : ' converted in ' + W.fmtNum(folders) + ' folder' + (folders === 1 ? '' : 's'));
    $('doneSub').textContent = [s.copied ? W.fmtNum(s.copied) + ' WebP copied' : '', s.skip ? W.fmtNum(s.skip) + ' skipped' : '', s.fail ? W.fmtNum(s.fail) + ' failed' : '', 'saved ' + W.fmtBytes(Math.max(0, s.saved)) + ' (' + s.savedPct + '%)'].filter(Boolean).join(', ') + '.';
    const cb = $('checkBox');
    if (missing.length) {
      const failed = missing.filter((r) => r.status === 'fail').length;
      const other = missing.length - failed;
      cb.className = 'check warn';
      cb.innerHTML = [
        other ? W.fmtNum(other) + ' image' + (other === 1 ? ' has' : 's have') + ' no WebP yet.' : '',
        failed ? W.fmtNum(failed) + ' image' + (failed === 1 ? '' : 's') + ' couldn\'t be converted. See "Failed" in the report below.' : ''
      ].filter(Boolean).join(' ') + ' <button type="button" class="btn-quiet" id="btnMissing">Try again</button>';
      $('btnMissing').onclick = () => start(missing.map((r) => r.i));
    } else {
      cb.className = 'check ok';
      cb.textContent = W.api.files ? 'Checked: every image has its WebP.' : W.api.zip ? 'Checked: every image has its WebP in the new ZIP.' : 'Checked: every image has its WebP in the right folder.';
    }
    if (W.api.zip && state.zipOut) {
      const z = state.zipOut;
      cb.insertAdjacentHTML('beforeend', z.error
        ? '<br><span class="warn">The ZIP wasn\'t saved: ' + esc(z.error) + '</span>'
        : z.separate ? '<br>' + (z.downloaded ? 'Downloaded ' : 'Saved ') + esc(z.name) + (z.downloaded ? ' to your Downloads folder.' : ' in <b>' + esc(z.path.replace(/^the folder /, '')) + '</b>.')
        : '<br>' + (z.downloaded ? 'Downloaded as ' : 'Saved as ') + '<b>' + esc(z.path || z.name) + '</b>.');
    }
    $('btnOpen').textContent = W.api.files ? 'Where is it saved?' : W.api.zip ? (W.api.serverPath ? 'Show the ZIP' : 'Where is the ZIP?') : 'Open output folder';
    $('btnOpen').hidden = !W.api.zip && !!W.web;
    const bigger = R.rows.filter((r) => R.isBigger(r));
    const bb = $('biggerBox');
    bb.hidden = !bigger.length;
    if (bigger.length) {
      const extra = bigger.reduce((t, r) => t + r.outSize - r.size, 0);
      const q100 = bigger.filter((r) => r.quality > (parseInt($('quality').value, 10) || 90)).length;
      bb.innerHTML = W.fmtNum(bigger.length) + ' WebP file' + (bigger.length === 1 ? ' is' : 's are') + ' bigger than the original (' + W.fmtBytes(extra) + ' more in total).'
        + (q100 ? ' ' + (q100 === bigger.length ? 'They were' : W.fmtNum(q100) + ' of them were') + ' given extra quality because the original is under ' + $('smallKB').value + ' KB. Turn that option off or lower the limit to make them smaller.' : ' Try a lower quality for these.')
        + ' <button type="button" class="btn-quiet" id="btnBigger">Show them</button>';
      $('btnBigger').onclick = () => {
        const v = document.querySelector('[data-view="images"]'); if (v) v.click();
        const f = document.querySelector('[data-filter="bigger"]'); if (f) f.click();
        const t = $('tbl'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    }
    const max = Math.max(s.before, s.after, 1);
    $('sBefore').textContent = W.fmtBytes(s.before);
    $('sAfter').textContent = W.fmtBytes(s.after);
    $('barBefore').style.width = '0'; $('barAfter').style.width = '0';
    showPane('done');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      $('barBefore').style.width = (s.before / max * 100) + '%';
      $('barAfter').style.width = Math.max(1, s.after / max * 100) + '%';
    }));
    $('results').hidden = false;
    R.render();
  }

  function lock(on) {
    document.querySelectorAll('.settings input, .settings button, .settings select').forEach((el) => { el.disabled = on; });
  }

  W.openFolder = async function (rel) {
    if (!state.job) return;
    try {
      const r = await W.api.openFolder(state.job.jobId, rel || '');
      toast(r.demo ? 'In the real tool this opens the folder in Explorer.'
        : W.api.files && state.zipOut && state.zipOut.separate ? (state.zipOut.downloaded ? state.zipOut.name + ' were downloaded to your Downloads folder.' : 'Saved in ' + r.path + '.')
        : W.api.files ? 'Saved as ' + r.path + (state.zipOut && state.zipOut.downloaded ? ' in your Downloads folder.' : ' where you chose to save it.')
        : r.zip ? 'The WebP ZIP was saved as ' + r.path + (state.zipOut && state.zipOut.downloaded ? ' in your Downloads folder.' : ' where you chose to save it.')
        : r.device ? 'Saved on this device in ' + r.path
        : r.remote ? 'Saved on the main computer in ' + r.path : 'Opened ' + r.path);
    } catch (e) { toast(e.message); }
  };

  /* ---------- events ---------- */
  document.addEventListener('DOMContentLoaded', async () => {
    load();
    $('btnClear').hidden = !$('srcPath').value;
    syncQuality(); syncResize(); renderTree(null);

    $('btnChoose').addEventListener('click', chooseFolder);
    $('drop').addEventListener('click', chooseFolder);
    $('btnPaste').addEventListener('click', pasteFromClipboard);
    $('btnZip').addEventListener('click', chooseZip);
    $('btnImages').addEventListener('click', chooseImages);
    $('imgInput').addEventListener('change', (e) => openImageFiles(e.target.files ? [...e.target.files] : []));
    // paste copied images (e.g. a screenshot) with Ctrl+V
    document.addEventListener('paste', (e) => {
      if (state.running || e.target === $('srcPath') || !e.clipboardData) return;
      const imgs = [...e.clipboardData.files].filter(W.isImageFile)
        .map((f, k) => (f.name && f.name !== 'image.png') ? f : new File([f], 'pasted-' + (k + 1) + '.' + (f.type === 'image/jpeg' ? 'jpg' : 'png'), { type: f.type }));
      if (imgs.length) { e.preventDefault(); openImageFiles(imgs); }
    });
    $('zipInput').addEventListener('change', (e) => openZipFile(e.target.files && e.target.files[0]));
    // drop a ZIP or folder anywhere on the page
    document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); $('drop').classList.add('over'); } });
    document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
    document.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) onDrop(e); });
    $('btnClear').addEventListener('click', () => { setPath('', { noScan: true }); $('srcPath').focus(); });
    $('srcPath').addEventListener('paste', (e) => {
      const text = (e.clipboardData || window.clipboardData).getData('text');
      if (text) { e.preventDefault(); setPath(text); }
    });
    $('srcPath').addEventListener('input', () => { $('btnClear').hidden = !$('srcPath').value; });
    $('srcPath').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); setPath($('srcPath').value); } });
    $('srcPath').addEventListener('change', () => { const before = state.job && state.job.root; const p = setPath($('srcPath').value, { noScan: true }); if (p && p !== before) scan(); });
    $('optRecursive').addEventListener('change', () => { save(); if (state.job) scan(); });
    $('quality').addEventListener('input', () => { syncQuality(); save(); });
    $('optResize').addEventListener('change', () => { syncResize(); save(); });
    ['maxW', 'maxH', 'optLimitH'].forEach((id) => $(id).addEventListener('input', () => { renderFit(); save(); }));
    ['optSmallQ', 'smallKB', 'optAlpha', 'optParallel', 'optBatch'].forEach((id) => $(id).addEventListener('change', save));
    $('fitPreview').addEventListener('click', (e) => { const li = e.target.closest('li[data-k]'); if (li) { fitSel = +li.dataset.k; renderFit(); } });
    document.querySelectorAll('[data-layout]').forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll('[data-layout]').forEach((x) => x.setAttribute('aria-checked', x === b));
      W.FilesJob.setLayout(b.dataset.layout);
      try { localStorage.setItem('webp-layout', b.dataset.layout); } catch (e) { /* ignore */ }
      renderTree(state.job);
    }));
    try {
      const lay = localStorage.getItem('webp-layout');
      if (lay) { W.FilesJob.setLayout(lay); document.querySelectorAll('[data-layout]').forEach((x) => x.setAttribute('aria-checked', x.dataset.layout === lay)); }
    } catch (e) { /* ignore */ }
    document.querySelectorAll('[data-exist]').forEach((b) => b.addEventListener('click', () => { setExisting(b.dataset.exist); save(); }));

    $('btnStart').addEventListener('click', () => start());
    $('btnPause').addEventListener('click', () => state.proc && state.proc.pause());
    $('btnResume').addEventListener('click', () => state.proc && state.proc.resume());
    $('btnCancel').addEventListener('click', () => { if (state.proc) state.proc.cancel(); if (W.converterPool) W.converterPool.stop(); });
    $('btnOpen').addEventListener('click', () => W.openFolder(''));
    $('btnNew').addEventListener('click', () => { showPane('idle'); $('results').hidden = true; scan(); });
    $('btnCheck').addEventListener('click', async () => { toast('Checking…'); await verify(); showDone(null); });
    $('btnSaveReport').addEventListener('click', async () => {
      try { const r = await W.api.saveReport(state.job.jobId, R.csv()); toast('Report saved: ' + r.path); } catch (e) { toast(e.message); }
    });
    window.addEventListener('beforeunload', (e) => { if (state.running) { e.preventDefault(); e.returnValue = ''; } });

    /* PIN form (other devices, network mode) */
    $('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('pinErr').textContent = '';
      try {
        await W.api.login($('pinInput').value);
        $('login').hidden = true;
        boot();
      } catch (err) { $('pinErr').textContent = err.message; $('pinInput').select(); }
    });

    boot();
  });

  W.showLogin = function () {
    $('login').hidden = false;
    setTimeout(() => $('pinInput').focus(), 30);
  };

  async function boot() {
    const env = await W.connect();
    const pill = $('engine');
    const label = pill.querySelector('span');
    if (env.needLogin) { W.showLogin(); return; }
    if (env.web) {
      // web version (e.g. GitHub Pages): everything happens in this browser, on this device
      W.web = true;
      W.serverApi = { local: false, web: true };
      document.body.classList.add('web');
      pill.className = W.browserCanWebp ? 'engine ok' : 'engine bad';
      label.textContent = W.browserCanWebp ? 'Ready' : 'Browser can\'t make WebP';
      pill.title = 'Runs in this browser. Nothing is uploaded.';
      if (!W.browserCanWebp) { $('btnStart').dataset.blocked = '1'; toast('This browser can\'t create WebP files. Open this page in Chrome or Edge.'); }
      $('btnPaste').hidden = true;
      $('srcPath').value = '';
      $('srcPath').readOnly = true;
      $('srcPath').placeholder = 'Choose a folder, ZIP or images on this device';
      $('btnClear').hidden = true;
      if (!W.canUseOwnFolders) {
        const note = $('previewNote');
        note.hidden = false;
        note.textContent = 'This browser can\'t open folders, but images and ZIP files work. For folders, use Chrome or Edge on a computer.';
      }
      return;
    }
    if (W.api.demo) {
      pill.className = 'engine demo'; label.textContent = 'Preview mode';
      $('previewNote').hidden = false;
      if (!$('srcPath').value) $('srcPath').value = 'D:\\Shopify\\products';
      scan();
      return;
    }
    if (!W.browserCanWebp) {
      pill.className = 'engine bad'; label.textContent = 'Browser can\'t make WebP';
      toast('This browser can\'t create WebP files. Open this page in Chrome or Edge.');
      $('btnStart').dataset.blocked = '1';
    } else {
      pill.className = 'engine ok'; label.textContent = env.local ? 'Ready' : 'Connected';
      pill.title = env.engine + ', version ' + env.version;
    }
    if (env.urls && env.urls.length) {
      const chip = $('netChip');
      chip.hidden = false;
      $('netUrl').textContent = env.urls[0].replace(/^http:\/\//, '');
      chip.onclick = async () => {
        try { await navigator.clipboard.writeText(env.urls[0]); toast('Copied ' + env.urls[0] + '. Open it on any device on this network.'); }
        catch (e) { toast('Open ' + env.urls[0] + ' on any device on this network.'); }
      };
    }
    W.serverApi = W.api;
    W.serverApi.local = !!env.local;
    if (!env.local) {
      // another device: it works on its own folders only
      $('btnPaste').hidden = true;
      $('srcPath').value = '';
      $('srcPath').readOnly = true;
      $('srcPath').placeholder = 'Choose a folder on this device';
      $('btnClear').hidden = true;
      if (!W.canUseOwnFolders) {
        const note = $('previewNote');
        note.hidden = false;
        note.textContent = window.isSecureContext
          ? 'This browser can\'t save into folders. Open this page in Chrome or Edge on a computer.'
          : 'To convert folders on this device, open the secure address instead: ' + (env.httpsUrl || 'https://…') + ' (the first time, click Advanced, then Continue).';
        $('btnChoose').disabled = true;
      }
      return;
    }
    if ($('srcPath').value) setPath($('srcPath').value, { quiet: true });
  }
})();
