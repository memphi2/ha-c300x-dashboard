// Chrome DevTools Protocol over the browser's debugging pipe: JSON messages
// ending in a NUL byte, written to the child's fd 3 and read from fd 4.

import { EventEmitter } from "node:events";

export class Cdp extends EventEmitter {
  constructor(toBrowser, fromBrowser, { timeoutMs = 15000 } = {}) {
    super();
    this.toBrowser = toBrowser;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    let rest = Buffer.alloc(0);
    fromBrowser.on("data", (chunk) => {
      rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      let end;
      while ((end = rest.indexOf(0)) !== -1) {
        const text = rest.toString("utf8", 0, end);
        rest = rest.subarray(end + 1);
        this.receive(text);
      }
    });
    const close = () => this.close();
    fromBrowser.on("close", close);
    fromBrowser.on("error", close);
    toBrowser.on("error", close);
  }

  receive(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
      else waiter.resolve(message.result);
      return;
    }
    if (message.method) this.emit(message.method, message.params ?? {}, message.sessionId);
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error(`${method}: browser connection is closed`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: no answer within ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.toBrowser.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`${waiter.method}: browser connection is closed`));
    }
    this.pending.clear();
    this.emit("close");
  }
}
