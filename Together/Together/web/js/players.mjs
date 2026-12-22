// One small driver per kind of player, all with the same shape:
//   play() pause() seek(s) volume(0..1, muted) state() destroy()
// Embedded players are driven with the messages they accept from the page that
// frames them. No third-party script ever runs inside this site.

const SANDBOX = 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox allow-forms';
const clamp = (n, a, b) => Math.min(Math.max(n, a), b);
const json = (v) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };

class Player {
  constructor(mount, src, on) {
    Object.assign(this, { mount, src, on, ready: false, paused: true, time: src.start || 0, stamp: performance.now(), duration: 0, buffering: false, ended: false });
  }
  /** Players report their position a few times a second; fill in the gaps. */
  at() { return this.time + (this.paused || this.buffering || this.ended ? 0 : (performance.now() - this.stamp) / 1000); }
  state() { return { paused: this.paused, time: this.at(), duration: this.duration, buffering: this.buffering, ended: this.ended }; }
  mark(time) { if (Number.isFinite(time)) { this.time = time; this.stamp = performance.now(); } }
  setPaused(p) { if (p !== this.paused) { this.mark(this.at()); this.paused = p; } if (!p) this.ended = false; }
  setReady() { if (!this.ready) { this.ready = true; clearTimeout(this.quiet); this.on.ready?.(); } }
  fail(why) { if (!this.dead) this.on.error?.(why); }
  destroy() { this.dead = true; clearTimeout(this.quiet); this.el?.remove(); }
}

class Frame extends Player {
  constructor(mount, src, on, url, { origins, patience = 14_000 } = {}) {
    super(mount, src, on);
    const f = (this.el = document.createElement('iframe'));
    f.setAttribute('sandbox', SANDBOX);
    // No fullscreen here: a player that fills the screen alone would hide chat,
    // emoji and countdowns. The room has its own full screen button.
    f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen 'none'";
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.title = `${src.name || 'Video'} player`;
    f.src = url;
    this.origins = origins || [new URL(url).origin];
    this.hear = (e) => {
      if (e.source !== f.contentWindow || !this.origins.includes(e.origin)) return;
      this.heard(json(e.data), e.origin);
    };
    addEventListener('message', this.hear);
    f.addEventListener('load', () => this.loaded?.());
    mount.append(f);
    if (patience) this.quiet = setTimeout(() => this.on.silent?.(), patience);
  }
  post(m) { this.el.contentWindow?.postMessage(m, this.origins[0]); }
  heard() {}
  destroy() { removeEventListener('message', this.hear); clearInterval(this.poll); super.destroy(); }
}

class YouTube extends Frame {
  constructor(mount, src, on) {
    const q = new URLSearchParams({ enablejsapi: 1, origin: location.origin, playsinline: 1, rel: 0, fs: 0, start: Math.floor(src.start || 0) });
    super(mount, src, on, `https://www.youtube-nocookie.com/embed/${src.id}?${q}`);
    this.fresh = true;
  }
  loaded() {
    clearInterval(this.poll);
    const hi = () => this.post(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }));
    hi();
    this.poll = setInterval(() => (this.ready ? clearInterval(this.poll) : hi()), 300);
  }
  cmd(func, ...args) { this.post(JSON.stringify({ event: 'command', func, args, id: 1, channel: 'widget' })); }
  heard(d) {
    if (!d) return;
    if (d.event === 'onError' || (d.event === 'infoDelivery' && d.info?.videoData?.errorCode)) {
      const n = Number(d.info?.videoData?.errorCode || d.info);
      this.fail([101, 150, 153].includes(n) ? 'blocked' : 'missing');
      return;
    }
    if (d.event === 'onReady') this.setReady();
    const i = d.info;
    if (!i || typeof i !== 'object') return;
    if (i.duration) this.duration = i.duration;
    if (i.videoData?.isLive) this.live = true;
    if (typeof i.currentTime === 'number' && !(this.fresh && i.currentTime === 0)) this.mark(i.currentTime);
    if (typeof i.playerState === 'number') {
      const s = i.playerState;
      if (s === 1 || s === 3 || s === 2) this.fresh = false;
      const between = s === 3 || (s === -1 && !this.fresh); // loading, or an advert is starting
      this.buffering = between;
      this.ended = s === 0;
      if (!between) this.setPaused(s !== 1);
    }
  }
  play() { if (this.fresh && this.time > 1) this.cmd('seekTo', this.time, true); this.cmd('playVideo'); }
  pause() { this.cmd('pauseVideo'); }
  // Seeking a video that has not started would start it, so just remember the spot.
  seek(t) { this.mark(t); this.ended = false; if (!this.fresh) this.cmd('seekTo', t, true); }
  volume(v, muted) { this.cmd(muted ? 'mute' : 'unMute'); this.cmd('setVolume', Math.round(v * 100)); }
}

