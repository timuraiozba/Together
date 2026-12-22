// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Rooms } from '../rooms.js';
import { resolve, parseTime, SITES, FRAME_HOSTS } from '../../web/js/sources.mjs';

const ROOM = 'r'.repeat(32), AUTH = 'a'.repeat(43);

function world(limits) {
  let now = 1_000_000;
  const rooms = new Rooms({ now: () => now, limits });
  const person = () => {
    const c = { got: [], closed: null, send(m) { c.got.push(structuredClone(m)); }, close(code) { c.closed = code; }, last: (t) => c.got.filter((m) => m.t === t).at(-1) };
    return c;
  };
  const seat = (r) => ({ ...r, say: (m) => rooms.handle(r.room, r.member, m) });
  return { rooms, person, seat, skip: (ms) => { now += ms; }, now: () => now };
}
function pair(limits) {
  const w = world(limits);
  const ca = w.person(), cb = w.person();
  const a = w.seat(w.rooms.create(ca, { room: ROOM, auth: AUTH }));
  const b = w.seat(w.rooms.join(cb, { room: ROOM, auth: AUTH }));
  return { ...w, ca, cb, a, b };
}

test('a code can only be used by one room at a time', () => {
  const w = world();
  assert.ok(w.rooms.create(w.person(), { room: ROOM, auth: AUTH }).member);
  assert.equal(w.rooms.create(w.person(), { room: ROOM, auth: AUTH }).error, 'taken');
});

test('joining needs the right code and the right password', () => {
  const w = world();
  assert.equal(w.rooms.join(w.person(), { room: ROOM, auth: AUTH }).error, 'no_room');
  w.rooms.create(w.person(), { room: ROOM, auth: AUTH, pw: true });
  assert.equal(w.rooms.join(w.person(), { room: ROOM, auth: 'b'.repeat(43) }).error, 'password');
  assert.ok(w.rooms.join(w.person(), { room: ROOM, auth: AUTH }).member);
});

test('play, pause and seek reach everyone with one shared clock', () => {
  const { a, b, ca, cb, skip, now } = pair();
  a.say({ t: 'src', d: 'video' });
  b.say({ t: 'ctl', a: 'play', time: 10, n: 1 });
  assert.deepEqual(ca.last('play').play, cb.last('play').play);
  assert.equal(ca.last('play').play.paused, false);
  assert.equal(ca.last('play').play.at, now());
  skip(5000);
  a.say({ t: 'ctl', a: 'seek', time: 60, n: 1 });
  assert.deepEqual([cb.last('play').play.paused, cb.last('play').play.time], [false, 60]);
  a.say({ t: 'ctl', a: 'pause', time: 61, n: 1 });
  assert.equal(cb.last('play').play.paused, true);
});

test('a late click on the previous video is ignored', () => {
  const { a, cb } = pair();
  a.say({ t: 'src', d: 'one' });
  a.say({ t: 'src', d: 'two' });
  a.say({ t: 'ctl', a: 'play', time: 0, n: 1 });
  assert.equal(cb.last('play'), undefined);
});

test('host-only control is enforced by the server, not just the buttons', () => {
  const { a, b, ca } = pair();
  a.say({ t: 'src', d: 'video' });
  b.say({ t: 'set', control: 'host' });
  assert.equal(ca.last('set'), undefined, 'guests cannot change room rules');
  a.say({ t: 'set', control: 'host' });
  b.say({ t: 'ctl', a: 'play', time: 0, n: 1 });
  b.say({ t: 'src', d: 'other' });
  assert.equal(ca.last('play'), undefined);
  assert.equal(ca.last('src').src.d, 'video');
});

test('a removed person cannot come back', () => {
  const { a, b, cb, rooms, person } = pair();
  const resume = cb.last('welcome').resume;
  b.say({ t: 'kick', id: a.member.id });
  assert.ok(a.room.members.has(a.member.id), 'guests cannot remove people');
  a.say({ t: 'kick', id: b.member.id });
  assert.equal(cb.closed, 4003);
  assert.equal(rooms.join(person(), { room: ROOM, auth: AUTH, resume }).error, 'locked');
  b.say({ t: 'chat', d: 'hello' });
  assert.equal(a.room.chat.length, 0, 'their old connection is dead too');
});

