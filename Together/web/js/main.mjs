import { $, h, icon, setIcon, clock, toast, linkify, dialogs } from './dom.mjs';
import { prefs, setPref, onPrefs, isEmoji } from './settings.mjs';
import { setupSettings, drawSettings } from './panel.mjs';
import { newCode, cleanCode, prettyCode, derive, Box, secure, CODE_LENGTH } from './crypto.mjs';
import { resolve, parseTime } from './sources.mjs';
import { locate, makePlayer } from './players.mjs';
import { Sync } from './sync.mjs';
import { Sharer, Viewer, canShare } from './share.mjs';
import { Net } from './net.mjs';

const store = {
  get: (s, k) => { try { return JSON.parse(s.getItem(k)); } catch { return null; } },
  set: (s, k, v) => { try { if (v == null) s.removeItem(k); else s.setItem(k, JSON.stringify(v)); } catch { /* storage is off */ } },
};
const SESSION = 'together.session';
const cut = (s, n) => [...String(s ?? '').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()].slice(0, n).join('');

/** Everything about the room we are in. Null on the home page. */
let R = null;

// =========================================================================
// Home
// =========================================================================

function setupHome() {
  const saved = store.get(localStorage, 'together.name');
  if (typeof saved === 'string') $('name').value = cut(saved, 24);

  for (let i = 0; i < CODE_LENGTH; i++) $('row-seats').append(h('span', { className: 'chair' }));
  const code = $('code');
  const drawSeats = () => {
    const c = cleanCode(code.value);
    const focus = document.activeElement === code;
    [...$('row-seats').children].forEach((el, i) => {
      el.textContent = c[i] || '';
      el.classList.toggle('taken', !!c[i]);
      el.classList.toggle('next', focus && i === Math.min(c.length, CODE_LENGTH - 1));
    });
    $('join-btn').disabled = c.length !== CODE_LENGTH;
  };
  code.addEventListener('input', () => {
    const link = code.value.match(/#([\w-]{10,12})/); // a whole invite link was pasted
    code.value = cleanCode(link ? link[1] : code.value);
    drawSeats();
  });
  code.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text');
    code.value = cleanCode(text.match(/#([\w-]{10,12})/)?.[1] || text);
    drawSeats();
  });
  code.addEventListener('focus', drawSeats);
  code.addEventListener('blur', drawSeats);

  const fromLink = () => {
    const c = cleanCode(location.hash.slice(1));
    if (c.length !== CODE_LENGTH || R) return;
    code.value = c;
    document.body.classList.add('invited');
    $('h1').textContent = 'Your seat is saved.';
    $('pitch').textContent = 'Tell your friends who you are, then join the room.';
    $('have').textContent = 'Your room';
    drawSeats();
    if ($('name').value) $('join-btn').focus(); else $('name').focus();
  };
  addEventListener('hashchange', fromLink);
  fromLink();
  drawSeats();

  const myName = () => {
    const n = cut($('name').value, 24);
    if (!n) { homeError('Type your name first, so your friends know who is who.'); $('name').focus(); return null; }
    store.set(localStorage, 'together.name', n);
    return n;
  };

  $('start').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = myName();
    if (!name) return;
    // On an invite link, Enter in the name box means "join", not "start another room".
    if (document.body.classList.contains('invited')) enter({ name, code: cleanCode(code.value) });
    else enter({ name, code: newCode(), password: $('pw').value, create: true });
  });
  $('join').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = myName();
    if (name) enter({ name, code: cleanCode(code.value) });
  });
  $('pw-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (R) return;
    $('pw-error').hidden = true;
    enter({ ...pendingPassword, password: $('pw2').value });
  });
}

let pendingPassword = null;
function homeError(text) { $('home-error').textContent = text || ''; $('home-error').hidden = !text; }
function busy(on) { for (const id of ['create', 'join-btn']) $(id).toggleAttribute('data-busy', on); }

const ERRORS = {
  no_room: 'No room has that code. Check it with your friend. Rooms close a few minutes after everyone leaves.',
  locked: 'The host locked this room. Ask them to unlock it, then try again.',
  room_full: 'This room is full.',
  server_full: 'The server is full right now. Try again in a few minutes.',
  too_many: 'Too many attempts. Wait a minute, then try again.',
  bad_request: 'Something went wrong with that code. Try again.',
};

async function enter(opt) {
  if (R || enter.busy) return;
  if (!secure()) { homeError('Open this site through https (or localhost). Browsers only allow encryption there.'); return; }
  enter.busy = true;
  homeError('');
  busy(true);
  try {
    const keys = opt.keys || (await derive(opt.code, opt.password || ''));
    const box = await Box.open(keys.secret);
    connect({ ...opt, keys, box });
  } catch { enter.busy = false; busy(false); homeError('This browser could not set up encryption. Try a newer browser.'); }
}

