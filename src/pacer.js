// Feeds the encoder one picture per frame interval: the newest one from the
// browser, or the last one again while the page does not change. Each tick
// acknowledges one picture to the browser, which keeps at most two
// unacknowledged; so it captures no more pictures than the stream shows.

export class Pacer {
  constructor({ fps, write, clock = globalThis }) {
    this.intervalMs = 1000 / fps;
    this.write = write;
    this.clock = clock;
    this.timer = null;
    this.newest = null;
    this.unacked = [];
    this.last = null;
    this.captured = 0;
  }

  get running() {
    return this.timer !== null;
  }

  start() {
    if (this.timer) return;
    this.timer = this.clock.setInterval(() => this.tick(), this.intervalMs);
  }

  stop() {
    if (this.timer) this.clock.clearInterval(this.timer);
    this.timer = null;
    this.release();
    this.last = null;
  }

  // Acknowledges everything; a picture of an earlier page must not be shown
  // after a reload.
  release() {
    const acks = this.unacked;
    this.unacked = [];
    this.newest = null;
    for (const ack of acks) ack();
  }

  frame(buffer, ack) {
    this.captured += 1;
    if (!this.timer) {
      ack();
      return;
    }
    this.unacked.push(ack);
    this.newest = buffer;
    // The first picture starts the encoder; it does not wait for a tick.
    if (this.last === null) this.tick();
  }

  tick() {
    if (this.newest) {
      this.last = this.newest;
      this.newest = null;
    }
    const ack = this.unacked.shift();
    if (ack) ack();
    if (this.last) this.write(this.last);
  }
}
