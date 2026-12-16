'use strict';
/*
 * Bulk Image to WebP Converter: local engine (Node.js, no extra packages).
 *
 * The browser (Chrome/Edge) decodes, resizes and encodes WebP with its own
 * image engine; this server only reads originals and writes the .webp files.
 * Originals are opened read-only. Files are only ever written inside a
 * "webp" folder, with a .webp name, through temp-file + rename.
 *
 * Default: only this computer can use it (127.0.0.1).
 * Network mode (config.json "network": true or --network): other devices on
 * the same network can open the page over HTTPS and convert folders on THEIR
 * OWN disk in their browser. Other devices never get access to this
 * computer's files: every file API answers only to 127.0.0.1.
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const APP = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';
const VERSION = '1.0.0';
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const OUT_DIR = 'webp';
const MAX_UPLOAD = 300 * 1024 * 1024;

/* ---------------- config ---------------- */
function loadConfig() {
  let cfg = { port: 8080, httpsPort: 8443, network: false, pin: '', allowedFolders: [] };
  try { cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(path.join(APP, 'config.json'), 'utf8'))); } catch (e) { /* defaults */ }
  for (const a of process.argv.slice(2)) {
    if (a === '--network') cfg.network = true;
    else if (a === '--local') cfg.network = false;
    else if (a.startsWith('--port=')) cfg.port = parseInt(a.slice(7), 10) || cfg.port;
    else if (a.startsWith('--pin=')) cfg.pin = a.slice(6);
    else if (a.startsWith('--allow=')) cfg.allowedFolders = (cfg.allowedFolders || []).concat(a.slice(8));
  }
  cfg.pin = String(cfg.pin || '').trim();
  cfg.allowedFolders = (cfg.allowedFolders || []).map((p) => normalizePath(p)).filter(Boolean).map((p) => path.resolve(p));
  return cfg;
}
const CFG = loadConfig();
// API calls other devices may make. Everything else (folders, files) is this computer only.
const REMOTE_API = new Set(['env', 'login']);

/* ---------------- helpers ---------------- */
function normalizePath(raw) {
  let p = String(raw || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (!p) return '';
  const multi = p.match(/^"([^"]+)"\s+"/);
  if (multi) p = multi[1];
  p = p.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (/^file:\/\//i.test(p)) {
    p = p.replace(/^file:\/\/\/?(localhost\/)?/i, '');
    if (!/^[A-Za-z]:/.test(p) && !p.startsWith('/')) p = '/' + p;
  }
  if (/%[0-9A-Fa-f]{2}/.test(p)) { try { p = decodeURIComponent(p); } catch (e) { /* keep */ } }
  const win = /^\/?[A-Za-z]:[\\/]?/.test(p) || p.startsWith('\\\\');
  if (win) {
    p = p.replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\');
    const unc = p.startsWith('\\\\');
    p = (unc ? '\\\\' : '') + p.slice(unc ? 2 : 0).replace(/\\{2,}/g, '\\');
    p = p.replace(/^([a-z]):/, (m, d) => d.toUpperCase() + ':');
    if (/^[A-Za-z]:$/.test(p)) p += '\\';
    if (p.length > 3) p = p.replace(/\\+$/, '');
  } else {
    p = p.replace(/\\ /g, ' ').replace(/\/{2,}/g, '/');
    if (p.length > 1) p = p.replace(/\/+$/, '');
  }
  if (/\.(jpe?g|png|webp|gif)$/i.test(p)) {
    try { if (!fs.statSync(p).isDirectory()) p = path.dirname(p); } catch (e) { p = path.dirname(p); }
  }
  return p;
}

class UserError extends Error { constructor(msg, status) { super(msg); this.status = status || 400; } }