function connect(opt) {
  const net = new Net();
  let inside = false;
  let mode = opt.create ? 'create' : 'join';
  let resume = opt.resume;
  let queue = Promise.resolve();

  const fail = (code) => {
    net.stop();
    enter.busy = false;
    busy(false);
    if (opt.resume) store.set(sessionStorage, SESSION, null);
    if (code === 'taken') { enter({ ...opt, keys: null, code: newCode() }); return; }
    if (code === 'password') {
      pendingPassword = { name: opt.name, code: opt.code };
      if (opt.password) { $('pw-error').textContent = 'That password is not right.'; $('pw-error').hidden = false; }
      if (!$('d-password').open) { $('pw2').value = ''; $('d-password').showModal(); }
      return;
    }
    $('d-password').close();
    homeError(ERRORS[code] || 'Could not reach the server. Check your connection and try again.');
  };
  const giveUp = setTimeout(() => { if (!inside) fail(); }, 15_000);

  net.addEventListener('message', ({ detail: m }) => {
    queue = queue.then(async () => {
      if (m.t === 'error' && !(R && m.code === 'slow')) {
        if (!inside) { clearTimeout(giveUp); fail(m.code); return; }
        // The server restarted while we were in the room: open it again, same code.
        if (m.code === 'no_room') { mode = 'create'; resume = null; net.send(net.hello()); return; }
        if (m.code === 'taken') { mode = 'join'; net.send(net.hello()); return; } // a friend was quicker
        goHome(ERRORS[m.code]);
        return;
      }
      if (m.t === 'welcome') {
        clearTimeout(giveUp);
        const revived = inside && mode === 'create';
        inside = true;
        mode = 'join';
        resume = m.resume;
        store.set(sessionStorage, SESSION, { code: opt.code, name: opt.name, keys: opt.keys, resume });
        await welcome(m, { net, ...opt }, revived);
        return;
      }
      if (R) await ON[m.t]?.(m);
    }).catch((err) => console.error(err));
  });
  net.addEventListener('down', () => { if (inside) $('offline').hidden = false; });
  net.addEventListener('ended', ({ detail: code }) => {
    if (code === 4001) goHome('This room is now open in another tab.', true);
    else if (code === 4004) goHome('This room was open for a whole day and has closed. Start a new one any time.');
    else goHome('The host removed you from the room.');
  });
  net.start(() => ({ t: mode, room: opt.keys.room, auth: opt.box.auth, ...(mode === 'create' ? { pw: !!opt.password || !!R?.pw } : { resume }) }));
}

function goHome(message, keepSession) {
  if (R) {
    R.sync.stop();
    R.sharer?.stop();
    R.net.stop();
  }
  if (!keepSession) store.set(sessionStorage, SESSION, null);
  R = null;
  history.replaceState(null, '', '/');
  if (message) store.set(sessionStorage, 'together.note', message);
  location.reload(); // the simplest way to be sure nothing of the room is left behind
}

// =========================================================================
// Room
// =========================================================================

async function welcome(m, opt, revived) {
  const first = !R;
  if (first) {
    R = {
      net: opt.net, box: opt.box, code: opt.code, name: opt.name, members: new Map(), n: 0, what: null,
      files: new Map(), seenChat: new Set(), unread: false,
    };
    R.sync = new Sync(R.net, {
      canControl,
      mute: () => { R.muted = true; applyVolume(); },
      onBlocked: (b) => { $('blocked').hidden = !b; },
      onDenied: () => toast('Only the host controls the video in this room.'),
      onStatus: (s) => R.net.send({ t: 'status', s }),
      onTick: drawClock,
    });
    document.body.classList.remove('invited');
    $('home').hidden = true;
    $('room').hidden = false;
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    history.replaceState(null, '', `#${prettyCode(R.code)}`);
    $('room-code').textContent = $('crowd-code').textContent = prettyCode(R.code);
    document.title = `Together: room ${prettyCode(R.code)}`;
  }
  $('offline').hidden = true;
  enter.busy = false;
  busy(false);

  const oldId = R.me;
  Object.assign(R, { me: m.id, host: m.host, control: m.control, locked: m.locked, pw: m.pw, ice: m.ice, max: m.max });
  $('crowd-pw').hidden = !m.pw;
  R.members = new Map();
  for (const x of m.members) R.members.set(x.id, { ...(await readProfile(x.id, x.d)), id: x.id, s: x.s, away: x.away, hue: hueOf(x.seat) });
  Object.assign(R.members.get(R.me), { name: R.name, s: 'ok', away: false });
  R.net.send({ t: 'profile', d: await seal('profile', { name: R.name }) });

  for (const c of m.chat) await showChat(c, true);
  drawCrowd();

  if (revived && R.what && oldId) {
    // Put back what was playing before the server went away.
    R.carryOn = !R.sync.play.paused;
    if (R.what.v !== 'share') send('src', R.what, { time: R.sync.position() });
  } else if (m.src && m.src.n !== R.n) await ON.src({ src: m.src, play: m.play }, true);
  else if (m.src) R.sync.set(m.play);
  if (first && !m.src) $('quick-url').focus({ preventScroll: true });
}

