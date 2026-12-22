// The connection to the server: reconnects by itself, keeps messages in order,
// and works out the difference between this computer's clock and the server's.

export class Net extends EventTarget {
  constructor() {
    super();
    this.offset = 0;
    this.samples = [];
    this.tries = 0;
    this.stopped = false;
  }

  /** `hello()` returns the first message to send, on every (re)connect. */
  start(hello) {
    this.hello = hello;
    this.#open();
    this.pinger = setInterval(() => this.ping(), 5000);
    this.wake = () => { if (!document.hidden && this.ws?.readyState > 1) this.#retry(0); };
    addEventListener('online', this.wake);
    document.addEventListener('visibilitychange', this.wake);
  }

  #open() {
    clearTimeout(this.timer);
    const ws = (this.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
    ws.onopen = () => ws.send(JSON.stringify(this.hello()));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'pong') return this.#pong(m);
      if (m.t === 'welcome') {
        this.tries = 0;
        this.samples = [];
        this.offset = m.now - Date.now();
        for (let i = 0; i < 4; i++) setTimeout(() => this.ping(), i * 250);
      }
      this.dispatchEvent(new CustomEvent('message', { detail: m }));
    };
    ws.onclose = (e) => {
      if (this.ws !== ws || this.stopped) return;
      if ([4001, 4003, 4004].includes(e.code)) { this.stop(); this.dispatchEvent(new CustomEvent('ended', { detail: e.code })); return; }
      this.dispatchEvent(new Event('down'));
      this.#retry(Math.min(400 * 2 ** this.tries++, 3000) * (0.7 + Math.random() * 0.6));
    };
  }

  #retry(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (!this.stopped) this.#open(); }, ms);
  }

  send(m) {
    if (this.ws?.readyState !== 1) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  ping() { this.send({ t: 'ping', c: performance.now() }); }

  #pong(m) {
    const rtt = performance.now() - m.c;
    if (rtt < 0 || rtt > 10_000) return;
    this.samples.push({ rtt, off: m.now + rtt / 2 - Date.now() });
    if (this.samples.length > 12) this.samples.shift();
    // The fastest round trip gives the most honest reading.
    this.offset = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
  }

  now() { return Date.now() + this.offset; }

  stop() {
    this.stopped = true;
    clearInterval(this.pinger);
    clearTimeout(this.timer);
    removeEventListener('online', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
    this.ws?.close();
  }
}
