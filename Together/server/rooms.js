// Room logic. Knows nothing about HTTP or sockets, which keeps it easy to test.
//
// Privacy by design: names, chat, reactions and video links arrive already
// encrypted (see web/js/crypto.mjs). This file only ever handles opaque strings
// plus the playback clock. Nothing is logged and nothing is written to disk.

import crypto from 'node:crypto';

export const LIMITS = {
  members: 20,
  rooms: 2000,
  history: 100,
  graceMs: 60_000,        // how long a dropped person keeps their seat
  emptyRoomMs: 5 * 60_000, // how long an empty room survives
  maxAgeMs: 24 * 3600_000,
};

const SIZE = { profile: 600, chat: 5000, react: 600, src: 6000, signal: 60_000 };
const B64 = /^[A-Za-z0-9_-]+$/;

const sha = (v) => crypto.createHash('sha256').update(v).digest();
const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
const blob = (v, kind) => typeof v === 'string' && v.length > 0 && v.length <= SIZE[kind] && B64.test(v);
const secret = (v) => typeof v === 'string' && v.length >= 16 && v.length <= 128 && B64.test(v);
const seconds = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e6;

/** Token bucket: `burst` at once, then `perSec` sustained. */
export class Bucket {
  constructor(burst, perSec, now = Date.now()) { Object.assign(this, { burst, perSec, left: burst, at: now }); }
  take(now = Date.now()) {
    this.left = Math.min(this.burst, this.left + ((now - this.at) / 1000) * this.perSec);
    this.at = now;
    if (this.left < 1) return false;
    this.left -= 1;
    return true;
  }
}

const buckets = (now) => ({
  chat: new Bucket(6, 1, now), react: new Bucket(15, 5, now), ctl: new Bucket(12, 3, now), src: new Bucket(5, 0.3, now),
  signal: new Bucket(300, 60, now), other: new Bucket(40, 5, now),
});

export class Rooms {
  constructor({ ice = () => [], now = Date.now, limits = {} } = {}) {
    this.rooms = new Map();
    this.ice = ice;
    this.now = now;
    this.limits = { ...LIMITS, ...limits };
  }

  // ---- getting in ---------------------------------------------------------

  /** Returns { member } or { error }. `conn` needs send(obj) and close(code). */
  create(conn, m) {
    if (!secret(m.room) || !secret(m.auth)) return { error: 'bad_request' };
    if (this.rooms.has(m.room)) return { error: 'taken' };
    if (this.rooms.size >= this.limits.rooms) return { error: 'server_full' };
    const room = {
      id: m.room, auth: sha(m.auth), pw: m.pw === true, born: this.now(), emptyAt: 0,
      members: new Map(), host: null, chat: [], src: null, n: 0,
      play: { paused: true, time: 0, at: this.now(), by: null },
      control: 'all', locked: false,
    };
    this.rooms.set(room.id, room);
    return this.#seat(room, conn);
  }

  join(conn, m) {
    if (!secret(m.room) || !secret(m.auth)) return { error: 'bad_request' };
    const room = this.rooms.get(m.room);
    if (!room) return { error: 'no_room', failed: true };
    if (!crypto.timingSafeEqual(room.auth, sha(m.auth)))
      return { error: room.pw ? 'password' : 'no_room', failed: true };

    // Coming back after a reload or a dropped connection: same seat, same rights.
    if (secret(m.resume)) {
      const h = sha(m.resume);
      for (const old of room.members.values()) {
        if (crypto.timingSafeEqual(old.resume, h)) {
          const prev = old.conn;
          old.conn = conn;
          old.goneAt = 0;
          if (prev && prev !== conn) prev.close(4001);
          this.#welcome(room, old, m.resume);
          this.#cast(room, { t: 'back', id: old.id }, old);
          return { member: old, room };
        }
      }
    }
    if (room.locked) return { error: 'locked' };
    if (room.members.size >= this.limits.members) return { error: 'room_full' };
    return this.#seat(room, conn);
  }