const label = (kind, from, to) => (to ? `${kind}|${from}|${to}` : `${kind}|${from}`);
const seal = (kind, value, to) => R.box.seal(label(kind, R.me, to), value);
async function send(kind, value, extra) { return R.net.send({ t: kind, d: await seal(kind, value), ...extra }); }
const signal = async (to, data) => { if (R) R.net.send({ t: 'signal', to, d: await seal('signal', data, to) }); };

const canControl = () => !!R && (R.control === 'all' || R.host === R.me);
const isSynced = () => !!R?.what && !R.sync.manual;
const nameOf = (id) => R.members.get(id)?.name || 'Someone';
const HUES = [0, 5, 2, 7, 4, 1, 6, 3]; // neighbours look clearly different
const hueOf = (seat) => HUES[(Number.isInteger(seat) && seat >= 0 ? seat : 0) % 8];

async function readProfile(id, d) {
  const p = d && (await R.box.unseal(label('profile', id), d));
  return { name: cut(p?.name, 24) || 'Someone' };
}

/** What to do with each kind of message from the server. */
const ON = {
  async joined(m) { R.members.set(m.id, { id: m.id, s: 'ok', name: '', hue: hueOf(m.seat) }); drawCrowd(); },
  async profile(m) {
    const who = R.members.get(m.id);
    if (!who) return;
    const isNew = !who.name;
    Object.assign(who, await readProfile(m.id, m.d));
    if (isNew && prefs.joinNotes) note(`${who.name} took a seat`);
    drawCrowd();
  },
  async left(m) {
    const who = R.members.get(m.id);
    if (!who) return;
    R.members.delete(m.id);
    if (prefs.joinNotes && who.name) note(`${who.name} left`);
    R.sharer?.remove(m.id);
    if (R.what?.v === 'share' && R.by === m.id) trouble('The share has ended', `${who.name || 'The person sharing'} left the room.`);
    drawCrowd();
  },
  async away(m) { const w = R.members.get(m.id); if (w) w.away = true; drawCrowd(); },
  async back(m) { const w = R.members.get(m.id); if (w) w.away = false; drawCrowd(); },
  async status(m) { const w = R.members.get(m.id); if (w) w.s = m.s; drawCrowd(); },
  async host(m) {
    R.host = m.id;
    note(m.id === R.me ? 'You are the host now' : `${nameOf(m.id)} is the host now`);
    drawCrowd();
  },
  async set(m) {
    if (m.locked !== R.locked) note(m.locked ? 'The room is locked. Nobody new can come in' : 'The room is open again');
    if (m.control !== R.control) note(m.control === 'host' ? 'Only the host controls the video now' : 'Everyone can control the video now');
    Object.assign(R, { control: m.control, locked: m.locked });
    drawCrowd();
  },
  async error(m) { if (m.code === 'slow') toast('That was fast. Wait a few seconds, then try again.'); },
  async chat(m) { await showChat(m); },
  async react(m) {
    const d = await R.box.unseal(label('react', m.from), m.d);
    if (isEmoji(d?.e)) float(d.e, nameOf(m.from));
  },
  async signal(m) {
    const d = await R.box.unseal(label('signal', m.from, R.me), m.d);
    if (!d || typeof d !== 'object') return;
    if (R.sharer) await R.sharer.hear(m.from, d);
    else if (R.viewer && m.from === R.by) await R.viewer.hear(d);
  },
  async play(m) {
    const was = R.sync.play;
    R.sync.set(m.play);
    if (!R.what || R.what.v === 'share') return;
    const who = m.play.by === R.me ? 'You' : nameOf(m.play.by);
    if (m.a === 'seek') strip(`${who} jumped to ${clock(m.play.time)}`);
    else if (m.play.paused !== was.paused) strip(m.play.paused ? `${who} paused${R.sync.manual ? ` at ${clock(m.play.time)}. Press pause too` : ''}` : `${who} pressed play`);
  },
  async src(m, quiet) {
    const d = await R.box.unseal(label('src', m.src.by), m.src.d);
    R.n = m.src.n;
    R.by = m.src.by;
    await openVideo(d, m.play, quiet);
    if (R.carryOn && R.by === R.me) R.sync.command('play', m.play.time);
    R.carryOn = false;
  },
};

// =========================================================================
// The video
// =========================================================================