test('a reload keeps the same seat and the host role', () => {
  const { a, ca, rooms, person, skip } = pair();
  rooms.dropped(a.room, a.member, ca);
  skip(5000);
  rooms.sweep();
  const again = person();
  const r = rooms.join(again, { room: ROOM, auth: AUTH, resume: ca.last('welcome').resume });
  assert.equal(r.member.id, a.member.id);
  assert.equal(again.last('welcome').host, a.member.id);
});

test('the host role moves on, and empty rooms disappear', () => {
  const { a, b, ca, cb, rooms, skip } = pair();
  rooms.dropped(a.room, a.member, ca);
  skip(61_000);
  rooms.sweep();
  assert.equal(cb.last('host').id, b.member.id);
  b.say({ t: 'leave' });
  skip(5 * 60_000 + 1);
  rooms.sweep();
  assert.equal(rooms.rooms.size, 0);
});

test('junk is dropped', () => {
  const { a, cb } = pair();
  const before = cb.got.length;
  for (const m of [
    { t: 'chat', d: '<b>not encrypted</b>' }, { t: 'chat', d: 'x'.repeat(5001) }, { t: 'chat', d: { a: 1 } }, { t: 'chat' },
    { t: 'ctl', a: 'play', time: Infinity, n: 0 }, { t: 'ctl', a: 'play', time: -5, n: 0 }, { t: '__proto__' }, { t: 'constructor' }, { t: 'signal', to: '__proto__', d: 'x' },
  ]) a.say(m);
  assert.equal(cb.got.length, before);
});

test('chat floods are stopped', () => {
  const { a, ca, cb } = pair();
  for (let i = 0; i < 50; i++) a.say({ t: 'chat', d: 'spam' });
  assert.equal(cb.got.filter((m) => m.t === 'chat').length, 6);
  assert.equal(ca.last('error').code, 'slow');
});

test('private signals go to one person only', () => {
  const { a, b, ca, cb, rooms, person } = pair();
  const cc = person();
  rooms.join(cc, { room: ROOM, auth: AUTH });
  a.say({ t: 'signal', to: b.member.id, d: 'psst' });
  assert.equal(cb.last('signal').d, 'psst');
  assert.equal(cc.last('signal'), undefined);
  assert.equal(ca.last('signal'), undefined);
});

test('rooms have a size limit', () => {
  const { rooms, person } = pair({ members: 2 });
  assert.equal(rooms.join(person(), { room: ROOM, auth: AUTH }).error, 'room_full');
});

test('links turn into the right player', () => {
  const is = (url, site, more = {}) => {
    const r = resolve(url);
    assert.equal(r.site, site, `${url} -> ${JSON.stringify(r)}`);
    for (const k in more) assert.equal(r[k], more[k], `${url} ${k}`);
  };
  is('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=1m5s', 'youtube', { id: 'aqz-KE-bpKQ', start: 65 });
  is('youtu.be/aqz-KE-bpKQ?t=30', 'youtube', { start: 30 });
  is('https://m.youtube.com/shorts/aqz-KE-bpKQ', 'youtube');
  is('<iframe width="560" src="https://www.youtube.com/embed/aqz-KE-bpKQ?rel=0"></iframe>', 'youtube');
  is('https://vimeo.com/76979871', 'vimeo');
  is('https://vimeo.com/76979871/abcdef1234', 'vimeo', { hash: 'abcdef1234' });
  is('https://www.twitch.tv/videos/123456', 'twitch', { video: '123456' });
  is('https://www.twitch.tv/monstercat', 'twitch', { live: true });
  is('https://clips.twitch.tv/SomeClip', 'twitch', { level: 'countdown' });
  is('https://archive.org/details/BigBuckBunny_124', 'archive');
  is('https://vk.com/video-22822305_456241864', 'vk', { oid: '-22822305' });
  is('https://vkvideo.ru/video-22822305_456241864', 'vk');
  is('https://rutube.ru/video/9e4cd81a6b2566e9d949881dbb53905e/', 'rutube');
  is('https://framatube.org/w/kkGMgK9ZtnKfYAgnEtQxbv', 'peertube');
  is('https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_4K.webm', 'commons');
  is('https://streamable.com/moo', 'streamable');
  is('https://www.loom.com/share/e883f70b219a49f6ba7fbeac71a72604', 'loom');
  is('https://home.wistia.com/medias/e4a27b971d', 'wistia');
  is('https://www.nicovideo.jp/watch/sm9', 'niconico');
  is('https://www.tiktok.com/@scout2015/video/6718335390845095173', 'tiktok');
  is('https://soundcloud.com/forss/flickermood', 'soundcloud');
  is('https://drive.google.com/file/d/1a2b3c4d5e6f7g/view?usp=sharing', 'gdrive');
  is('https://ok.ru/video/26870090463', 'ok');
  is('https://www.bilibili.com/video/BV1GJ411x7h7', 'bilibili');
  is('https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity', 'ted');
  is('https://example.org/films/movie.mp4', 'direct', { type: 'file' });
  is('https://example.org/live/index.m3u8?x=1', 'direct', { type: 'hls' });
  is('http://example.org/movie.webm', 'direct', { src: 'https://example.org/movie.webm' });
  is('https://www.netflix.com/watch/80100172', 'netflix', { player: 'tab' });
  is('https://some-other-site.example/film', 'other', { player: 'tab' });
  assert.equal(parseTime('1:02:03'), 3723);
});

