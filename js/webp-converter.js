/* Pool of Web Workers that do the decoding/resizing/encoding off the main thread. */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};

  W.browserCanWebp = (function () {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 1;
      return c.toDataURL('image/webp').startsWith('data:image/webp');
    } catch (e) { return false; }
  })();

  const pool = { workers: [], queue: [], seq: 0, size: 0 };

  function make() {
    const w = new Worker('js/worker.js');
    w.busy = null;
    w.onmessage = (e) => {
      const job = w.busy; w.busy = null;
      if (job) { if (e.data.error) job.reject(new Error(e.data.error)); else job.resolve(e.data.result); }
      next();
    };
    w.onerror = (e) => {
      const job = w.busy; w.busy = null;
      if (job) job.reject(new Error('The converter stopped unexpectedly' + (e.message ? ': ' + e.message : '.')));
      // replace the broken worker
      pool.workers = pool.workers.filter((x) => x !== w);
      try { w.terminate(); } catch (x) { /* ignore */ }
      pool.workers.push(make());
      next();
    };
    return w;
  }

  function next() {
    while (pool.queue.length) {
      const free = pool.workers.find((w) => !w.busy);
      if (!free) return;
      const job = pool.queue.shift();
      free.busy = job;
      free.postMessage(job.msg);
    }
  }

  W.converterPool = {
    resize(n) {
      n = Math.max(1, Math.min(8, n | 0));
      while (pool.workers.length < n) pool.workers.push(make());
      pool.size = n;
    },
    run(msg) {
      return new Promise((resolve, reject) => {
        msg.id = ++pool.seq;
        pool.queue.push({ msg, resolve, reject });
        next();
      });
    },
    stop() {
      pool.queue.splice(0).forEach((j) => j.reject(new Error('Cancelled')));
    }
  };
})();