async function openVideo(d, play, quiet) {
  const mine = R.by === R.me;
  const n = R.n;
  if (R.sharer && !(d?.v === 'share' && mine)) { R.sharer.stop(); R.sharer = null; }
  R.sync.detach();
  R.viewer = null;
  R.item = null;
  $('mount').replaceChildren();
  for (const id of ['empty', 'tab-card', 'trouble', 'blocked', 'count', 'strip']) $(id).hidden = true;
  R.sync.manual = false;
  $('now').textContent = '';
  R.what = d;
  const who = mine ? 'You' : nameOf(R.by);

  if (d?.v === 'url' && typeof d.url === 'string') {
    const item = resolve(d.url, d.mode === 'tab' ? 'tab' : undefined);
    if (item.error) { trouble('That link cannot be opened', item.error); return; }
    R.item = item;
    if (!quiet) note(`${who} put on ${cut(item.name, 80)}`);
    $('now').textContent = cut(item.name, 80);
    if (item.player === 'tab') openTabCard(item, n);
    else await openPlayer(item, n);
  } else if (d?.v === 'file' && typeof d.name === 'string') {
    if (!quiet) note(`${who} chose a file: ${cut(d.name, 80)}`);
    $('now').textContent = cut(d.name, 80);
    const f = R.files.get(`${d.name}|${d.size}`);
    if (f) await openPlayer({ player: 'native', file: f, name: d.name, start: 0 }, n);
    else askForFile(d);
  } else if (d?.v === 'share') {
    if (!quiet) note(`${who} started sharing a tab`);
    $('now').textContent = mine ? 'You are sharing' : `${who} is sharing`;
    openShare(mine, n);
  } else {
    R.what = null;
    $('empty').hidden = false;
  }
  R.sync.set(play);
  drawControls();
  drawWide();
}

async function openPlayer(item, n) {
  let src;
  try { src = await locate(item); } catch {
    if (R?.n === n) trouble('That video could not be found', `${item.name} did not return a playable video. Check that the link is public.`);
    return;
  }
  if (!R || R.n !== n) return; // someone picked something else in the meantime
  if (src.title) $('now').textContent = cut(src.title, 80);
  const player = makePlayer($('mount'), src, {
    ready: () => { applyVolume(); drawWide(); },
    error: (why) => {
      if (R?.sync.player !== player) return;
      const T = {
        blocked: [`${item.name} will not play this one here`, 'Its owner does not allow it on other sites, or it is not available in your country.'],
        format: ['Your browser cannot play this file', 'MP4 (H.264) and WebM work everywhere. MKV and AVI usually need converting first.'],
        missing: ['This video would not load', 'It may be private, deleted, or on a server that blocks other sites.'],
      }[why];
      trouble(T[0], T[1], !!R.what.url);
    },
    silent: () => {
      if (R?.sync.player !== player) return;
      R.sync.manual = true;
      drawControls();
      drawWide();
      strip(`${item.name} is not answering, so press play in the video yourself. The clock below shows where the room is.`, 9000);
    },
  });
  R.sync.attach(player, n);
}

function openTabCard(item, n) {
  $('tab-title').textContent = `Watch on ${item.name}`;
  $('tab-text').textContent = `${item.name} does not let other sites show its videos. Open it in its own tab, with your own account, and find the right moment.`;
  $('tab-link').textContent = `Open ${item.name}`;
  $('tab-link').href = item.url;
  $('tab-link').hidden = false;
  $('tab-card').hidden = false;
  R.sync.attach({ manual: true, src: item, destroy() {}, volume() {}, state: () => ({ duration: 0 }) }, n);
}

function askForFile(d) {
  const mb = Number(d.size) > 0 ? ` (${Math.round(d.size / 1e6)} MB)` : '';
  $('tab-title').textContent = 'Open your copy';
  $('tab-text').textContent = `Everyone plays ${cut(d.name, 80)}${mb} from their own computer. Nothing is uploaded.`;
  $('tab-link').hidden = true;
  $('tab-card').hidden = false;
  $('tab-hint').replaceChildren(h('button', { className: 'btn main', type: 'button', onclick: () => { R.wantFile = d; $('file').click(); } }, 'Open the file'));
  R.sync.n = R.n;
}

function openShare(mine, n) {
  if (mine && !R.sharer) { // we reloaded, and the captured tab went with the old page
    send('src', { v: 'none' });
    return;
  }
  R.viewer = new Viewer($('mount'), {
    from: R.by, ice: R.ice, signal, local: mine ? R.sharer.stream : null,
    on: {
      blocked: () => { $('blocked').hidden = false; },
      trouble: () => trouble('The share could not connect', 'Your networks are blocking a direct connection. Ask them to share again, or paste a link instead.'),
      live: () => { applyVolume(); drawWide(); },
    },
  });
  R.sync.attach(R.viewer, n);
  applyVolume();
}

function trouble(title, text, offerTab) {
  $('trouble-title').textContent = title;
  $('trouble-text').textContent = text;
  $('trouble-tab').hidden = !offerTab || !canControl();
  $('trouble').hidden = false;
  $('blocked').hidden = true;
}

function putOn(raw, hintEl) {
  if (!canControl()) { toast('Only the host can choose the video in this room.'); return false; }
  const item = resolve(raw);
  if (item.error) { hintEl.textContent = item.error; hintEl.hidden = false; return false; }
  hintEl.hidden = true;
  // Send the link as pasted. Each browser checks it again before opening it.
  send('src', { v: 'url', url: item.url }, { time: item.start || 0 });
  return true;
}

