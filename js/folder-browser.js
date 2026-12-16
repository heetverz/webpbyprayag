/* Folder picker modal backed by api/browse.php (drives -> folders). */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};
  const $ = (s) => document.getElementById(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4.5l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

  let current = '';
  let resolveFn = null;
  let lastFocus = null;

  function crumbs(path) {
    const box = $('crumbs');
    if (!path) { box.innerHTML = '<span>This computer</span>'; return; }
    const sep = path.includes('/') && !path.includes('\\') ? '/' : '\\';
    const parts = path.split(sep).filter(Boolean);
    let acc = '';
    const html = ['<button type="button" data-p="">This computer</button>'];
    parts.forEach((p, idx) => {
      acc = idx === 0 ? (sep === '\\' ? p + '\\' : '/' + p) : acc.replace(/[\\/]$/, '') + sep + p;
      html.push('<span>›</span><button type="button" data-p="' + esc(acc) + '">' + esc(p) + '</button>');
    });
    box.innerHTML = html.join('');
  }

  async function open(path) {
    const list = $('dirs');
    list.innerHTML = '<li class="empty">Loading…</li>';
    try {
      const r = await W.api.browse(path);
      current = r.path || '';
      crumbs(current);
      $('mPath').textContent = current || 'Pick a drive';
      $('mChoose').disabled = !current;
      list.innerHTML = r.dirs.length
        ? r.dirs.map((d) => '<li><button type="button" data-p="' + esc(d.path) + '">' + icon + '<span>' + esc(d.name) + '</span></button></li>').join('')
        : '<li class="empty">No folders inside. You can choose this one.</li>';
    } catch (e) {
      list.innerHTML = '<li class="empty">' + esc(e.message) + '</li>';
    }
  }

  function close(val) {
    $('modal').hidden = true;
    if (resolveFn) resolveFn(val);
    resolveFn = null;
    if (lastFocus) lastFocus.focus();
  }

  W.pickFolder = function (start) {
    lastFocus = document.activeElement;
    $('modal').hidden = false;
    open(start || '');
    setTimeout(() => $('mChoose').focus(), 50);
    return new Promise((r) => { resolveFn = r; });
  };

  document.addEventListener('DOMContentLoaded', () => {
    $('dirs').addEventListener('click', (e) => { const b = e.target.closest('button[data-p]'); if (b) open(b.dataset.p); });
    $('crumbs').addEventListener('click', (e) => { const b = e.target.closest('button[data-p]'); if (b) open(b.dataset.p); });
    $('mChoose').addEventListener('click', () => close(current));
    $('modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) close(null); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('modal').hidden) close(null); });
  });
})();
