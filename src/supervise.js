// Keeps one child process running while it is wanted and starts it again
// after an exit, waiting longer after each quick failure.

import { EventEmitter } from "node:events";

export class Supervised extends EventEmitter {
  constructor({ name, spawn, terminate = (child) => child.kill("SIGTERM"), log, minDelay = 1000, maxDelay = 30000, stableMs = 30000, killMs = 3000, clock = globalThis }) {
    super();
    this.name = name;
    this.spawnChild = spawn;
    this.terminate = terminate;
    this.log = log;
    this.minDelay = minDelay;
    this.maxDelay = maxDelay;
    this.stableMs = stableMs;
    this.killMs = killMs;
    this.clock = clock;
    this.wanted = false;
    this.child = null;
    this.delay = minDelay;
    this.timer = null;
    this.restarts = 0;
  }

  get running() {
    return this.child !== null;
  }

  start() {
    if (this.wanted) return;
    this.wanted = true;
    this.delay = this.minDelay;
    if (!this.child) this.launch();
  }

  launch() {
    this.timer = null;
    if (!this.wanted || this.child) return;
    let child;
    try {
      child = this.spawnChild();
    } catch (error) {
      this.failed(`cannot start (${error.message})`);
      return;
    }
    const startedAt = this.clock.Date.now();
    let over = false;
    const ended = (reason) => {
      if (over) return;
      over = true;
      if (this.child === child) this.child = null;
      this.emit("down", child);
      if (!this.wanted) {
        this.emit("stopped");
        return;
      }
      if (this.clock.Date.now() - startedAt >= this.stableMs) this.delay = this.minDelay;
      this.failed(reason);
    };
    child.once("error", (error) => ended(`cannot start (${error.message})`));
    child.once("exit", (code, signal) => ended(signal ? `ended by ${signal}` : `ended with code ${code}`));
    this.child = child;
    this.emit("up", child);
  }

  failed(reason) {
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, this.maxDelay);
    this.restarts += 1;
    this.log.warning("Process", `${this.name} ${reason}; next start in ${wait} ms`);
    this.timer = this.clock.setTimeout(() => this.launch(), wait);
  }

  // Ends the child and resolves once it is gone.
  stop() {
    this.wanted = false;
    if (this.timer) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const force = this.clock.setTimeout(() => child.kill("SIGKILL"), this.killMs);
      this.once("stopped", () => {
        this.clock.clearTimeout(force);
        resolve();
      });
      this.terminate(child);
    });
  }

  // Ends the running child; it starts again like after any other exit.
  restart(reason) {
    if (!this.child) return;
    this.log.warning("Process", `${this.name} is restarted (${reason})`);
    this.delay = this.minDelay;
    this.child.kill("SIGKILL");
  }
}