function useFile(file) {
  if (!file) return;
  const want = R.wantFile;
  R.wantFile = null;
  if (want) {
    if (want.size && want.size !== file.size) toast('That is not exactly the same file, so it may drift.', 6000);
    R.files.set(`${want.name}|${want.size}`, file);
    if (R.what?.v === 'file') openVideo(R.what, R.sync.play, true);
    return;
  }
  if (!canControl()) return;
  R.files.set(`${file.name}|${file.size}`, file);
  send('src', { v: 'file', name: file.name, size: file.size });
  $('d-chooser').close();
}

async function startShare() {
  if (!canControl()) return;
  let stream;
  try { stream = await Sharer.ask(); } catch { return; } // they closed the picker
  if (!R) { stream.getTracks().forEach((t) => t.stop()); return; }
  R.sharer?.stop();
  R.sharer = new Sharer(stream, R.ice, signal, () => { if (R?.sharer) send('src', { v: 'none' }); });
  $('d-chooser').close();
  if (!stream.getAudioTracks().length) toast('No sound is being shared. Pick a tab and tick "Also share tab audio".', 7000);
  await send('src', { v: 'share' });
}

// ---- controls ------------------------------------------------------------

function drawClock() {
  if (!R) return;
  const s = R.sync, t = s.position(), d = s.duration(), wait = s.countdown();
  if (!seeking) {
    $('seek').max = d || 1;
    $('seek').value = d ? t : 0;
    $('seek').style.setProperty('--at', d ? `${(t / d) * 100}%` : '0%');
    $('time').textContent = d ? `${clock(t)} / ${clock(d)}` : clock(t);
  }
  setIcon($('play'), s.play.paused ? 'play' : 'pause');
  $('play').setAttribute('aria-label', s.play.paused ? 'Play for everyone' : 'Pause for everyone');

  const c = $('count');
  if (wait > 0 && R.what) {
    const num = String(Math.ceil(wait));
    if (c.textContent !== num) c.textContent = num;
    c.hidden = false;
    R.counted = true;
  } else if (R.counted && !s.play.paused) {
    c.textContent = 'Play';
    R.counted = false;
    setTimeout(() => { c.hidden = true; }, 900);
  } else if (s.play.paused) { c.hidden = true; R.counted = false; }

  if (!$('tab-card').hidden && R.what?.v === 'url') {
    $('tab-clock').textContent = clock(t);
    const hint = s.play.paused
      ? `Everyone should be paused at ${clock(t)}. Press play here for a countdown.`
      : 'Your video should be at this time. If not, move it to match.';
    if ($('tab-hint').textContent !== hint) $('tab-hint').textContent = hint;
  } else if ($('tab-clock').textContent) $('tab-clock').textContent = '';
}

function drawControls() {
  const has = !!R.what, live = !!(R.item?.live || R.what?.v === 'share'), ctl = canControl();
  const c = $('controls').classList;
  c.toggle('off', !has);
  c.toggle('live', live);
  c.toggle('manual', R.sync.manual);
  // You press play inside these players, so nothing may float over their buttons.
  $('room').classList.toggle('steady', has && R.sync.manual && R.item?.player !== 'tab');
  c.toggle('locked', !ctl);
  const share = R.what?.v === 'share';
  $('play').disabled = !has || !ctl || share;
  for (const id of ['back', 'fwd', 'time']) $(id).disabled = !has || !ctl || live;
  $('seek').disabled = !has || !ctl || live || R.sync.manual;
  $('pick').disabled = !ctl;
  $('pick').title = ctl ? '' : 'The host chooses the video in this room';
  $('empty-text').textContent = ctl ? 'Paste a link and it opens here for everyone.' : 'The host is choosing what to watch.';
  $('quick').hidden = !ctl;
  document.querySelector('.more').hidden = !ctl;
  $('trouble-tab').hidden ||= !ctl;
}

const delay = () => (R.sync.manual ? prefs.countdown * 1000 : 0);
function togglePlay() {
  if (!R?.what || R.what.v === 'share') return;
  if (!canControl()) { toast('Only the host controls the video in this room.'); return; }
  R.sync.toggle(delay());
}
function hop(by) {
  if (!R?.what || R.item?.live || R.what.v === 'share' || !canControl()) return;
  R.sync.jump(R.sync.position() + by, delay());
}

function applyVolume() {
  const muted = !!R?.muted || prefs.volume === 0;
  setIcon($('mute'), muted ? 'mute' : 'vol');
  $('volume').value = R?.muted ? 0 : prefs.volume;
  $('volume').style.setProperty('--at', `${(R?.muted ? 0 : prefs.volume) * 100}%`);
  const p = R?.sync.player;
  if (p?.ready) p.volume(prefs.volume, muted);
}

let seeking = false;
let stripTimer;
function strip(text, ms = 2600) {
  $('strip').textContent = text;
  $('strip').hidden = false;
  clearTimeout(stripTimer);
  stripTimer = setTimeout(() => { $('strip').hidden = true; }, ms);
}