const key = (p) => (IS_WIN ? p.toLowerCase() : p);
function isInside(child, parent) {
  const rel = path.relative(key(parent), key(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

/** DNS-rebinding protection: the Host header must be this computer, never another site's name. */
function hostOk(req) {
  const h = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if (!CFG.network) return false;
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.address.toLowerCase() === h) return true;
  return false;
}

/** Folder access rule: this computer may use any folder; other devices only the allowed folders. */
function checkAllowed(req, dir) {
  if (isLocal(req) || CFG.allowedFolders.length === 0) return;
  if (!CFG.allowedFolders.some((root) => isInside(dir, root))) {
    throw new UserError('This folder isn\'t shared on the network. Allowed: ' + CFG.allowedFolders.join(', '), 403);
  }
}

async function requireDir(req, raw) {
  const p = normalizePath(raw);
  if (!p) throw new UserError('Enter or choose a folder first.');
  let st;
  try { st = await fsp.stat(p); } catch (e) { throw new UserError('This folder doesn\'t exist: ' + p); }
  if (!st.isDirectory()) throw new UserError('This is a file, not a folder: ' + p);
  const real = await fsp.realpath(p).catch(() => p);
  checkAllowed(req, real);
  return real;
}

/* ---------------- sessions (PIN) ---------------- */
const sessions = new Set();
const failures = new Map(); // ip -> {n, until}

function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : '';
}
function authed(req) {
  if (isLocal(req)) return true;
  if (!CFG.network) return false;
  if (!CFG.pin) return true;
  return sessions.has(cookie(req, 'wpsess'));
}

/* ---------------- jobs ---------------- */
const jobs = new Map();

async function scanFolder(root, recursive) {
  const items = [];
  let ignored = 0, folders = 1, totalSize = 0, subdirs = 0;
  const stack = [''];
  while (stack.length) {
    const relDir = stack.pop();
    const abs = relDir ? path.join(root, relDir) : root;
    let entries;
    try { entries = await fsp.readdir(abs, { withFileTypes: true }); } catch (e) { continue; }
    for (const d of entries) {
      const rel = relDir ? path.join(relDir, d.name) : d.name;
      if (d.isDirectory()) {
        if (d.name.toLowerCase() === OUT_DIR) continue;
        if (!relDir) subdirs++;
        if (recursive) { folders++; stack.push(rel); }
        continue;
      }
      if (!d.isFile()) continue;
      if (!IMAGE_EXT.has(path.extname(d.name).toLowerCase())) { ignored++; continue; }
      let size = 0;
      try { size = (await fsp.stat(path.join(abs, d.name))).size; } catch (e) { /* unreadable */ }
      items.push({ rel, size });
      totalSize += size;
    }
  }
  items.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));
  return { items, ignored, folders, totalSize, subdirs };
}

const isWebp = (rel) => path.extname(rel).toLowerCase() === '.webp';
function target(root, rel) {
  const dir = path.dirname(rel);
  const name = path.basename(rel, path.extname(rel)) + '.webp';
  return path.join(root, dir === '.' ? '' : dir, OUT_DIR, name);
}
const relTarget = (rel) => path.relative('.', path.join(path.dirname(rel), OUT_DIR, path.basename(rel, path.extname(rel)) + '.webp'));

/** Same name twice in one folder: JPG/PNG win over an existing .webp, then first in order. */
function buildPlan(root, items) {
  const order = items.map((_, i) => i).sort((a, b) => (isWebp(items[a].rel) - isWebp(items[b].rel)) || a - b);
  const seen = new Set();
  const dup = new Array(items.length).fill(false);
  let existing = 0;
  const folders = new Set();
  for (const i of order) {
    const t = target(root, items[i].rel);
    const k = key(t);
    if (seen.has(k)) { dup[i] = true; continue; }
    seen.add(k);
    folders.add(key(path.dirname(t)));
    if (fs.existsSync(t)) existing++;
  }
  return { dup, existing, duplicates: dup.filter(Boolean).length, webpFolders: folders.size };
}

function getJob(id) {
  const j = jobs.get(String(id || ''));
  if (!j) throw new UserError('This scan has expired. Scan the folder again.', 404);
  return j;
}
function getItem(job, i) {
  i = parseInt(i, 10);
  if (!(i >= 0 && i < job.items.length)) throw new UserError('Unknown image.');
  return [i, job.items[i]];
}

async function readHead(file, n) {
  const fh = await fsp.open(file, 'r');
  try { const b = Buffer.alloc(n); const { bytesRead } = await fh.read(b, 0, n, 0); return b.subarray(0, bytesRead); } finally { await fh.close(); }
}
const isWebpBuf = (b) => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';

/** WebP width/height from the header (VP8, VP8L, VP8X). */
function webpSize(b) {
  if (!isWebpBuf(b) || b.length < 30) return null;
  const chunk = b.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
  if (chunk === 'VP8X') return { w: (b.readUIntLE(24, 3)) + 1, h: (b.readUIntLE(27, 3)) + 1 };
  return null;
}

