// The one list of supported sites.
//
// Used in three places, so they can never disagree:
//   1. the room, to turn a pasted link into a player
//   2. the guide page, to list what works
//   3. the server, to decide which sites may be framed (Content-Security-Policy)
//
// To add a site: add one entry to SITES. `match(url)` gets a URL object and
// returns null, or a description of how to play it.
//
// level:
//   synced    - play, pause and skipping happen for everyone
//   countdown - the video shows in the room, each person presses play on 3-2-1
//   own-tab   - the site refuses to be embedded, so it opens in its own tab

const ID = /^[\w-]+$/;
const path = (u) => u.pathname.split('/').filter(Boolean);
const host = (u) => u.hostname.replace(/^(www|m|mobile)\./, '');
const enc = encodeURIComponent;

/** "90", "90s", "1h2m3s", "1:02:03" -> seconds */
export function parseTime(v) {
  if (v == null) return 0;
  v = String(v).trim();
  if (/^\d+(\.\d+)?s?$/.test(v)) return parseFloat(v);
  if (/^\d+(:\d{1,2}){1,2}$/.test(v)) return v.split(':').reduce((a, b) => a * 60 + Number(b), 0);
  const m = v.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  return m ? (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0)) : 0;
}

const startOf = (u) =>
  parseTime(u.searchParams.get('t') || u.searchParams.get('start') || u.hash.match(/[#&]t=([\w:.]+)/)?.[1]);

export const SITES = [
  // ---- Synced -------------------------------------------------------------
  {
    id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com', level: 'synced',
    paste: 'youtube.com/watch?v=…', note: 'Videos, Shorts and live streams',
    frames: ['https://www.youtube-nocookie.com'],
    match(u) {
      const h = host(u), p = path(u);
      let id = null;
      if (h === 'youtu.be') id = p[0];
      else if (['youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(h)) {
        id = p[0] === 'watch' ? u.searchParams.get('v')
          : ['shorts', 'live', 'embed', 'v'].includes(p[0]) ? p[1] : null;
      }
      return id && /^[\w-]{11}$/.test(id) ? { player: 'youtube', id, tall: p[0] === 'shorts', start: startOf(u) } : null;
    },
  },
  {
    id: 'vimeo', name: 'Vimeo', url: 'https://vimeo.com/watch', level: 'synced',
    paste: 'vimeo.com/76979871', note: 'Public and unlisted links',
    frames: ['https://player.vimeo.com'],
    match(u) {
      if (!['vimeo.com', 'player.vimeo.com'].includes(host(u))) return null;
      const p = path(u), i = p.findIndex((s) => /^\d{5,}$/.test(s));
      if (i < 0) return null;
      const hash = u.searchParams.get('h') || (/^[0-9a-f]{8,}$/.test(p[i + 1] || '') ? p[i + 1] : '');
      return { player: 'vimeo', id: p[i], hash, start: startOf(u) };
    },
  },
  {
    id: 'twitch', name: 'Twitch', url: 'https://www.twitch.tv', level: 'synced',
    paste: 'twitch.tv/videos/… or twitch.tv/channel', note: 'Past broadcasts sync fully. Live channels sync play and pause',
    frames: ['https://player.twitch.tv', 'https://clips.twitch.tv'],
    match(u) {
      const h = host(u), p = path(u);
      if (h === 'clips.twitch.tv' && ID.test(p[0] || '')) return { player: 'frame', level: 'countdown', clip: p[0] };
      if (h !== 'twitch.tv') return null;
      if (p[1] === 'clip' && ID.test(p[2] || '')) return { player: 'frame', level: 'countdown', clip: p[2] };
      if (p[0] === 'videos' && /^\d+$/.test(p[1] || '')) return { player: 'twitch', video: p[1], start: startOf(u) };
      if (p.length === 1 && /^\w{3,25}$/.test(p[0]) && !['directory', 'downloads', 'settings', 'search'].includes(p[0]))
        return { player: 'twitch', channel: p[0], live: true };
      return null;
    },
  },
  {
    id: 'archive', name: 'Internet Archive', url: 'https://archive.org/details/movies', level: 'synced',
    paste: 'archive.org/details/…', note: 'Thousands of free classic films',
    match(u) {
      const p = path(u);
      return host(u) === 'archive.org' && ['details', 'embed'].includes(p[0]) && /^[\w.-]+$/.test(p[1] || '')
        ? { player: 'lookup', via: 'archive', id: p[1], file: p[2] ? decodeURIComponent(p.slice(2).join('/')) : '', start: startOf(u) } : null;
    },
  },
  {
    id: 'vk', name: 'VK Video', url: 'https://vkvideo.ru', level: 'synced',
    paste: 'vkvideo.ru/video-123_456', note: 'Public videos',
    frames: ['https://vk.com', 'https://vkvideo.ru'],
    match(u) {
      if (!['vk.com', 'vk.ru', 'vkvideo.ru'].includes(host(u))) return null;
      let m = (u.pathname + u.search).match(/(?:video|clip)(-?\d+)_(\d+)/);
      if (!m && u.pathname === '/video_ext.php') m = [0, u.searchParams.get('oid'), u.searchParams.get('id')];
      if (!m || !/^-?\d+$/.test(m[1]) || !/^\d+$/.test(m[2])) return null;
      const hash = u.searchParams.get('hash') || '';
      return { player: 'vk', oid: m[1], id: m[2], hash: /^\w*$/.test(hash) ? hash : '', start: startOf(u) };
    },
  },
  {
    id: 'rutube', name: 'Rutube', url: 'https://rutube.ru', level: 'synced',
    paste: 'rutube.ru/video/…', note: 'Not reachable from every country',
    frames: ['https://rutube.ru'],
    match(u) {
      if (host(u) !== 'rutube.ru') return null;
      const id = u.pathname.match(/\/(?:video(?:\/private)?|play\/embed|shorts)\/([0-9a-f]{32})/)?.[1];
      const key = u.searchParams.get('p') || '';
      return id ? { player: 'rutube', id, key: ID.test(key) ? key : '', start: startOf(u) } : null;
    },
  },
  {
    id: 'peertube', name: 'PeerTube', url: 'https://sepiasearch.org', level: 'synced',
    paste: 'any-instance.org/w/…', note: 'Works with every PeerTube site',
    match(u) {
      const m = u.pathname.match(/^\/(?:w|videos\/watch|videos\/embed)\/([0-9a-zA-Z-]{20,36})$/);
      return m ? { player: 'lookup', via: 'peertube', origin: u.origin, id: m[1], start: startOf(u) } : null;
    },
  },
  {
    id: 'commons', name: 'Wikimedia Commons', url: 'https://commons.wikimedia.org/wiki/Category:Videos', level: 'synced',
    paste: 'commons.wikimedia.org/wiki/File:…', note: 'Free documentaries, archive footage and films',
    match(u) {
      const m = host(u) === 'commons.wikimedia.org' && u.pathname.match(/^\/wiki\/(File:.+\.(?:webm|ogv|ogg|mpg|mpeg))$/i);
      return m ? { player: 'lookup', via: 'commons', id: decodeURIComponent(m[1]), start: startOf(u) } : null;
    },
  },
  {
    id: 'streamable', name: 'Streamable', url: 'https://streamable.com', level: 'synced',
    paste: 'streamable.com/moo', note: 'Short clips',
    frames: ['https://streamable.com'],
    match(u) {
      const p = path(u), id = ['e', 'o', 's'].includes(p[0]) ? p[1] : p[0];
      return host(u) === 'streamable.com' && /^[a-z0-9]{3,8}$/.test(id || '')
        ? { player: 'playerjs', src: `https://streamable.com/e/${id}` } : null;
    },
  },
  {
    id: 'loom', name: 'Loom', url: 'https://www.loom.com', level: 'synced',
    paste: 'loom.com/share/…', note: 'Screen recordings',
    frames: ['https://www.loom.com'],
    match(u) {
      const p = path(u), id = p[1]?.match(/[0-9a-f]{32}$/)?.[0];
      return host(u) === 'loom.com' && ['share', 'embed'].includes(p[0]) && id
        ? { player: 'playerjs', src: `https://www.loom.com/embed/${id}`, start: startOf(u) } : null;
    },
  },
  {
    id: 'wistia', name: 'Wistia', url: 'https://wistia.com', level: 'synced',
    paste: 'yourname.wistia.com/medias/…', note: 'Public videos',
    match(u) {
      if (!/(^|\.)wistia\.(com|net)$/.test(u.hostname)) return null;
      const id = u.pathname.match(/\/(?:medias|iframe)\/([a-z0-9]{10})/)?.[1];
      return id ? { player: 'lookup', via: 'wistia', id } : null;
    },
  },
  {
    id: 'niconico', name: 'Niconico', url: 'https://www.nicovideo.jp', level: 'synced',
    paste: 'nicovideo.jp/watch/sm9', note: 'Includes the flying comments',
    frames: ['https://embed.nicovideo.jp'],
    match(u) {
      const h = u.hostname.replace(/^(www|sp|embed)\./, ''), p = path(u);
      const id = h === 'nico.ms' ? p[0] : h === 'nicovideo.jp' && p[0] === 'watch' ? p[1] : '';
      return /^(sm|nm|so)?\d+$/.test(id || '') ? { player: 'nico', id } : null;
    },
  },
  {
    id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com', level: 'synced',
    paste: 'tiktok.com/@name/video/…', note: 'Use the full link, not the short vm.tiktok.com one',
    frames: ['https://www.tiktok.com'],
    match(u) {
      const id = host(u) === 'tiktok.com' && u.pathname.match(/\/(?:video|player\/v1)\/(\d{10,})/)?.[1];
      return id ? { player: 'tiktok', id, tall: true } : null;
    },
  },
  {
    id: 'soundcloud', name: 'SoundCloud', url: 'https://soundcloud.com', level: 'synced',
    paste: 'soundcloud.com/artist/track', note: 'Listening parties count too',
    frames: ['https://w.soundcloud.com'],
    match(u) {
      return host(u) === 'soundcloud.com' && path(u).length >= 2
        ? { player: 'soundcloud', track: `https://soundcloud.com${u.pathname}` } : null;
    },
  },
  {
    id: 'reddit', name: 'Reddit video', url: 'https://www.reddit.com', level: 'synced',
    paste: 'v.redd.it/…', note: 'Paste the v.redd.it link, not the post link',
    match(u) {
      const id = u.hostname === 'v.redd.it' && path(u)[0];
      return id && ID.test(id) ? { player: 'native', src: `https://v.redd.it/${id}/HLSPlaylist.m3u8`, type: 'hls' } : null;
    },
  },
  {
    id: 'dropbox', name: 'Dropbox', url: 'https://www.dropbox.com', level: 'synced',
    paste: 'dropbox.com/scl/fi/…/movie.mp4', note: 'Share links to MP4 or WebM files',
    match(u) {
      if (host(u) !== 'dropbox.com' || !/\.(mp4|webm|m4v|mov|mp3)$/i.test(u.pathname)) return null;
      const d = new URL(u);
      d.searchParams.delete('dl');
      d.searchParams.set('raw', '1');
      return { player: 'native', src: d.href, type: 'file' };
    },
  },
  {
    id: 'direct', name: 'Direct video links', url: '', level: 'synced',
    paste: 'https://…/movie.mp4', note: 'Any https link ending in MP4, WebM, OGV, MOV, MP3, M3U8 (HLS) or MPD (DASH)',
    match(u) {
      const ext = u.pathname.match(/\.(mp4|webm|ogv|m4v|mov|ogg|mp3|m4a|m3u8|mpd)$/i)?.[1].toLowerCase();
      if (!ext) return null;
      let name = path(u).pop();
      try { name = decodeURIComponent(name); } catch { /* keep it as it is */ }
      return { player: 'native', src: u.href, name, type: { m3u8: 'hls', mpd: 'dash' }[ext] || 'file', start: startOf(u) };
    },
  },

  // ---- Countdown: shows in the room, everyone presses play together --------
  {
    id: 'gdrive', name: 'Google Drive', url: 'https://drive.google.com', level: 'countdown',
    paste: 'drive.google.com/file/d/…', note: 'Set sharing to "Anyone with the link"',
    frames: ['https://drive.google.com'],
    match(u) {
      const id = u.hostname === 'drive.google.com' && (u.pathname.match(/\/file\/d\/([\w-]{10,})/)?.[1] || u.searchParams.get('id'));
      return id && ID.test(id) ? { player: 'frame', src: `https://drive.google.com/file/d/${id}/preview` } : null;
    },
  },
  {
    id: 'facebook', name: 'Facebook', url: 'https://www.facebook.com/watch', level: 'countdown',
    paste: 'facebook.com/watch?v=…', note: 'Public videos only',
    frames: ['https://www.facebook.com'],
    match(u) {
      return ['facebook.com', 'fb.watch'].includes(host(u)) && (/videos|watch|reel/.test(u.pathname) || host(u) === 'fb.watch')
        ? { player: 'frame', src: `https://www.facebook.com/plugins/video.php?show_text=false&href=${enc(u.href)}` } : null;
    },
  },
  {
    id: 'ok', name: 'OK.ru', url: 'https://ok.ru/video', level: 'countdown',
    paste: 'ok.ru/video/…', note: '',
    frames: ['https://ok.ru'],
    match(u) {
      const id = host(u) === 'ok.ru' && u.pathname.match(/\/(?:video|videoembed|live)\/(\d+)/)?.[1];
      return id ? { player: 'frame', src: `https://ok.ru/videoembed/${id}` } : null;
    },
  },
  {
    id: 'bilibili', name: 'Bilibili', url: 'https://www.bilibili.com', level: 'countdown',
    paste: 'bilibili.com/video/BV…', note: '',
    frames: ['https://player.bilibili.com'],
    match(u) {
      const id = host(u) === 'bilibili.com' && u.pathname.match(/\/video\/(BV\w{10})/)?.[1];
      const page = parseInt(u.searchParams.get('p'), 10) || 1;
      return id ? { player: 'frame', src: `https://player.bilibili.com/player.html?bvid=${id}&p=${page}&autoplay=0` } : null;
    },
  },
  {
    id: 'rumble', name: 'Rumble', url: 'https://rumble.com', level: 'countdown',
    paste: 'rumble.com/embed/…', note: 'On the video page choose Embed and copy that link',
    frames: ['https://rumble.com'],
    match(u) {
      const id = host(u) === 'rumble.com' && u.pathname.match(/^\/embed\/([\w.]+)/)?.[1];
      return id ? { player: 'frame', src: `https://rumble.com/embed/${id}/` } : null;
    },
  },
  {
    id: 'odysee', name: 'Odysee', url: 'https://odysee.com', level: 'countdown',
    paste: 'odysee.com/@channel:1/video:2', note: '',
    frames: ['https://odysee.com'],
    match(u) {
      if (host(u) !== 'odysee.com') return null;
      const p = u.pathname.replace(/^\/\$\/embed/, '');
      return path(u).length >= 2 ? { player: 'frame', src: `https://odysee.com/$/embed${p}` } : null;
    },
  },
  {
    id: 'ted', name: 'TED', url: 'https://www.ted.com/talks', level: 'countdown',
    paste: 'ted.com/talks/…', note: 'Every talk, with subtitles',
    frames: ['https://embed.ted.com'],
    match(u) {
      const p = path(u);
      return ['ted.com', 'embed.ted.com'].includes(host(u)) && p[0] === 'talks' && ID.test(p[1] || '')
        ? { player: 'frame', src: `https://embed.ted.com/talks/${p[1]}` } : null;
    },
  },
  {
    id: 'kick', name: 'Kick', url: 'https://kick.com', level: 'countdown',
    paste: 'kick.com/channel', note: 'Live channels',
    frames: ['https://player.kick.com'],
    match(u) {
      const p = path(u);
      return ['kick.com', 'player.kick.com'].includes(host(u)) && p.length === 1 && ID.test(p[0])
        ? { player: 'frame', src: `https://player.kick.com/${p[0]}`, live: true } : null;
    },
  },
  {
    id: 'bitchute', name: 'BitChute', url: 'https://www.bitchute.com', level: 'countdown',
    paste: 'bitchute.com/video/…', note: '',
    frames: ['https://www.bitchute.com'],
    match(u) {
      const id = host(u) === 'bitchute.com' && u.pathname.match(/\/(?:video|embed)\/([\w-]+)/)?.[1];
      return id ? { player: 'frame', src: `https://www.bitchute.com/embed/${id}/` } : null;
    },
  },

  // ---- Own tab: these sites do not allow anyone to embed them --------------
  ...[
    ['Netflix', 'https://www.netflix.com', 'netflix.com'],
    ['Disney+', 'https://www.disneyplus.com', 'disneyplus.com'],
    ['Prime Video', 'https://www.primevideo.com', 'primevideo.com'],
    ['HBO Max', 'https://www.hbomax.com', 'hbomax.com', 'max.com'],
    ['Apple TV', 'https://tv.apple.com', 'tv.apple.com'],
    ['Hulu', 'https://www.hulu.com', 'hulu.com'],
    ['Paramount+', 'https://www.paramountplus.com', 'paramountplus.com'],
    ['Peacock', 'https://www.peacocktv.com', 'peacocktv.com'],
    ['Crunchyroll', 'https://www.crunchyroll.com', 'crunchyroll.com'],
    ['MUBI', 'https://mubi.com', 'mubi.com'],
    ['Tubi', 'https://tubitv.com', 'tubitv.com'],
    ['Pluto TV', 'https://pluto.tv', 'pluto.tv'],
    ['Plex', 'https://watch.plex.tv', 'plex.tv'],
    ['Kinopoisk', 'https://www.kinopoisk.ru', 'kinopoisk.ru'],
    ['ivi', 'https://www.ivi.ru', 'ivi.ru'],
    ['Okko', 'https://okko.tv', 'okko.tv'],
    ['Viki', 'https://www.viki.com', 'viki.com'],
    ['Dailymotion', 'https://www.dailymotion.com', 'dailymotion.com', 'dai.ly'],
    ['Instagram', 'https://www.instagram.com', 'instagram.com'],
    ['X', 'https://x.com', 'x.com', 'twitter.com'],
  ].map(([name, url, ...hosts]) => ({
    id: name.toLowerCase().replace(/\W/g, ''), name, url, level: 'own-tab',
    paste: `${hosts[0]}/…`, note: '',
    match: (u) => (hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)) ? { player: 'tab' } : null),
  })),
];

export const FRAME_HOSTS = [...new Set(SITES.flatMap((s) => s.frames || []))];

/**
 * Turn whatever was pasted into something playable.
 * Always runs in each viewer's own browser, on the raw link, so nobody in the
 * room can make someone else load a page that is not on the list above.
 */
export function resolve(raw, mode) {
  let text = String(raw || '').trim();
  const iframe = text.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (iframe) text = iframe[1].replace(/&amp;/g, '&');
  if (text.startsWith('//')) text = `https:${text}`;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;

  let u;
  try { u = new URL(text); } catch { return { error: 'That does not look like a link. Copy it from the address bar and try again.' }; }
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password)
    return { error: 'Only normal https links work here.' };
  if (u.href.length > 2000) return { error: 'That link is too long.' };

  if (mode !== 'tab') {
    for (const s of SITES) {
      const m = s.match(u);
      if (m) return { site: s.id, name: s.name, level: s.level, url: u.href, start: 0, ...m };
    }
  }
  // Anything else still works: open it in its own tab and share the clock.
  return { site: 'other', name: host(u), level: 'own-tab', url: u.href, player: 'tab', start: 0 };
}