// A phone held sideways. The shape matters, not just the height: an open keyboard
// also makes the page short, and that must not count.
const sideways = matchMedia('(max-height: 500px) and (min-aspect-ratio: 3/2) and (pointer: coarse)');
let wakeControls = () => {};
// Zooming only suits ordinary wide video. Leave upright clips, sound-only
// players, and players whose own buttons you need, at their real size.
function canFill() {
  const p = R?.sync.player, v = p?.el;
  if (!v || R.sync.manual || p.src.tall || p.src.player === 'soundcloud') return false;
  return v.tagName !== 'VIDEO' || (v.videoWidth > 0 && v.videoWidth > v.videoHeight);
}
function drawWide() {
  const on = sideways.matches && !!R?.what, can = on && canFill();
  $('room').classList.toggle('wide', on);
  $('room').classList.toggle('fill', can && prefs.fill);
  $('fit').hidden = !can;
  setIcon($('fit'), prefs.fill ? 'fit' : 'fill');
  $('fit').setAttribute('aria-label', prefs.fill ? 'Show the whole picture' : 'Fill the screen');
  if (!on) $('room').classList.remove('peek');
  $('full').hidden = on && !$('room').requestFullscreen; // iPhones have no real full screen for pages
  wakeControls();
}

function fullscreen() {
  const el = $('room');
  if (document.fullscreenElement) document.exitFullscreen();
  else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  else { el.classList.toggle('filled'); drawFull(); } // iPhone: fill the page instead
}
function drawFull() {
  const on = !!document.fullscreenElement || $('room').classList.contains('filled');
  // Only what is inside the full screen element can be seen, so bring these along.
  (document.fullscreenElement || document.body).append($('toasts'), $('offline'));
  setIcon($('full'), on ? 'small' : 'full');
  $('full').setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
}

// =========================================================================
// Reactions, chat, people
// =========================================================================

function float(e, name) {
  if (!prefs.reactions) return;
  const box = $('floaters');
  if (box.childElementCount > 40) box.firstChild.remove();
  const el = h('span', { className: 'floater' }, h('i', {}, e), prefs.reactNames && h('small', {}, name));
  el.style.setProperty('--x', `${Math.random() * 100}%`);
  el.style.setProperty('--sway', `${(Math.random() * 2 - 1) * 22}px`);
  el.style.setProperty('--t', `${3.4 + Math.random() * 1.4}s`);
  el.addEventListener('animationend', (ev) => { if (ev.target === el) el.remove(); });
  box.append(el);
}
const react = (e) => { if (R) send('react', { e }); };
let emojiKey = '';
function drawReactions() {
  if (emojiKey === prefs.emojis.join()) return;
  emojiKey = prefs.emojis.join();
  $('reactions').replaceChildren(...prefs.emojis.map((e) => h('button', { type: 'button', 'aria-label': `React with ${e}`, onclick: () => react(e) }, e)));
}