class Vimeo extends Frame {
  constructor(mount, src, on) {
    const q = new URLSearchParams({ dnt: 1, playsinline: 1, ...(src.hash && { h: src.hash }) });
    super(mount, src, on, `https://player.vimeo.com/video/${src.id}?${q}`);
  }
  cmd(method, value) { this.post(JSON.stringify(value === undefined ? { method } : { method, value })); }
  heard(d) {
    if (!d) return;
    const v = d.data || {};
    if (v.duration) this.duration = v.duration;
    switch (d.event) {
      case 'ready':
        for (const e of ['play', 'pause', 'ended', 'finish', 'timeupdate', 'playProgress', 'seek', 'seeked', 'bufferstart', 'bufferend']) this.cmd('addEventListener', e);
        this.cmd('getDuration');
        return this.setReady();
      case 'play': this.setPaused(false); return this.mark(v.seconds);
      case 'pause': this.mark(v.seconds); return this.setPaused(true);
      case 'ended': case 'finish': this.ended = true; return this.setPaused(true);
      case 'timeupdate': case 'playProgress': case 'seek': case 'seeked': this.buffering = false; return this.mark(v.seconds);
      case 'bufferstart': this.buffering = true; return undefined;
      case 'bufferend': this.buffering = false; return undefined;
      case 'error': if (/privacy|password|notfound|playback/i.test(v.name || '')) this.fail('blocked'); return undefined;
    }
    if (d.method === 'getDuration' && d.value) this.duration = d.value;
  }
  play() { this.cmd('play'); }
  pause() { this.cmd('pause'); }
  seek(t) { this.mark(t); this.ended = false; this.cmd('setCurrentTime', t); }
  volume(v, muted) { this.cmd('setVolume', muted ? 0 : v); }
}

class VK extends Frame {
  constructor(mount, src, on) {
    const q = new URLSearchParams({ oid: src.oid, id: src.id, hd: 2, js_api: 1, ...(src.hash && { hash: src.hash }) });
    super(mount, src, on, `https://vk.com/video_ext.php?${q}`, { origins: ['https://vk.com', 'https://vkvideo.ru'] });
  }
  heard(d, origin) {
    if (!d?.event) return;
    if (d.event === 'inited') { this.origins = [origin, ...this.origins]; this.setReady(); }
    if (d.event === 'error') this.fail('blocked');
    if (d.duration) this.duration = d.duration;
    if (typeof d.time === 'number' && d.state !== 'unstarted') this.mark(d.time);
    if (d.state) { this.ended = d.state === 'ended'; this.setPaused(d.state !== 'playing'); }
  }
  play() { this.post({ method: 'play' }); if (this.paused && this.time > 1) this.post({ method: 'seek', time: this.time }); }
  pause() { this.post({ method: 'pause' }); }
  seek(t) { this.mark(t); this.ended = false; this.post({ method: 'seek', time: t }); }
  // VK only lets a page mute it; the level is set inside the player itself.
  volume(v, muted) { this.post({ method: muted || v === 0 ? 'mute' : 'unmute' }); }
}

class Twitch extends Frame {
  constructor(mount, src, on) {
    const q = new URLSearchParams({ parent: location.hostname, autoplay: false, ...(src.video ? { video: `v${src.video}`, time: `${Math.floor(src.start || 0)}s` } : { channel: src.channel }) });
    super(mount, src, on, `https://player.twitch.tv/?${q}`);
  }
  cmd(eventName, params = null) { this.post({ eventName, params, namespace: 'twitch-embed-player-proxy' }); }
  heard(d) {
    if (d?.namespace !== 'twitch-embed-player-proxy' || d.eventName !== 'UPDATE_STATE') return;
    const s = d.params || {};
    if (Number.isFinite(s.duration)) this.duration = s.duration;
    if (typeof s.currentTime === 'number' && s.currentTime > 0) this.mark(s.currentTime);
    if (s.playback) {
      this.buffering = s.playback === 'Buffering';
      this.ended = s.playback === 'Ended';
      if (!this.buffering) this.setPaused(s.playback !== 'Playing');
    }
    this.setReady();
  }
  play() { this.cmd(3); }
  pause() { this.cmd(2); }
  seek(t) { this.mark(t); if (!this.src.live) this.cmd(4, t); }
  volume(v, muted) { this.cmd(10, muted); this.cmd(11, v); }
}