async function atomicWrite(dest, data) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = dest + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, dest);
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    if (e.code === 'EBUSY' || e.code === 'EPERM') throw new UserError('Couldn\'t save ' + path.basename(dest) + '. It may be open in another program, or the folder is read-only.');
    if (e.code === 'ENOSPC') throw new UserError('The disk is full.');
    throw new UserError('Couldn\'t save ' + path.basename(dest) + ': ' + e.message);
  }
}

/* ---------------- API ---------------- */
const api = {
  async env(req) {
    const local = isLocal(req);
    return {
      engine: 'Node ' + process.versions.node, version: VERSION, os: process.platform,
      label: 'Node ' + process.versions.node.split('.')[0],
      local, network: CFG.network, needLogin: !authed(req),
      urls: CFG.network ? lanUrls() : [], httpsUrl: CFG.network ? (lanUrls()[0] || '') : '',
      nativePicker: local
    };
  },

  async login(req, body, res) {
    if (isLocal(req) || !CFG.pin) return { ok: true };
    const ip = req.socket.remoteAddress;
    const f = failures.get(ip) || { n: 0, until: 0 };
    if (Date.now() < f.until) throw new UserError('Too many wrong PINs. Try again in a minute.', 429);
    const a = Buffer.from(String(body.pin || '')); const b = Buffer.from(CFG.pin);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; }
      failures.set(ip, f);
      throw new UserError('Wrong PIN.', 401);
    }
    failures.delete(ip);
    const tok = crypto.randomBytes(24).toString('hex');
    sessions.add(tok);
    res.setHeader('Set-Cookie', 'wpsess=' + tok + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200');
    return { ok: true };
  },

  async browse(req, body) {
    const p = normalizePath(body.path);
    if (!p) {
      if (!isLocal(req) && CFG.allowedFolders.length) {
        return { path: '', parent: null, dirs: CFG.allowedFolders.map((d) => ({ name: d, path: d })) };
      }
      const dirs = [];
      if (IS_WIN) {
        for (const l of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { try { if (fs.statSync(l + ':\\').isDirectory()) dirs.push({ name: l + ':\\', path: l + ':\\' }); } catch (e) { /* no drive */ } }
      } else dirs.push({ name: '/', path: '/' });
      for (const n of ['Desktop', 'Pictures', 'Downloads', 'Documents']) {
        const d = path.join(os.homedir(), n);
        if (fs.existsSync(d)) dirs.push({ name: n, path: d });
      }
      return { path: '', parent: null, dirs };
    }
    const dir = await requireDir(req, p);
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => { throw new UserError('This folder can\'t be opened: ' + dir); });
    const dirs = entries.filter((d) => d.isDirectory() && !/^[.$]/.test(d.name))
      .map((d) => ({ name: d.name, path: path.join(dir, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    let parent = path.dirname(dir);
    if (parent === dir) parent = '';
    if (!isLocal(req) && CFG.allowedFolders.length && !CFG.allowedFolders.some((r) => isInside(parent, r))) parent = '';
    return { path: dir, parent, dirs };
  },

  async 'pick-folder'(req, body) {
    if (!isLocal(req)) return { unsupported: true, error: 'The desktop folder window only opens on the computer running the tool.' };
    const start = normalizePath(body.start);
    const startOk = start && fs.existsSync(start) ? start : '';
    let cmd, args;
    if (IS_WIN) {
      cmd = 'powershell.exe';
      args = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(APP, 'tools', 'pick-folder.ps1')];
      if (startOk) args.push('-Start', startOk);
    } else if (process.platform === 'darwin') {
      cmd = 'osascript';
      args = ['-e', 'POSIX path of (choose folder with prompt "Choose a folder to convert to WebP")'];
    } else {
      cmd = 'zenity';
      args = ['--file-selection', '--directory', '--title=Choose a folder to convert to WebP'];
      if (startOk) args.push('--filename=' + startOk.replace(/\/?$/, '/'));
    }
    const result = await new Promise((resolve) => {
      execFile(cmd, args, { windowsHide: false, encoding: 'utf8', maxBuffer: 1 << 20 }, (err, stdout) => {
        if (err && err.code === 'ENOENT') resolve({ unsupported: true, error: 'The desktop folder window isn\'t available here (' + cmd + ' not found).' });
        else if (err && IS_WIN) resolve({ unsupported: true, error: 'The Windows folder window couldn\'t open.' });
        else if (err) resolve({ cancelled: true });
        else resolve({ out: String(stdout).trim() });
      });
    });
    if (!result.out) return result.out === '' ? { cancelled: true } : result;
    const p = normalizePath(result.out);
    return fs.existsSync(p) ? { path: p } : { cancelled: true };
  },

  async scan(req, body) {
    const root = await requireDir(req, body.path);
    const recursive = body.recursive !== false;
    const s = await scanFolder(root, recursive);
    const plan = buildPlan(root, s.items);
    const id = crypto.randomBytes(8).toString('hex');
    jobs.set(id, { id, root, recursive, items: s.items, dup: plan.dup, settings: null, created: Date.now() });
    for (const [jid, j] of jobs) if (Date.now() - j.created > 86400000) jobs.delete(jid);
    return {
      jobId: id, root, total: s.items.length, ignored: s.ignored, folders: s.folders, subdirs: s.subdirs, totalSize: s.totalSize,
      duplicates: plan.duplicates, existing: plan.existing,
      copies: s.items.filter((it, i) => isWebp(it.rel) && !plan.dup[i]).length,
      items: s.items.map((it, i) => ({ i, rel: it.rel, size: it.size }))
    };
  },

  async 'plan-output'(req, body) {
    const job = getJob(body.jobId);
    const s = body.settings || {};
    const settings = {
      resize: s.resize !== false,
      maxW: Math.max(0, Math.min(16383, parseInt(s.maxW, 10) || 0)),
      maxH: Math.max(0, Math.min(16383, parseInt(s.maxH, 10) || 0)),
      noUpscale: true, // never enlarge
      quality: Math.max(1, Math.min(100, parseInt(s.quality, 10) || 90)),
      smallQ: s.smallQ !== false,
      smallKB: Math.max(1, parseInt(s.smallKB, 10) || 300),
      transparency: s.transparency !== false,
      existing: s.existing === 'overwrite' ? 'overwrite' : 'skip'
    };
    if (settings.resize && !settings.maxW && !settings.maxH) throw new UserError('Enter a maximum width or height, or turn resizing off.');
    const plan = buildPlan(job.root, job.items);
    job.dup = plan.dup;
    job.settings = settings;
    return { convert: job.items.length - plan.duplicates, duplicates: plan.duplicates, existing: plan.existing, webpFolders: plan.webpFolders, settings };
  },

  /** Decide what happens to one image. Returns a final result, or {action:'convert'} for the browser to encode. */
  async item(req, body) {
    const job = getJob(body.jobId);
    if (!job.settings) throw new UserError('Settings missing. Press Convert again.');
    const [i, it] = getItem(job, body.i);
    const src = path.join(job.root, it.rel);
    const dest = target(job.root, it.rel);
    const out = relTarget(it.rel);
    if (job.dup[i]) return { i, status: 'skip', out, reason: 'Duplicate name: another image in this folder already makes ' + path.basename(dest) + '.' };
    let st;
    try { st = await fsp.stat(src); } catch (e) { return { i, status: 'fail', error: 'The file was moved or deleted after the scan.' }; }
    if (job.settings.existing === 'skip' && fs.existsSync(dest)) {
      const r = { i, status: 'skip', out, reason: 'A WebP with this name already exists, so it was left as is.' };
      try { r.outSize = (await fsp.stat(dest)).size; const d = webpSize(await readHead(dest, 32)); if (d) { r.outW = d.w; r.outH = d.h; } } catch (e) { /* ignore */ }
      return r;
    }
    if (isWebp(it.rel)) {
      const head = await readHead(src, 32);
      if (!isWebpBuf(head)) return { i, status: 'fail', error: 'This .webp file is damaged or isn\'t a real WebP, so it wasn\'t copied.' };
      await atomicWrite(dest, await fsp.readFile(src));
      const d = webpSize(head) || {};
      return { i, status: 'ok', copied: true, out, origW: d.w, origH: d.h, outW: d.w, outH: d.h, outSize: st.size };
    }
    const q = job.settings.smallQ && st.size < job.settings.smallKB * 1024 ? 100 : job.settings.quality;
    return { i, action: 'convert', size: st.size, quality: q, settings: job.settings };
  },

  async verify(req, body) {
    const job = getJob(body.jobId);
    const offset = Math.max(0, parseInt(body.offset, 10) || 0);
    const limit = Math.max(1, Math.min(2000, parseInt(body.limit, 10) || 500));
    const items = [];
    for (let i = offset; i < Math.min(job.items.length, offset + limit); i++) {
      if (job.dup[i]) { items.push({ i, state: 'dup' }); continue; }
      const t = target(job.root, job.items[i].rel);
      try { items.push({ i, state: isWebpBuf(await readHead(t, 16)) ? 'ok' : 'invalid' }); } catch (e) { items.push({ i, state: 'missing' }); }
    }
    return { items, next: offset + limit < job.items.length ? offset + limit : null };
  },

  async 'open-folder'(req, body) {
    const job = getJob(body.jobId);
    const rel = String(body.rel || '');
    if (rel && !job.items.some((it) => path.dirname(it.rel) === rel)) throw new UserError('That folder isn\'t part of this scan.');
    const base = rel ? path.join(job.root, rel) : job.root;
    const t = fs.existsSync(path.join(base, OUT_DIR)) ? path.join(base, OUT_DIR) : base;
    if (!isLocal(req)) return { ok: true, remote: true, path: t };
    const opener = IS_WIN ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    spawn(opener, [t], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    return { ok: true, path: t };
  },

  async report(req, body) {
    const job = getJob(body.jobId);
    if (!body.csv) throw new UserError('The report is empty.');
    const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
    const file = path.join(job.root, OUT_DIR, 'webp-report-' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.csv');
    await atomicWrite(file, '﻿' + String(body.csv));
    return { ok: true, path: file };
  },

  /** A pasted path to a .zip: the browser reads it in parts (zipdata) and sends back photos-webp.zip (zipsave). */
  async 'zip-info'(req, body) {
    const p = normalizePath(body.path);
    if (!p || !/\.zip$/i.test(p)) throw new UserError('This isn\'t a .zip file: ' + p);
    let st;
    try { st = await fsp.stat(p); } catch (e) { throw new UserError('This ZIP file doesn\'t exist: ' + p); }
    if (!st.isFile()) throw new UserError('This isn\'t a file: ' + p);
    const real = await fsp.realpath(p).catch(() => p);
    checkAllowed(req, path.dirname(real));
    zipPaths.add(key(real));
    return { path: real, name: path.basename(real), size: st.size, out: zipOutPath(real) };
  },

  async reveal(req, body) {
    const p = String(body.path || '');
    if (!savedZips.has(key(p)) || !fs.existsSync(p)) throw new UserError('That file isn\'t there any more.');
    if (IS_WIN) spawn('explorer.exe', ['/select,', p], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [process.platform === 'darwin' ? '-R' : path.dirname(p)].concat(process.platform === 'darwin' ? [p] : []), { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    return { ok: true, path: p };
  }
};

/* ---------------- ZIP files (pasted path on this computer) ---------------- */
const zipPaths = new Set();  // ZIPs opened through zip-info (the only ones zipdata/zipsave accept)
const savedZips = new Set(); // ZIPs written by zipsave (the only ones reveal opens)
const zipOutPath = (src) => path.join(path.dirname(src), path.basename(src, path.extname(src)) + '-webp.zip');

function knownZip(q) {
  const p = String(q.get('path') || '');
  if (!p || !zipPaths.has(key(p))) throw new UserError('Open the ZIP again.', 404);
  return p;
}

async function sendZipRange(req, res, q) {
  const file = knownZip(q);
  const st = await fsp.stat(file).catch(() => { throw new UserError('The ZIP was moved or deleted.', 404); });
  const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''));
  let start = 0, end = st.size - 1;
  if (m) { start = +m[1]; if (m[2]) end = Math.min(+m[2], st.size - 1); }
  if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); return res.end(); }
  res.writeHead(m ? 206 : 200, Object.assign({ 'Content-Type': 'application/zip', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' },
    m ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + st.size } : {}));
  fs.createReadStream(file, { flags: 'r', start, end }).on('error', () => res.destroy()).pipe(res);
}

async function receiveZip(req, res, q) {
  const src = knownZip(q);
  const dest = zipOutPath(src);
  if (key(dest) === key(src)) throw new UserError('Refused to overwrite the original ZIP.', 403);
  const tmp = dest + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  let head = Buffer.alloc(0);
  try {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp, { flags: 'wx' });
      req.on('data', (c) => { if (head.length < 4) head = Buffer.concat([head, c.subarray(0, 4)]); });
      req.on('error', reject); out.on('error', reject); out.on('finish', resolve);
      req.pipe(out);
    });
    const sig = head.toString('binary', 0, 4);
    if (sig !== 'PK\x03\x04' && sig !== 'PK\x05\x06') throw new UserError('The browser didn\'t send a ZIP file.');
    await fsp.rename(tmp, dest);
  } catch (e) {
    await fsp.unlink(tmp).catch(() => {});
    if (e instanceof UserError) throw e;
    if (e.code === 'EBUSY' || e.code === 'EPERM') throw new UserError('Couldn\'t save ' + path.basename(dest) + '. It may be open in another program, or the folder is read-only.');
    if (e.code === 'ENOSPC') throw new UserError('The disk is full.');
    throw new UserError('Couldn\'t save ' + path.basename(dest) + ': ' + e.message);
  }
  savedZips.add(key(dest));
  json(res, 200, { ok: true, path: dest });
}