  #seat(room, conn) {
    const resume = token();
    // Lowest free seat number, so two people rarely share a colour.
    const taken = new Set([...room.members.values()].map((x) => x.seat));
    let seat = 0;
    while (taken.has(seat)) seat += 1;
    const member = { id: token(9), seat, conn, resume: sha(resume), d: null, s: 'ok', goneAt: 0, rate: buckets(this.now()) };
    room.members.set(member.id, member);
    room.emptyAt = 0;
    room.host ??= member.id;
    this.#welcome(room, member, resume);
    this.#cast(room, { t: 'joined', id: member.id, seat }, member);
    return { member, room };
  }

  #welcome(room, me, resume) {
    me.conn.send({
      t: 'welcome', id: me.id, resume, host: room.host, now: this.now(),
      members: [...room.members.values()].map((x) => ({ id: x.id, seat: x.seat, d: x.d, s: x.s, away: !!x.goneAt })),
      chat: room.chat, src: room.src, play: room.play,
      control: room.control, locked: room.locked, pw: room.pw,
      max: this.limits.members, ice: this.ice(me.id),
    });
  }

  // ---- leaving ------------------------------------------------------------

  /** Socket closed. Keep the seat for a minute in case it is only a blip. */
  dropped(room, member, conn) {
    if (member.conn !== conn) return; // already replaced by a newer connection
    if (!room.members.has(member.id)) return;
    member.conn = null;
    member.goneAt = this.now();
    this.#cast(room, { t: 'away', id: member.id });
  }

  remove(room, member) {
    if (!room.members.delete(member.id)) return;
    this.#cast(room, { t: 'left', id: member.id });
    if (room.members.size === 0) { room.emptyAt = this.now(); room.host = null; return; }
    if (room.host === member.id) {
      const next = [...room.members.values()].find((x) => x.conn) || room.members.values().next().value;
      room.host = next.id;
      this.#cast(room, { t: 'host', id: room.host });
    }
  }

  sweep() {
    const now = this.now(), L = this.limits;
    for (const room of this.rooms.values()) {
      for (const m of [...room.members.values()]) if (m.goneAt && now - m.goneAt > L.graceMs) this.remove(room, m);
      const old = now - room.born > L.maxAgeMs;
      if (old) for (const m of room.members.values()) m.conn?.close(4004);
      if (old || (room.members.size === 0 && now - room.emptyAt > L.emptyRoomMs)) this.rooms.delete(room.id);
    }
  }

  // ---- everything that happens inside a room ------------------------------

  handle(room, me, m) {
    if (!room.members.has(me.id)) return;
    const kind = Object.hasOwn(me.rate, m.t) ? m.t : 'other';
    if (!me.rate[kind].take(this.now())) {
      if (kind === 'chat' || kind === 'src') me.conn?.send({ t: 'error', code: 'slow' });
      return;
    }
    const isHost = room.host === me.id;
    const canControl = isHost || room.control === 'all';

    switch (m.t) {
      case 'ping':
        me.conn?.send({ t: 'pong', c: typeof m.c === 'number' ? m.c : 0, now: this.now() });
        return;

      case 'profile':
        if (!blob(m.d, 'profile')) return;
        me.d = m.d;
        return this.#cast(room, { t: 'profile', id: me.id, d: m.d }, me);

      case 'status':
        if (!['ok', 'loading'].includes(m.s) || me.s === m.s) return;
        me.s = m.s;
        return this.#cast(room, { t: 'status', id: me.id, s: m.s }, me);

      case 'chat': {
        if (!blob(m.d, 'chat')) return;
        const msg = { from: me.id, d: m.d, ts: this.now() };
        room.chat.push(msg);
        if (room.chat.length > this.limits.history) room.chat.shift();
        return this.#cast(room, { t: 'chat', ...msg });
      }

      case 'react':
        if (blob(m.d, 'react')) this.#cast(room, { t: 'react', from: me.id, d: m.d });
        return;

      case 'src':
        if (!canControl || !blob(m.d, 'src')) return;
        room.src = { d: m.d, by: me.id, n: ++room.n };
        room.play = { paused: true, time: seconds(m.time) ? m.time : 0, at: this.now(), by: me.id };
        for (const x of room.members.values()) x.s = 'ok';
        return this.#cast(room, { t: 'src', src: room.src, play: room.play });

      case 'ctl': {
        // `n` pins the command to one video, so a late click cannot hit the next one.
        if (!canControl || !room.src || m.n !== room.n || !seconds(m.time)) return;
        const delay = m.a === 'play' && Number.isInteger(m.delay) ? Math.min(Math.max(m.delay, 0), 10_000) : 0;
        const paused = m.a === 'pause' ? true : m.a === 'play' ? false : m.a === 'seek' ? room.play.paused : null;
        if (paused === null) return;
        room.play = { paused, time: m.time, at: this.now() + delay, by: me.id };
        return this.#cast(room, { t: 'play', a: m.a, play: room.play, now: this.now() });
      }

      case 'signal': {
        const to = room.members.get(m.to);
        if (to?.conn && to !== me && blob(m.d, 'signal')) to.conn.send({ t: 'signal', from: me.id, d: m.d });
        return;
      }

      case 'set':
        if (!isHost) return;
        if (['all', 'host'].includes(m.control)) room.control = m.control;
        if (typeof m.locked === 'boolean') room.locked = m.locked;
        return this.#cast(room, { t: 'set', control: room.control, locked: room.locked });

      case 'host':
        if (!isHost || !room.members.has(m.id)) return;
        room.host = m.id;
        return this.#cast(room, { t: 'host', id: room.host });

      case 'kick': {
        const who = room.members.get(m.id);
        if (!isHost || !who || who === me) return;
        // They still know the code, so close the door behind them.
        room.locked = true;
        const conn = who.conn;
        this.remove(room, who);
        conn?.send({ t: 'kicked' });
        conn?.close(4003);
        return this.#cast(room, { t: 'set', control: room.control, locked: true });
      }

      case 'leave': {
        const conn = me.conn;
        this.remove(room, me);
        conn?.close(1000);
        return;
      }
    }
  }

  #cast(room, msg, except) {
    for (const m of room.members.values()) if (m !== except) m.conn?.send(msg);
  }
}