/** Streamable and Loom both speak the open "player.js" protocol. */
class PlayerJS extends Frame {
  constructor(mount, src, on) { super(mount, src, on, src.src); }
  cmd(method, value) { this.post(JSON.stringify({ context: 'player.js', version: '0.0.11', method, value, listener: `t-${method}-${value}` })); }
  loaded() { this.cmd('addEventListener', 'ready'); }
  heard(d) {
    if (d?.context !== 'player.js') return;
    const v = d.value || {};
    if (d.event === 'ready' && !this.ready) {
      for (const e of ['play', 'pause', 'ended', 'timeupdate']) this.cmd('addEventListener', e);
      this.cmd('getDuration');
      this.setReady();
    } else if (d.event === 'getDuration' && typeof d.value === 'number') this.duration = d.value;
    else if (d.event === 'timeupdate') {
      if (v.duration) this.duration = v.duration;
      this.mark(v.seconds);
    } else if (d.event === 'play') this.setPaused(false);
    else if (d.event === 'pause') this.setPaused(true);
    else if (d.event === 'ended') { this.ended = true; this.setPaused(true); }
  }
  play() { this.cmd('play'); }
  pause() { this.cmd('pause'); }
  seek(t) { this.mark(t); this.ended = false; this.cmd('setCurrentTime', t); }
  volume(v, muted) { this.cmd('setVolume', Math.round(v * 100)); this.cmd(muted ? 'mute' : 'unmute'); }
}

class SoundCloud extends Frame {
  constructor(mount, src, on) {
    super(mount, src, on, `https://w.soundcloud.com/player/?${new URLSearchParams({ url: src.track, visual: true, show_teaser: false })}`);
  }
  cmd(method, value = null) { this.post(JSON.stringify({ method, value })); }
  heard(d) {
    if (!d?.method) return;
    const pos = d.value?.currentPosition / 1000;
    switch (d.method) {
      case 'ready':
        for (const e of ['play', 'pause', 'finish', 'seek', 'playProgress']) this.cmd('addEventListener', e);
        this.cmd('getDuration');
        return this.setReady();
      case 'play': this.mark(pos); return this.setPaused(false);
      case 'pause': this.mark(pos); return this.setPaused(true);
      case 'seek': case 'playProgress': return this.mark(pos);
      case 'finish': this.ended = true; return this.setPaused(true);
      case 'getDuration': if (d.value) this.duration = d.value / 1000;
    }
  }
  play() { this.cmd('play'); }
  pause() { this.cmd('pause'); }
  seek(t) { this.mark(t); this.ended = false; this.cmd('seekTo', t * 1000); }
  volume(v, muted) { this.cmd('setVolume', muted ? 0 : Math.round(v * 100)); }
}

class Nico extends Frame {
  constructor(mount, src, on) { super(mount, src, on, `https://embed.nicovideo.jp/watch/${src.id}?jsapi=1&playerId=1`); }
  cmd(eventName, data) { this.post({ eventName, data, sourceConnectorType: 1, playerId: '1' }); }
  heard(d) {
    const v = d?.data || {};
    if (d?.eventName === 'loadComplete') { this.duration = v.videoInfo?.lengthInSeconds || this.duration; this.setReady(); }
    if (d?.eventName === 'playerMetadataChange') {
      if (v.duration) this.duration = v.duration / 1000;
      if (v.currentTime) this.mark(v.currentTime / 1000);
    }
    if (d?.eventName === 'playerStatusChange') { this.ended = v.playerStatus === 4; this.setPaused(v.playerStatus !== 2); }
    if (d?.eventName === 'error') this.fail('blocked');
  }
  play() { this.cmd('play'); }
  pause() { this.cmd('pause'); }
  seek(t) { this.mark(t); this.ended = false; this.cmd('seek', { time: t * 1000 }); }
  volume(v, muted) { this.cmd('volumeChange', { volume: v }); this.cmd('mute', { mute: muted }); }
}