/* ---------------- binary routes ---------------- */
async function sendSource(req, res, q) {
  const job = getJob(q.get('job'));
  const [, it] = getItem(job, q.get('i'));
  const file = path.join(job.root, it.rel);
  const ext = path.extname(file).toLowerCase();
  const type = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const st = await fsp.stat(file).catch(() => { throw new UserError('The file was moved or deleted after the scan.', 404); });
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-store' });
  fs.createReadStream(file, { flags: 'r' }).on('error', () => res.destroy()).pipe(res);
}

async function receiveWebp(req, res, q) {
  const job = getJob(q.get('job'));
  const [i, it] = getItem(job, q.get('i'));
  if (job.dup[i] || isWebp(it.rel)) throw new UserError('This image isn\'t converted.');
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_UPLOAD) throw new UserError('The WebP file is too large.', 413); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  if (!isWebpBuf(buf)) throw new UserError('The browser didn\'t produce a WebP file. Use Chrome or Edge.');
  const dest = target(job.root, it.rel);
  if (!isInside(dest, job.root) || path.extname(dest) !== '.webp' || path.basename(path.dirname(dest)) !== OUT_DIR) throw new UserError('Refused to write outside the webp folder.', 403);
  if (job.settings && job.settings.existing === 'skip' && fs.existsSync(dest)) {
    return json(res, 200, { i, status: 'skip', out: relTarget(it.rel), reason: 'A WebP with this name already exists, so it was left as is.' });
  }
  await atomicWrite(dest, buf);
  json(res, 200, { i, status: 'ok', out: relTarget(it.rel), outSize: buf.length });
}

