// Keeps one player in step with the room.
//
// The server holds the truth: "playing since 21:04:10, from 12:34". Everyone
// works out where the video should be right now, compares it with their own
// player, and corrects quietly. If you press pause inside the YouTube player
// itself, that is noticed too and passed on to the room.

export class Sync {
  /**
   * net:   clock (now) and send
   * hooks: canControl(), onBlocked(bool), onStatus('ok'|'loading'), onTick(view)
   */
  constructor(net, hooks) {
    Object.assign(this, { net, hooks, player: null, n: 0, play: { paused: true, time: 0, at: 0 }, blocked: false, manual: false });
    this.timer = setInterval(() => this.tick(), 200);
  }

  stop() { clearInterval(this.timer); this.detach(); }

  attach(player, n) {
    this.detach();
    Object.assign(this, { player, n, seen: null, cmdAt: -1e9, seekAt: -1e9, misses: 0, tries: 0, waitSince: 0, doubt: 0, agreed: false, arrived: false, status: 'ok' });
    this.manual = !!player?.manual;
  }

  detach() {
    this.player?.destroy();
    this.player = null;
    this.#block(false);
  }

  /** New truth from the server. */
  set(play) {
    // Undo a play that is still on its way to the player, or it would start late.
    if (play.paused && !this.manual && this.player?.ready && performance.now() - this.cmdAt < 2000) this.player.pause();
    Object.assign(this, { play, tries: 0, misses: 0, seekAt: -1e9, cmdAt: -1e9, seen: null, tidied: false, doubt: 0, agreed: false, arrived: false });
    this.tick();
  }

  /** Where the room is, in seconds. Before a countdown ends this stays at the start point. */
  position() {
    const p = this.play;
    const t = p.paused ? p.time : p.time + Math.max(0, (this.net.now() - p.at) / 1000);
    const d = this.duration();
    return d ? Math.min(t, d) : t;
  }
  countdown() { return this.play.paused ? 0 : Math.max(0, (this.play.at - this.net.now()) / 1000); }
  duration() { return this.manual ? 0 : this.player?.state().duration || 0; }

  // ---- what people press ----
  toggle(delay = 0) { this.command(this.play.paused ? 'play' : 'pause', this.#restart(), delay); }
  #restart() { const d = this.duration(), t = this.position(); return this.play.paused && d && t >= d - 0.5 ? 0 : t; }
  jump(t, delay = 0) {
    t = Math.max(0, t);
    // With a countdown everyone needs a moment to find the spot themselves.
    if (delay && !this.play.paused) this.command('pause', t);
    else this.command('seek', t);
  }
  command(a, time, delay = 0) {
    if (!this.hooks.canControl()) return;
    this.net.send({ t: 'ctl', a, time: Math.max(0, Number(time) || 0), n: this.n, ...(delay && { delay }) });
  }

  /** Called from a click, which is what browsers want before they allow sound. */
  unblock(muted) {
    if (muted) this.hooks.mute();
    this.tries = 0;
    this.#block(false);
    this.player?.play();
    this.cmdAt = performance.now();
  }
  #block(b) { if (this.blocked !== b) { this.blocked = b; this.hooks.onBlocked(b); } }

  tick() {
    const p = this.player, now = performance.now();
    this.hooks.onTick();
    if (!p || this.manual || p.src.live === 'share') return;
    if (!p.ready) { this.#say('loading'); return; }

    const s = p.state();
    const live = p.src.live || p.live;
    const want = this.position();
    const wantPaused = this.play.paused || this.countdown() > 0;

    if (s.buffering && !s.paused) this.waitSince ||= now; else this.waitSince = 0;
    this.#say(this.waitSince && now - this.waitSince > 1200 ? 'loading' : 'ok');

    // --- did someone use the player's own buttons? ---
    // `agreed` turns true once the player has done what the room last asked for.
    // After that, any change of play/pause can only have come from the person
    // watching, however soon it happens. Same idea for `arrived` and position.
    const steady = !s.buffering && !s.ended && !this.countdown();
    if (steady && s.paused === this.play.paused) {
      this.agreed = true;
      this.doubt = 0;
      if (Math.abs(s.time - want) < 1.2) this.arrived = true;
    } else if (steady && this.agreed) {
      if (document.hidden) return;               // phones pause hidden videos; that is not a choice
      this.doubt ||= now;
      if (now - this.doubt < 250) return;        // wait and see, dragging the bar also blips
      this.doubt = 0;
      this.agreed = false;
      if (this.hooks.canControl()) { this.cmdAt = now; this.command(s.paused ? 'pause' : 'play', s.time); return; }
      this.hooks.onDenied();
    }
    if (!live && steady && this.agreed && s.paused === this.play.paused) {
      const last = this.seen;
      this.seen = { time: s.time, now };
      // Falling behind while loading is not a skip: only count jumps back, or
      // jumps further ahead than the time that has passed.
      const gone = last && !s.paused ? (now - last.now) / 1000 : 0;
      const jumped = last && (s.time < last.time - 1.5 || s.time > last.time + gone + 2.5);
      if (this.arrived && jumped && Math.abs(s.time - want) > 1.5) {
        this.arrived = false;
        if (this.hooks.canControl()) { this.cmdAt = now; this.command('seek', s.time); return; }
        this.hooks.onDenied();
      }
    }

    // --- otherwise bring this player to where the room is ---
    if (wantPaused) {
      p.rate?.(1);
      this.#block(false);
      if (!s.paused && now - this.cmdAt > 1500) { this.cmdAt = now; p.pause(); }
      if (!live && Math.abs(s.time - want) > 0.6 && now - this.seekAt > 1200) this.#seek(want, now);
      return;
    }
    const atEnd = s.duration && want >= s.duration - 0.7;
    if (atEnd && (s.ended || s.paused)) return;
    if (s.paused) {
      if (this.blocked || now - this.cmdAt < 1300) return;
      if (++this.tries > 3 && !document.hidden) { this.#block(true); return; }
      this.cmdAt = now;
      if (!live && Math.abs(s.time - want) > 1) this.#seek(want, now);
      p.play();
      return;
    }
    this.tries = 0;
    this.#block(false);
    if (live || s.buffering) return;

    const drift = s.time - want;
    if (p.smooth && Math.abs(drift) < 1.2) {
      // Too small to jump: play a touch faster or slower until it closes.
      p.rate(Math.abs(drift) > 0.12 ? 1 - Math.sign(drift) * Math.min(0.08, Math.abs(drift) * 0.25) : Math.abs(drift) < 0.05 ? 1 : p.el.playbackRate);
      this.misses = 0;
      return;
    }
    p.rate?.(1);
    if (Math.abs(drift) < 1.2) {
      this.misses = 0;
      // One tidy-up jump after each play or skip, then leave small gaps alone.
      if (this.tidied || Math.abs(drift) < 0.6 || now - this.seekAt < 3000) return;
      this.tidied = true;
    }
    // Back off when jumping does not help (slow connection), so it can buffer.
    if (now - this.seekAt > 3000 + Math.min(this.misses, 5) * 3000) {
      this.misses += 1;
      this.#seek(want + (p.smooth ? 0.1 : 0.35), now);
    }
  }

  #seek(t, now) { this.seekAt = now; this.cmdAt = now; this.seen = null; this.arrived = false; this.player.seek(t); }
  #say(s) { if (this.status !== s) { this.status = s; this.hooks.onStatus(s); } }
}