class Rutube extends Frame {
  constructor(mount, src, on) { super(mount, src, on, `https://rutube.ru/play/embed/${src.id}/${src.key ? `?p=${src.key}` : ''}`); }
  cmd(type, data = {}) { this.post(JSON.stringify({ type, data })); }
  heard(d) {
    const v = d?.data || {};
    switch (d?.type) {
      case 'player:ready': return this.setReady();
      case 'player:durationChange': this.duration = v.duration || this.duration; return undefined;
      case 'player:currentTime': return this.mark(v.time);
      case 'player:playComplete': this.ended = true; return this.setPaused(true);
      case 'player:error': return this.fail('blocked');
      case 'player:changeState':
        this.buffering = ['buffering', 'seeking'].includes(v.state);
        if (v.state === 'playing') this.setPaused(false);
        if (['pause', 'paused', 'completed', 'stopped'].includes(v.state)) this.setPaused(true);
    }
  }
  play() { this.cmd('player:play'); }
  pause() { this.cmd('player:pause'); }
  seek(t) { this.mark(t); this.ended = false; this.cmd('player:setCurrentTime', { time: t }); }
  volume(v, muted) { this.cmd('player:setVolume', { volume: v }); this.cmd(muted ? 'player:mute' : 'player:unMute'); }
}

class TikTok extends Frame {
  constructor(mount, src, on) { super(mount, src, on, `https://www.tiktok.com/player/v1/${src.id}?rel=0`, { patience: 7000 }); }
  cmd(type, value) { this.post({ type, value, 'x-tiktok-player': true }); }
  heard(d) {
    if (!d?.['x-tiktok-player']) return;
    if (d.type === 'onPlayerReady') this.setReady();
    if (d.type === 'onPlayerError' || d.type === 'onError') this.fail('blocked');
    if (d.type === 'onCurrentTime') { const v = d.value || d; this.duration = v.duration || this.duration; this.mark(v.currentTime); }
    if (d.type === 'onStateChange') { this.buffering = d.value === 3; this.ended = d.value === 0; if (d.value !== 3) this.setPaused(d.value !== 1); }
  }
  play() { this.cmd('play'); }
  pause() { this.cmd('pause'); }
  seek(t) { this.mark(t); this.ended = false; this.cmd('seekTo', t); }
  volume(v, muted) { this.cmd(muted ? 'mute' : 'unMute'); }
}

/** Shown in the room, but the site gives no way to control it from outside. */
class PlainFrame extends Frame {
  constructor(mount, src, on) {
    const url = src.clip ? `https://clips.twitch.tv/embed?clip=${src.clip}&parent=${location.hostname}&autoplay=false` : src.src;
    super(mount, src, on, url, { patience: 0 });
    this.manual = true;
    this.setReady();
  }
  play() {} pause() {} seek() {} volume() {}
}

const loadScript = (url) => new Promise((ok, no) => {
  const s = document.createElement('script');
  Object.assign(s, { src: url, onload: ok, onerror: no });
  document.head.append(s);
});