/* ---------------- static files ---------------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };
const PUBLIC = ['index.html', 'css', 'js', 'assets'];
async function sendStatic(req, res, pathname) {
  let p = decodeURIComponent(pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(APP, p));
  const top = path.relative(APP, file).split(path.sep)[0];
  if (!PUBLIC.includes(top) || !isInside(file, APP)) return json(res, 404, { error: 'Not found' });
  try {
    const data = await fsp.readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  } catch (e) { json(res, 404, { error: 'Not found' }); }
}

function json(res, status, data) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 50 * 1024 * 1024) throw new UserError('Request too large.', 413); chunks.push(c); }
  if (!n) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { throw new UserError('Bad request.'); }
}

/* ---------------- server ---------------- */
async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const local = isLocal(req);
  try {
    if (!local && !CFG.network) return json(res, 403, { error: 'This tool only accepts requests from this computer.' });
    // other devices need HTTPS, or their browser won't let the page save into their folders
    if (!local && !req.socket.encrypted && httpsServer) {
      const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/[^0-9A-Za-z.\-\[\]:]/g, '');
      const to = 'https://' + host + ':' + httpsServer.address().port + '/';
      if (url.pathname.startsWith('/api/')) return json(res, 403, { error: 'Open ' + to + ' instead.' });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(SECURE_PAGE.replace(/\{\{URL\}\}/g, to));
    }
    if (!url.pathname.startsWith('/api/')) return await sendStatic(req, res, url.pathname);
    if (!hostOk(req)) return json(res, 403, { error: 'Open the converter at http://127.0.0.1 or the address shown in its window.' });

    const name = url.pathname.slice(5).replace(/\.php$/, '');
    // Cross-site protection: API calls must come from this page.
    const origin = req.headers.origin;
    const self = (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host;
    if (origin && origin !== self) return json(res, 403, { error: 'Blocked request from another site.' });
    if (!local && !REMOTE_API.has(name)) return json(res, 403, { error: 'Other devices convert folders on their own disk. Folders on the main computer aren\'t shared.' });
    if (!REMOTE_API.has(name) && !authed(req)) return json(res, 401, { error: 'Enter the PIN first.', needLogin: true });

    if (name === 'source' && req.method === 'GET') return await sendSource(req, res, url.searchParams);
    if (name === 'save' && req.method === 'POST') return await receiveWebp(req, res, url.searchParams);
    if (name === 'zipdata' && req.method === 'GET') return await sendZipRange(req, res, url.searchParams);
    if (name === 'zipsave' && req.method === 'POST') return await receiveZip(req, res, url.searchParams);
    const fn = api[name];
    if (!fn || req.method !== 'POST') return json(res, 404, { error: 'Unknown request.' });
    const body = await readJson(req);
    const out = await fn(req, body, res);
    json(res, 200, out);
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    json(res, e.status || 500, { error: e.message || 'Something went wrong.' });
  }
}

