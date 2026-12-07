import type { Result } from "../shared";

interface Job {
  controller: AbortController;
  start: () => Promise<Result>;
  resolve: (result: Result) => void;
  reject: (error: unknown) => void;
  remove: () => void;
}

// Cancellation removes a waiting job before it can open a tab. An active
// job keeps its slot until replay has detached the debugger and saved its run.
export class RunQueue {
  private waiting: Job[] = [];
  private active?: Job;

  get busy() {
    return !!this.active;
  }
  stop() {
    this.active?.controller.abort();
  }

  add(controller: AbortController, start: Job["start"]): Promise<Result> {
    return new Promise((resolve, reject) => {
      controller.signal.throwIfAborted();
      const job: Job = {
        controller,
        start,
        resolve,
        reject,
        remove: () => {
          this.waiting = this.waiting.filter((other) => other !== job);
          reject(Error("Queued run cancelled."));
        },
      };
      this.waiting.push(job);
      controller.signal.addEventListener("abort", job.remove, { once: true });
      this.advance();
    });
  }

  private advance() {
    if (this.active) return;
    const job = this.waiting.shift();
    if (!job) return;
    this.active = job;
    job.controller.signal.removeEventListener("abort", job.remove);
    void job
      .start()
      .then(job.resolve, job.reject)
      .finally(() => {
        this.active = undefined;
        this.advance();
      });
  }
}