/** The built-in player: direct links, HLS, DASH, and files from this computer. */
class Native extends Player {
  constructor(mount, src, on) {
    super(mount, src, on);
    const v = (this.el = document.createElement('video'));
    v.playsInline = true;
    v.preload = 'auto';
    v.disableRemotePlayback = true;
    this.smooth = true; // can catch up by playing slightly faster
    v.addEventListener('loadedmetadata', () => { if (this.time > 0.5) v.currentTime = this.time; this.setReady(); });
    v.addEventListener('error', () => { if (v.error && !this.dead) this.fail(v.error.code === 4 ? 'format' : 'missing'); });
    mount.append(v);
    this.#load(v, src).catch(() => this.fail('missing'));
  }
  async #load(v, src) {
    if (src.file) { this.blob = URL.createObjectURL(src.file); v.src = this.blob; return; }
    if (src.type === 'hls' && !(v.canPlayType('application/vnd.apple.mpegurl') && !window.MediaSource)) {
      if (!window.Hls) await loadScript('/vendor/hls.min.js');
      if (this.dead) return;
      if (window.Hls.isSupported()) {
        this.hls = new window.Hls({ enableWorker: false });
        this.hls.on(window.Hls.Events.ERROR, (_, e) => { if (e.fatal) this.fail('missing'); });
        this.hls.loadSource(src.src);
        this.hls.attachMedia(v);
        return;
      }
    }
    if (src.type === 'dash') {
      if (!window.dashjs) await loadScript('/vendor/dash.min.js');
      if (this.dead) return;
      this.dash = window.dashjs.MediaPlayer().create();
      this.dash.updateSettings({ debug: { logLevel: 0 } });
      this.dash.on('error', () => this.fail('missing'));
      this.dash.initialize(v, src.src, false);
      return;
    }
    v.src = src.src;
  }
  state() {
    const v = this.el;
    return {
      paused: v.paused, time: this.ready ? v.currentTime : this.time, ended: v.ended,
      duration: Number.isFinite(v.duration) ? v.duration : 0,
      buffering: v.seeking || (!v.paused && v.readyState < 3),
    };
  }
  play() { return this.el.play().catch(() => {}); }
  pause() { this.el.pause(); }
  seek(t) { this.time = t; if (this.ready) this.el.currentTime = clamp(t, 0, this.el.duration || t); }
  rate(r) { if (this.el.playbackRate !== r) this.el.playbackRate = r; }
  volume(v, muted) { this.el.volume = v; this.el.muted = muted; }
  destroy() {
    super.destroy();
    this.hls?.destroy();
    this.dash?.destroy();
    this.el.removeAttribute('src');
    this.el.load();
    if (this.blob) URL.revokeObjectURL(this.blob);
  }
}

// ---- open libraries: ask their public API for the actual video file ----------

const get = async (url) => {
  const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
};
const https = (u) => { const x = new URL(u); if (x.protocol !== 'https:') throw new Error('not https'); return x.href; };

const LOOKUP = {
  async archive({ id, file }) {
    const d = await get(`https://archive.org/metadata/${id}`);
    const list = (d.files || []).filter((f) => /\.(mp4|m4v|webm|ogv)$/i.test(f.name));
    const pick = list.find((f) => f.name === file)
      || list.filter((f) => /\.mp4$/i.test(f.name)).sort((a, b) => b.size - a.size)[0] || list[0];
    if (!pick) throw new Error('no video');
    return { src: `https://archive.org/download/${id}/${pick.name.split('/').map(encodeURIComponent).join('/')}`, type: 'file', title: d.metadata?.title };
  },
  async peertube({ origin, id }) {
    const d = await get(`${origin}/api/v1/videos/${id}`);
    const hls = d.streamingPlaylists?.[0]?.playlistUrl;
    const file = d.files?.sort((a, b) => b.resolution?.id - a.resolution?.id)[0]?.fileUrl;
    if (!hls && !file) throw new Error('no video');
    return { src: https(hls || file), type: hls ? 'hls' : 'file', title: d.name };
  },
  async commons({ id }) {
    const d = await get(`https://commons.wikimedia.org/w/api.php?${new URLSearchParams({ action: 'query', titles: id, prop: 'videoinfo', viprop: 'url|derivatives', format: 'json', origin: '*' })}`);
    const info = Object.values(d.query.pages)[0].videoinfo[0];
    const webm = (info.derivatives || []).filter((x) => /webm/.test(x.type) && x.width <= 1920).sort((a, b) => b.width - a.width)[0];
    return { src: https(webm?.src || info.url), type: 'file', title: id.replace(/^File:|\.\w+$/g, '').replace(/_/g, ' ') };
  },
  async wistia({ id }) {
    const m = (await get(`https://fast.wistia.com/embed/medias/${id}.json`)).media;
    const pick = m.assets.filter((a) => /mp4_video|iphone_video/.test(a.type)).sort((a, b) => b.width - a.width)[0];
    return { src: https(pick.url), type: 'file', title: m.name };
  },
};

const KINDS = { youtube: YouTube, vimeo: Vimeo, vk: VK, twitch: Twitch, playerjs: PlayerJS, soundcloud: SoundCloud, nico: Nico, rutube: Rutube, tiktok: TikTok, frame: PlainFrame, native: Native };

/** Libraries first need a lookup to find the file. Rejects if there is none. */
export const locate = async (src) =>
  (src.player === 'lookup' ? { ...src, player: 'native', ...(await LOOKUP[src.via](src)) } : src);

/** `src` comes from resolve() in sources.mjs. */
export const makePlayer = (mount, src, on) => new KINDS[src.player](mount, src, on);
