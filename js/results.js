/* Report: totals, per-folder and per-image tables (paginated), CSV export. */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};
  const $ = (s) => document.getElementById(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PAGE = 100;

  const fmtBytes = W.fmtBytes = function (b) {
    if (!b && b !== 0) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; let n = b;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n < 10 ? 2 : 1)) + ' ' + u[i];
  };
  const fmtNum = W.fmtNum = (n) => Number(n || 0).toLocaleString();
  const pct = (a, b) => (b > 0 ? Math.round((1 - a / b) * 1000) / 10 : 0);
  const baseName = (rel) => rel.split(/[\\/]/).pop();

  const R = W.Results = {
    rows: [], view: 'folders', filter: 'all', q: '', page: 0, sort: null, folderCount: 0, root: '',

    reset(items, root, folderCount) {
      this.root = root; this.folderCount = folderCount;
      this.rows = items.map((it) => ({ i: it.i, rel: it.rel, folder: W.folderOf(it.rel), size: it.size, status: 'wait' }));
      this.page = 0;
    },

    set(res) {
      const r = this.rows[res.i];
      if (!r) return;
      Object.assign(r, res);
    },

    stats() {
      const s = { total: this.rows.length, ok: 0, copied: 0, skip: 0, fail: 0, missing: 0, before: 0, after: 0, folders: new Set(), webpFolders: new Set() };
      for (const r of this.rows) {
        s.folders.add(r.folder);
        if (r.status === 'ok') { if (r.copied) s.copied++; else s.ok++; s.before += r.size; s.after += r.outSize || 0; s.webpFolders.add(r.folder); }
        else if (r.status === 'skip') s.skip++;
        else if (r.status === 'fail') s.fail++;
        if (r.verify === 'missing' || r.verify === 'invalid') s.missing++;
      }
      s.saved = s.before - s.after;
      s.savedPct = pct(s.after, s.before);
      return s;
    },

    /** Converted (not copied) image whose WebP is bigger than the original. */
    isBigger(r) { return r.status === 'ok' && !r.copied && r.outSize > r.size; },

    folderRows() {
      const map = new Map();
      for (const r of this.rows) {
        let f = map.get(r.folder);
        if (!f) { f = { folder: r.folder, found: 0, ok: 0, skip: 0, fail: 0, before: 0, after: 0, missing: 0, checked: 0 }; map.set(r.folder, f); }
        f.found++;
        if (r.status === 'ok') { f.ok++; f.before += r.size; f.after += r.outSize || 0; }
        else if (r.status === 'skip') f.skip++;
        else if (r.status === 'fail') f.fail++;
        if (r.verify) f.checked++;
        if (r.verify === 'missing' || r.verify === 'invalid') f.missing++;
      }
      return [...map.values()];
    },

    renderTotals() {
      const s = this.stats();
      const t = [
        ['Folders with images', fmtNum(s.folders.size)],
        ['webp folders', fmtNum(s.webpFolders.size)],
        ['Images found', fmtNum(s.total)],
        ['Converted', fmtNum(s.ok), 'acc'],
        ['WebP copied', fmtNum(s.copied)],
        ['Skipped', fmtNum(s.skip)],
        ['Failed', fmtNum(s.fail), s.fail ? 'bad' : ''],
        ['Before', fmtBytes(s.before)],
        ['After', fmtBytes(s.after)],
        ['Saved', fmtBytes(Math.max(0, s.saved)) + ' (' + s.savedPct + '%)', 'acc']
      ];
      $('totals').innerHTML = t.map(([k, v, c]) => '<div><dt>' + k + '</dt><dd class="' + (c || '') + '">' + v + '</dd></div>').join('');
    },

    render() {
      this.renderTotals();
      document.querySelector('[data-images-only]').hidden = this.view !== 'images';
      if (this.view === 'folders') this.renderFolders(); else this.renderImages();
    },

    renderFolders() {
      const q = this.q.toLowerCase();
      let rows = this.folderRows().filter((f) => !q || (f.folder || 'top folder').toLowerCase().includes(q));
      rows = this.sorted(rows, { folder: (f) => f.folder, found: (f) => f.found, ok: (f) => f.ok, saved: (f) => pct(f.after, f.before) });
      const head = '<thead><tr><th data-k="folder">Folder</th><th class="n" data-k="found">Images</th><th class="n" data-k="ok">In webp folder</th><th class="n">Skipped</th><th class="n">Failed</th><th class="n">Before</th><th class="n">After</th><th class="n" data-k="saved">Saved</th><th>Check</th></tr></thead>';
      const body = rows.slice(this.page * PAGE, (this.page + 1) * PAGE).map((f) => {
        const check = !f.checked ? '<span class="pill skip">Not checked</span>'
          : f.missing ? '<span class="pill miss">' + f.missing + ' missing</span>' : '<span class="pill ok">All there</span>';
        return '<tr><td class="name">' + esc(f.folder || 'Top folder') + '<span class="path">' + esc(f.folder ? f.folder + (f.folder.includes('/') ? '/' : '\\') + 'webp' : 'webp') + '</span></td>'
          + '<td class="n">' + fmtNum(f.found) + '</td><td class="n">' + fmtNum(f.ok) + '</td><td class="n">' + fmtNum(f.skip) + '</td><td class="n">' + fmtNum(f.fail) + '</td>'
          + '<td class="n">' + fmtBytes(f.before) + '</td><td class="n">' + fmtBytes(f.after) + '</td><td class="n">' + (f.before ? pct(f.after, f.before) + '%' : '') + '</td>'
          + '<td>' + check + ' <a href="#" data-open="' + esc(f.folder) + '">Open</a></td></tr>';
      }).join('');
      $('tbl').innerHTML = head + '<tbody>' + (body || '<tr><td colspan="9" class="empty">No folders match.</td></tr>') + '</tbody>';
      this.pager(rows.length);
    },

    renderImages() {
      const q = this.q.toLowerCase();
      const f = this.filter;
      const keep = f === 'bigger' ? (r) => R.isBigger(r) : (r) => f === 'all' || r.status === f;
      let rows = this.rows.filter((r) => keep(r) && (!q || r.rel.toLowerCase().includes(q)));
      rows = this.sorted(rows, { name: (r) => r.rel, size: (r) => r.size, out: (r) => r.outSize || 0, saved: (r) => (r.outSize ? pct(r.outSize, r.size) : -999) });
      const head = '<thead><tr><th data-k="name">Image</th><th class="n" data-k="size">Original</th><th class="n" data-k="out">WebP</th><th class="n">Original size</th><th class="n">Output size</th><th class="n" data-k="saved">Saved</th><th class="n">Quality</th><th>Status</th></tr></thead>';
      const body = rows.slice(this.page * PAGE, (this.page + 1) * PAGE).map((r) => {
        const st = r.status === 'ok' ? (r.copied ? '<span class="pill ok">Copied</span>' : '<span class="pill ok">Converted</span>')
          : r.status === 'skip' ? '<span class="pill skip">Skipped</span>'
          : r.status === 'fail' ? '<span class="pill fail">Failed</span>' : '<span class="pill skip">Waiting</span>';
        const sv = r.outSize ? pct(r.outSize, r.size) : null;
        const note = r.error ? '<span class="err">' + esc(r.error) + '</span>' : r.reason ? '<span class="path">' + esc(r.reason) + '</span>' : '';
        return '<tr><td class="name">' + esc(baseName(r.rel)) + '<span class="path">' + esc(r.folder || 'Top folder') + '</span>' + note + '</td>'
          + '<td class="n">' + fmtBytes(r.size) + '</td><td class="n">' + (r.outSize ? fmtBytes(r.outSize) : '') + '</td>'
          + '<td class="n">' + (r.origW ? r.origW + ' × ' + r.origH : '') + '</td><td class="n">' + (r.outW ? r.outW + ' × ' + r.outH : '') + '</td>'
          + '<td class="n' + (sv !== null && sv < 0 ? ' save-up' : '') + '">' + (sv !== null ? sv + '%' : '') + '</td>'
          + '<td class="n">' + (r.quality ? r.quality + '%' : '') + '</td><td>' + st + '</td></tr>';
      }).join('');
      $('tbl').innerHTML = head + '<tbody>' + (body || '<tr><td colspan="8" class="empty">No images match.</td></tr>') + '</tbody>';
      this.pager(rows.length);
    },

    sorted(rows, keys) {
      if (!this.sort || !keys[this.sort.k]) return rows;
      const get = keys[this.sort.k]; const d = this.sort.dir;
      return rows.slice().sort((a, b) => { const x = get(a), y = get(b); return (typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true }) : x - y) * d; });
    },

    pager(n) {
      const pages = Math.max(1, Math.ceil(n / PAGE));
      if (this.page >= pages) this.page = pages - 1;
      const from = n ? this.page * PAGE + 1 : 0; const to = Math.min(n, (this.page + 1) * PAGE);
      $('pager').innerHTML = '<span>' + fmtNum(from) + '–' + fmtNum(to) + ' of ' + fmtNum(n) + '</span>'
        + (pages > 1 ? '<div><button type="button" class="btn-quiet" data-pg="-1"' + (this.page === 0 ? ' disabled' : '') + '>Previous</button><button type="button" class="btn-quiet" data-pg="1"' + (this.page >= pages - 1 ? ' disabled' : '') + '>Next</button></div>' : '');
    },

    csv() {
      const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const s = this.stats();
      const lines = [];
      lines.push(['Report', 'Bulk Image to WebP Converter'].map(q).join(','));
      lines.push(['Folder', this.root].map(q).join(','));
      lines.push(['Date', new Date().toLocaleString()].map(q).join(','));
      lines.push(['Folders with images', s.folders.size].map(q).join(','));
      lines.push(['Images found', s.total].map(q).join(','));
      lines.push(['Converted', s.ok].map(q).join(','));
      lines.push(['WebP copied as they are', s.copied].map(q).join(','));
      lines.push(['Skipped', s.skip].map(q).join(','));
      lines.push(['Failed', s.fail].map(q).join(','));
      lines.push(['Original size (bytes)', s.before].map(q).join(','));
      lines.push(['WebP size (bytes)', s.after].map(q).join(','));
      lines.push(['Saved %', s.savedPct].map(q).join(','));
      lines.push('');
      lines.push(['Folder', 'Images', 'Converted', 'Skipped', 'Failed', 'Missing after check', 'Original bytes', 'WebP bytes', 'Saved %'].map(q).join(','));
      for (const f of this.folderRows()) lines.push([f.folder || '(top folder)', f.found, f.ok, f.skip, f.fail, f.missing, f.before, f.after, f.before ? pct(f.after, f.before) : ''].map(q).join(','));
      lines.push('');
      lines.push(['Image', 'Status', 'Original bytes', 'WebP bytes', 'Original W', 'Original H', 'Output W', 'Output H', 'Quality', 'Saved to', 'Note'].map(q).join(','));
      for (const r of this.rows) lines.push([r.rel, r.copied ? 'copied' : r.status, r.size, r.outSize || '', r.origW || '', r.origH || '', r.outW || '', r.outH || '', r.quality || '', r.out || '', r.error || r.reason || ''].map(q).join(','));
      return lines.join('\r\n');
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('tbl').addEventListener('click', (e) => {
      const th = e.target.closest('th[data-k]');
      if (th) { const k = th.dataset.k; R.sort = R.sort && R.sort.k === k ? { k, dir: -R.sort.dir } : { k, dir: 1 }; R.render(); return; }
      const a = e.target.closest('a[data-open]');
      if (a) { e.preventDefault(); W.openFolder && W.openFolder(a.dataset.open); }
    });
    $('pager').addEventListener('click', (e) => { const b = e.target.closest('[data-pg]'); if (b) { R.page += +b.dataset.pg; R.render(); } });
    $('q').addEventListener('input', (e) => { R.q = e.target.value; R.page = 0; R.render(); });
    document.querySelector('.res-bar').addEventListener('click', (e) => {
      const v = e.target.closest('[data-view]');
      if (v) { R.view = v.dataset.view; R.page = 0; v.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', b === v)); R.render(); }
      const f = e.target.closest('[data-filter]');
      if (f) { R.filter = f.dataset.filter; R.page = 0; f.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', b === f)); R.render(); }
    });
  });
})();