const SECURE_PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Bulk Image to WebP Converter</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f5f7;color:#231f20;font:16px/1.55 "Segoe UI",-apple-system,system-ui,sans-serif;padding:16px;box-sizing:border-box}
.c{background:#fff;border:1px solid rgba(35,31,32,.1);border-radius:20px;max-width:520px;padding:32px}
h1{font-size:26px;line-height:1.15;letter-spacing:-.02em;margin:0 0 10px}p{margin:0 0 14px;color:#5e5859}
ol{margin:0 0 22px;padding-left:20px;color:#5e5859}li{margin:6px 0}b{color:#231f20}
a.btn{display:inline-block;background:#d9571a;color:#fff;text-decoration:none;font-weight:600;padding:13px 26px;border-radius:999px}
code{background:#f0eff1;padding:2px 6px;border-radius:6px;font-size:14px}</style></head><body><div class="c">
<h1>Open the secure address</h1>
<p>To convert folders on this computer, the browser needs the secure (https) address of the converter.</p>
<ol><li>Click the button below.</li>
<li>Chrome says <b>Your connection is not private</b>. That's expected: the converter made its own certificate.</li>
<li>Click <b>Advanced</b>, then <b>Continue to …</b> (Edge: <b>Advanced</b>, then <b>Continue</b>).</li></ol>
<a class="btn" href="{{URL}}">Open converter</a>
<p style="margin-top:18px;font-size:14px">Address: <code>{{URL}}</code>. Use Chrome or Edge on a computer.</p>
</div></body></html>`;

const server = http.createServer(handler);
let httpsServer = null;

function lanUrls() {
  const urls = [];
  if (!httpsServer || !httpsServer.address()) return urls;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254')) urls.push('https://' + a.address + ':' + httpsServer.address().port);
  }
  // usual home/office network addresses first (192.168.x.x, then 10.x.x.x, then 172.16–31.x.x)
  const rank = (u) => (/\/\/192\.168\./.test(u) ? 0 : /\/\/10\./.test(u) ? 1 : /\/\/172\.(1[6-9]|2\d|3[01])\./.test(u) ? 2 : 3);
  return urls.sort((a, b) => rank(a) - rank(b));
}

/** Put the share link on the clipboard so it can be pasted into chat or email. */
function copyToClipboard(text) {
  const cmd = IS_WIN ? 'clip' : process.platform === 'darwin' ? 'pbcopy' : 'xclip';
  const args = cmd === 'xclip' ? ['-selection', 'clipboard'] : [];
  try {
    const p = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('error', () => {});
    p.stdin.on('error', () => {});
    p.stdin.end(text);
    return true;
  } catch (e) { return false; }
}

/* ---------------- HTTPS certificate (network mode) ----------------
   Made on this computer the first time (never shipped with the app), and made
   again when this computer's network address changes. Kept in server/cert. */
const CERT_DIR = path.join(__dirname, 'cert');
const PFX_PASS = 'webp-local';

function ipv4s() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254')) ips.push(a.address);
  return ips;
}

function certCovers(certData, ips) {
  try {
    const san = new crypto.X509Certificate(certData).subjectAltName || '';
    return ips.every((ip) => san.includes('IP Address:' + ip));
  } catch (e) { return false; }
}

const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";

function run(cmd, args) {
  return new Promise((resolve) => execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 20 }, (err) => resolve(!err)));
}

async function loadCert() {
  const ips = ipv4s();
  const f = (n) => path.join(CERT_DIR, n);
  const tryPem = () => {
    if (fs.existsSync(f('key.pem')) && fs.existsSync(f('cert.pem'))) {
      const cert = fs.readFileSync(f('cert.pem'));
      if (certCovers(cert, ips)) return { key: fs.readFileSync(f('key.pem')), cert };
    }
    return null;
  };
  const tryPfx = () => {
    if (fs.existsSync(f('cert.pfx')) && fs.existsSync(f('cert.cer')) && certCovers(fs.readFileSync(f('cert.cer')), ips)) {
      return { pfx: fs.readFileSync(f('cert.pfx')), passphrase: PFX_PASS };
    }
    return null;
  };
  let tls = tryPem() || tryPfx();
  if (tls) return tls;

  console.log('  Making a security certificate for this computer…');
  fs.mkdirSync(CERT_DIR, { recursive: true });
  if (IS_WIN) {
    const san = ['DNS=localhost', 'IPAddress=127.0.0.1'].concat(ips.map((ip) => 'IPAddress=' + ip)).join('&');
    const ps = [
      "$ErrorActionPreference='Stop'",
      "$c = New-SelfSignedCertificate -Subject 'CN=WebP Converter (local)' -TextExtension @('2.5.29.17={text}" + san + "') -KeyAlgorithm RSA -KeyLength 2048 -KeyExportPolicy Exportable -NotAfter (Get-Date).AddYears(10) -CertStoreLocation 'Cert:\\CurrentUser\\My'",
      "try { Export-PfxCertificate -Cert $c -FilePath " + psq(f('cert.pfx')) + " -Password (ConvertTo-SecureString -String '" + PFX_PASS + "' -Force -AsPlainText) | Out-Null; Export-Certificate -Cert $c -FilePath " + psq(f('cert.cer')) + " -Type CERT | Out-Null } finally { Remove-Item $c.PSPath }"
    ].join('; ');
    if (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps])) tls = tryPfx();
  }
  if (!tls) {
    const san = ['DNS:localhost', 'IP:127.0.0.1'].concat(ips.map((ip) => 'IP:' + ip)).join(',');
    if (await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-keyout', f('key.pem'), '-out', f('cert.pem'), '-subj', '/CN=WebP Converter (local)', '-addext', 'subjectAltName=' + san])) tls = tryPem();
  }
  return tls;
}

function listenOn(srv, port, host, tries) {
  return new Promise((resolve, reject) => {
    const tryPort = (p, left) => {
      srv.once('error', (e) => (e.code === 'EADDRINUSE' && left > 0 ? tryPort(p + 1, left - 1) : reject(e)));
      srv.listen(p, host, () => resolve(srv.address().port));
    };
    tryPort(port, tries);
  });
}

(async () => {
  try {
    const p = await listenOn(server, CFG.port, CFG.network ? '0.0.0.0' : '127.0.0.1', 20);
    if (CFG.network) {
      const tls = await loadCert();
      if (tls) {
        httpsServer = https.createServer(tls, handler);
        await listenOn(httpsServer, CFG.httpsPort, '0.0.0.0', 20);
      } else {
        console.log('  Couldn\'t make a certificate, so other computers can only convert ZIP files (not folders).');
      }
    }
    console.log('');
    console.log('  Bulk Image to WebP Converter ' + VERSION);
    console.log('  This computer:  http://127.0.0.1:' + p);
    if (CFG.network) {
      const urls = lanUrls();
      const share = urls[0];
      if (share) {
        const line = '  ' + '='.repeat(share.length + 24);
        console.log('');
        console.log(line);
        console.log('    SHARE THIS LINK:   ' + share);
        console.log(line);
        if (copyToClipboard(share)) console.log('    (Copied. Paste it into chat or email with Ctrl+V.)');
        for (const u of urls.slice(1)) console.log('    Other network:     ' + u);
        console.log('');
        console.log('  On the other computer: open it in Chrome or Edge.');
        console.log('  First time only: click "Advanced", then "Continue to ...".');
        console.log('  Each computer converts folders on its own disk.');
      } else {
        console.log('  No network connection found. Connect to Wi-Fi or a cable, then start again.');
      }
      if (CFG.pin) console.log('  PIN:            ' + CFG.pin);
    } else {
      console.log('  Network sharing is off (only this computer can open it).');
    }
    console.log('  Keep this window open while converting. Close it to stop.');
    console.log('');
    if (process.argv.includes('--open')) {
      const u = 'http://127.0.0.1:' + p;
      if (IS_WIN) spawn('cmd', ['/c', 'start', '', u], { detached: true, stdio: 'ignore' }).unref();
      else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [u], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    }
  } catch (e) {
    console.error('Could not start: ' + e.message);
    process.exit(1);
  }
})();