const unread = (on) => { for (const id of ['chat-toggle', 'chat2']) $(id).querySelector('.dot').hidden = !on; };
const atBottom = () => { const l = $('log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 60; };
function addLine(el, mine) {
  const stick = mine || atBottom();
  $('log').append(el);
  while ($('log').childElementCount > 400) $('log').firstChild.remove();
  if (stick) $('log').scrollTop = $('log').scrollHeight;
  else $('newer').hidden = false;
}
function note(text) { addLine(h('li', { className: 'note' }, text)); }

async function showChat(m, old) {
  const key = `${m.from}|${m.ts}|${m.d.slice(0, 16)}`;
  if (R.seenChat.has(key)) return; // already shown before a reconnect
  R.seenChat.add(key);
  const d = await R.box.unseal(label('chat', m.from), m.d);
  const text = cut(d?.text, 1000);
  if (!text) return;
  const name = cut(d.name, 24) || 'Someone';
  const mine = m.from === R.me;
  const prev = $('log').lastElementChild;
  const same = prev?.dataset.from === m.from && m.ts - Number(prev.dataset.ts) < 120_000;
  const li = h('li', { className: `msg h${Number.isInteger(d.hue) && d.hue >= 0 && d.hue < 8 ? d.hue : 0}${same ? ' same' : ''}${mine ? ' mine' : ''}` },
    !same && h('b', {}, name),
    h('time', {}, new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
    h('p', {}, linkify(text)));
  li.dataset.from = m.from;
  li.dataset.ts = m.ts;
  addLine(li, mine);
  if (!old && !mine) {
    const seen = getComputedStyle($('chat')).display !== 'none';
    if (!seen) unread(true);
    if (!seen) strip(`${name}: ${cut(text, 90)}`, 4000);
    if (prefs.chatSound) blip();
  }
}

let audio;
function blip() {
  try {
    audio ||= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
    o.frequency.setValueAtTime(660, t);
    o.frequency.exponentialRampToValueAtTime(880, t + 0.08);
    g.gain.setValueAtTime(0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g).connect(audio.destination);
    o.start(t);
    o.stop(t + 0.2);
  } catch { /* no sound allowed yet */ }
}

const initial = (n) => [...(n || '?')][0].toUpperCase();
const chair = (m) => h('span', { className: `chair taken h${m.hue}${m.away ? ' away' : ''}${m.s === 'loading' ? ' loading' : ''}`, title: m.name }, initial(m.name));

function drawCrowd() {
  const all = [...R.members.values()];
  $('people').replaceChildren(...all.slice(0, 6).map(chair), ...(all.length > 6 ? [h('span', { className: 'extra' }, `+${all.length - 6}`)] : []));
  $('people').setAttribute('aria-label', `People in this room: ${all.length}`);
  const boss = R.host === R.me;
  $('crowd').replaceChildren(...all.map((m) => {
    const tags = [m.id === R.me && 'you', m.id === R.host && 'host', m.away ? 'reconnecting' : m.s === 'loading' && 'loading'].filter(Boolean).join(', ');
    return h('li', {}, chair(m), h('span', { className: 'who' }, m.name || '…', tags && h('small', {}, ` ${tags}`)),
      boss && m.id !== R.me && h('span', { className: 'acts' },
        h('button', { className: 'linky', type: 'button', onclick: () => R.net.send({ t: 'host', id: m.id }) }, 'Make host'),
        h('button', { className: 'linky', type: 'button', onclick: () => { if (confirm(`Remove ${m.name} and lock the room?`)) R.net.send({ t: 'kick', id: m.id }); } }, 'Remove')));
  }));
  $('host-tools').hidden = !boss;
  $('host-only').checked = R.control === 'host';
  $('lock').checked = R.locked;
  drawControls();
}

async function copyInvite() {
  const link = `${location.origin}/#${prettyCode(R.code)}`;
  try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { prompt('Copy this link:', link); }
}

function setupRoom() {
  const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
  on('copy', 'click', copyInvite);
  on('copy2', 'click', copyInvite);
  const leave = (e) => {
    e.preventDefault();
    if (R?.members.size > 1 && !confirm('Leave the room?')) return;
    R?.net.send({ t: 'leave' });
    goHome();
  };
  on('leave', 'click', leave);
  on('leave2', 'click', leave);

  on('quick', 'submit', (e) => { e.preventDefault(); if (putOn($('quick-url').value, $('quick-error'))) $('quick-url').value = ''; });
  on('link-form', 'submit', (e) => { e.preventDefault(); if (putOn($('url').value, $('url-hint'))) { $('url').value = ''; $('url-hint').textContent = ''; $('d-chooser').close(); } });
  on('url', 'input', () => {
    const v = $('url').value.trim(), it = v && resolve(v), hint = $('url-hint');
    hint.hidden = false;
    hint.textContent = !v || it.error || !/\../.test(v) ? '' : {
      synced: `${it.name}: play, pause and skipping stay in sync.`,
      countdown: `${it.name}: plays in the room. A countdown tells everyone when to press play.`,
      'own-tab': `${it.name}: opens in everyone's own tab, with a shared countdown and clock.`,
    }[it.level];
  });
  on('file-btn', 'click', () => { R.wantFile = null; $('file').click(); });
  on('file', 'change', (e) => { useFile(e.target.files[0]); e.target.value = ''; });
  on('share-btn', 'click', startShare);
  $('share-way').hidden = !canShare();
  on('trouble-tab', 'click', () => send('src', { v: 'url', url: R.what.url, mode: 'tab' }, { time: R.sync.position() }));

  on('unblock', 'click', () => { if (R.viewer) { $('blocked').hidden = true; R.viewer.play(); } else R.sync.unblock(false); });
  on('unblock-muted', 'click', () => {
    if (R.viewer) { $('blocked').hidden = true; R.muted = true; applyVolume(); R.viewer.play(); } else R.sync.unblock(true);
  });

  on('play', 'click', togglePlay);
  on('back', 'click', () => hop(-10));
  on('fwd', 'click', () => hop(10));
  on('seek', 'input', () => {
    seeking = true;
    const v = Number($('seek').value), d = R.sync.duration();
    $('seek').style.setProperty('--at', `${(v / d) * 100}%`);
    $('time').textContent = `${clock(v)} / ${clock(d)}`;
  });
  on('seek', 'change', () => { seeking = false; R.sync.jump(Number($('seek').value)); });
  on('time', 'click', () => { $('jump').value = clock(R.sync.position()); $('d-jump').showModal(); $('jump').select(); });
  on('jump-form', 'submit', (e) => {
    e.preventDefault();
    const v = $('jump').value.trim();
    if (!/^[\d:hms.]+$/.test(v)) return;
    R.sync.jump(parseTime(v), delay());
    $('d-jump').close();
  });
  on('volume', 'input', () => { R.muted = false; setPref('volume', Number($('volume').value)); applyVolume(); });
  on('mute', 'click', () => {
    if (R.muted || prefs.volume === 0) { R.muted = false; if (prefs.volume === 0) setPref('volume', 0.5); } else R.muted = true;
    applyVolume();
  });
  on('full', 'click', fullscreen);

  // Sideways on a phone, or full screen on a small one, chat slides over the
  // video for a moment. Everywhere else the button changes the setting.
  const toggleChat = () => {
    if (!$('room').classList.contains('wide')) { setPref('chat', !prefs.chat); drawSettings(); return; }
    if ($('room').classList.toggle('peek')) { unread(false); $('log').scrollTop = $('log').scrollHeight; }
  };
  on('chat-toggle', 'click', toggleChat);
  on('chat2', 'click', toggleChat);
  on('fit', 'click', () => { setPref('fill', !prefs.fill); drawSettings(); strip(prefs.fill ? 'Filling the screen' : 'Showing the whole picture'); });
  const text = $('text');
  const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 120)}px`; };
  text.addEventListener('input', grow);
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('say').requestSubmit(); } });
  on('say', 'submit', async (e) => {
    e.preventDefault();
    const v = cut(text.value, 1000);
    if (!v) return;
    if (await send('chat', { text: v, name: R.name, hue: R.members.get(R.me).hue })) { text.value = ''; grow(); } else toast('Not sent: you are offline. It is still in the box.');
  });
  on('newer', 'click', () => { $('log').scrollTop = $('log').scrollHeight; });
  on('log', 'scroll', () => { if (atBottom()) $('newer').hidden = true; });

  on('host-only', 'change', (e) => R.net.send({ t: 'set', control: e.target.checked ? 'host' : 'all' }));
  on('lock', 'change', (e) => R.net.send({ t: 'set', locked: e.target.checked }));

  document.addEventListener('keydown', (e) => {
    if (!R || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (e.target.closest('input:not([type=range]), textarea, select')) return;
    const onButton = e.target.closest('button, a, input');
    const k = e.key.toLowerCase();
    if (k === ' ' && !onButton) togglePlay();
    else if (k === 'k') togglePlay();
    else if (k === 'arrowleft' && !onButton) hop(-10);
    else if (k === 'arrowright' && !onButton) hop(10);
    else if (k === 'f') fullscreen();
    else if (k === 'm') $('mute').click();
    else if (k === 'c') toggleChat();
    else if (/^[1-9]$/.test(k) && prefs.emojis[k - 1]) react(prefs.emojis[k - 1]);
    else return;
    e.preventDefault();
  });

  // Clicking our own player works like clicking YouTube's.
  on('mount', 'click', (e) => { if (e.target.tagName === 'VIDEO') togglePlay(); });

  // In full screen the controls step aside until you move. A page cannot see the
  // mouse while it is over an embedded player, so once things are quiet a clear
  // sheet goes on top. It notices the next move, then gets out of the way. It also
  // tells the player the mouse has left, which makes it hide its own buttons.
  const room = $('room');
  const isFull = () => !!document.fullscreenElement || room.classList.contains('filled') || room.classList.contains('wide');
  let idle, at = '';
  const hide = () => {
    if (R?.sync.play.paused) idle = setTimeout(hide, 800); // stay put while paused
    else room.classList.add('idle');
  };
  const rest = () => {
    if (!isFull() || room.classList.contains('steady')) return;
    $('shield').hidden = false;
    if (document.activeElement?.tagName === 'IFRAME') { document.activeElement.blur(); window.focus(); } // shortcuts work again
    idle = setTimeout(hide, 700);
  };
  const wake = (e) => {
    if (e?.type === 'pointermove') {
      const spot = `${e.screenX},${e.screenY}`;
      if (spot === at) return; // the page moved, not the mouse
      at = spot;
    }
    room.classList.remove('idle');
    // A finger tap that wakes the controls should do only that, so the sheet
    // stays until the tap is over. Otherwise it would also pause the video.
    if (e?.type === 'pointerdown' && e.pointerType !== 'mouse' && !$('shield').hidden) setTimeout(() => { $('shield').hidden = true; }, 400);
    else if (!(e?.type === 'pointermove' && e.pointerType !== 'mouse')) $('shield').hidden = true;
    clearTimeout(idle);
    idle = setTimeout(rest, 2300);
  };
  for (const ev of ['pointermove', 'pointerdown', 'keydown']) room.addEventListener(ev, wake);
  document.addEventListener('fullscreenchange', () => { drawFull(); wake(); });
  sideways.addEventListener('change', drawWide);
  wakeControls = wake;

  onPrefs(() => {
    drawReactions();
    drawWide();
    if (prefs.chat) { unread(false); if (R) $('log').scrollTop = $('log').scrollHeight; }
    if (!prefs.reactions) $('floaters').replaceChildren();
  });
  drawReactions();
}

// =========================================================================

dialogs();
setupSettings();
setupRoom();
setupHome();
applyVolume();

const parting = store.get(sessionStorage, 'together.note');
if (parting) { store.set(sessionStorage, 'together.note', null); homeError(cut(parting, 200)); }

// Reloaded the page? Go straight back to the same seat.
const last = store.get(sessionStorage, SESSION);
if (last?.code && last.keys && cleanCode(location.hash.slice(1)) === last.code) enter({ name: last.name, code: last.code, keys: last.keys, resume: last.resume });
