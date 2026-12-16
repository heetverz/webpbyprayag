/* Client-driven queue: keeps N convert requests in flight, one image per request.
   Pause stops sending new work (running ones finish). Cancel stops and keeps finished work.
   One failure never stops the run. */
(function () {
  'use strict';
  const W = window.WebpApp = window.WebpApp || {};

  W.BatchProcessor = class {
    constructor({ indexes, concurrency, worker, onResult, onProgress, onDone, refreshEvery }) {
      this.queue = indexes.slice();
      this.total = indexes.length;
      this.concurrency = Math.max(1, concurrency | 0);
      this.worker = worker;
      this.onResult = onResult;
      this.onProgress = onProgress;
      this.onDone = onDone;
      this.refreshEvery = refreshEvery || 50;
      this.active = 0;
      this.done = 0;
      this.failed = 0;
      this.paused = false;
      this.cancelled = false;
      this.finished = false;
      this.current = '';
      this.startedAt = 0;
      this.pausedMs = 0;
      this.pauseAt = 0;
    }

    start() { this.startedAt = performance.now(); this.pump(); this.emit(); }

    pause() {
      if (this.paused || this.finished) return;
      this.paused = true; this.pauseAt = performance.now(); this.emit();
    }

    resume() {
      if (!this.paused || this.finished) return;
      this.paused = false; this.pausedMs += performance.now() - this.pauseAt; this.pump(); this.emit();
    }

    cancel() {
      if (this.finished) return;
      this.cancelled = true; this.queue.length = 0;
      if (this.active === 0) this.finish();
      else this.emit();
    }

    elapsed() {
      const now = this.paused ? this.pauseAt : performance.now();
      return Math.max(0, now - this.startedAt - this.pausedMs);
    }

    pump() {
      while (!this.paused && !this.cancelled && this.active < this.concurrency && this.queue.length) {
        const idx = this.queue.shift();
        this.active++;
        this.run(idx);
      }
      if (this.active === 0 && (this.queue.length === 0 || this.cancelled)) this.finish();
    }

    async run(idx) {
      let res;
      try {
        this.current = idx;
        res = await this.worker(idx);
      } catch (e) {
        res = { i: idx, status: 'fail', error: e && e.message ? e.message : 'Unknown error' };
      }
      this.active--;
      this.done++;
      if (res.status === 'fail') this.failed++;
      this.onResult(res, this.done % this.refreshEvery === 0);
      this.emit();
      this.pump();
    }

    emit() {
      if (this.onProgress) this.onProgress({
        done: this.done, total: this.total, failed: this.failed, left: this.total - this.done,
        paused: this.paused, cancelled: this.cancelled, current: this.current, elapsed: this.elapsed()
      });
    }

    finish() {
      if (this.finished) return;
      this.finished = true;
      this.emit();
      if (this.onDone) this.onDone({ cancelled: this.cancelled, elapsed: this.elapsed() });
    }
  };
})();