test('hostile links are refused or made harmless', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'blob:https://x.y/1', 'https://user:pw@evil.example/', 'https://localhost/x', '', 'hello'])
    assert.ok(resolve(bad).error, bad);
  // Look-alike hosts must never be treated as the real site.
  for (const fake of ['https://youtube.com.evil.example/watch?v=aqz-KE-bpKQ', 'https://evilyoutube.com/watch?v=aqz-KE-bpKQ', 'https://notnetflix.com/x'])
    assert.equal(resolve(fake).site, 'other', fake);
  // Nothing typed into a link may break out of the player address.
  assert.notEqual(resolve('https://www.youtube.com/watch?v=aqz-KE-bpKQ"onload="x').player, 'youtube');
  for (const s of SITES) for (const f of s.frames || []) assert.match(f, /^https:\/\/[a-z0-9.-]+$/);
  assert.ok(FRAME_HOSTS.length > 15);
});

test('over the wire', async (t) => {
  const PORT = 38_000 + Math.floor(Math.random() * 2000);
  const base = `http://127.0.0.1:${PORT}`;
  const srv = spawn(process.execPath, [fileURLToPath(new URL('../index.js', import.meta.url))], { env: { ...process.env, PORT, HOST: '127.0.0.1', TURN_SECRET: 'super-secret-value', TURN_URL: 'turn:t.example:3478' } });
  t.after(() => srv.kill());
  await once(srv.stdout, 'data');

  await t.test('pages carry the protective headers', async () => {
    const r = await fetch(base);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self';/);
    assert.doesNotMatch(csp, /unsafe/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('set-cookie'), null);
  });
  await t.test('server files cannot be fetched', async () => {
    for (const p of ['/server/index.js', '/../server/.env', '/%2e%2e/server/.env', '/.env', '/js/%2e%2e/%2e%2e/server/rooms.js'])
      assert.equal((await fetch(base + p)).status, 404, p);
    assert.equal((await fetch(base, { method: 'POST' })).status, 405);
  });
  const dial = (origin) => new Promise((ok) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { origin });
    ws.on('open', () => ok(ws));
    ws.on('unexpected-response', (_, r) => ok(r.statusCode));
    ws.on('error', () => {});
  });
  await t.test('other websites cannot connect', async () => {
    assert.equal(await dial('https://evil.example'), 403);
    assert.equal(await dial(undefined), 403);
  });
  await t.test('the relay secret never leaves the server', async () => {
    const ws = await dial(base);
    ws.send(JSON.stringify({ t: 'create', room: ROOM, auth: AUTH }));
    const text = String((await once(ws, 'message'))[0]);
    assert.match(text, /"credential"/);
    assert.doesNotMatch(text, /super-secret-value/);
    ws.close();
  });
  await t.test('guessing codes gets slowed to a crawl', async () => {
    const ws = await dial(base);
    const seen = [];
    ws.on('message', (d) => seen.push(JSON.parse(d).code));
    for (let i = 0; i < 30; i++) ws.send(JSON.stringify({ t: 'join', room: `${i}`.padStart(32, 'x'), auth: AUTH }));
    await new Promise((r) => { setTimeout(r, 300); });
    assert.ok(seen.includes('too_many'));
    assert.ok(seen.filter((c) => c === 'no_room').length <= 12);
    ws.close();
  });
  await t.test('malformed and oversized messages close the connection', async () => {
    const a = await dial(base);
    a.send('{nope');
    assert.equal((await once(a, 'close'))[0], 1003);
    const b = await dial(base);
    b.send('x'.repeat(70_000));
    assert.equal((await once(b, 'close'))[0], 1009);
  });
});
