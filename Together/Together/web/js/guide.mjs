// Fills the guide with the same list the player uses, so it is always right.
import { SITES } from './sources.mjs';
import { $, h } from './dom.mjs';
import './settings.mjs'; // applies the chosen theme

const TAGS = {
  youtube: 'music shorts live trailers', archive: 'free films movies classic public domain', commons: 'free films documentary', peertube: 'free open',
  twitch: 'live games streams', kick: 'live games streams', niconico: 'anime japan', bilibili: 'anime china', crunchyroll: 'anime', viki: 'drama korea',
  tubi: 'free films movies', plutotv: 'free films movies', plex: 'free films movies', vk: 'russia вк видео', rutube: 'russia рутуб', kinopoisk: 'russia films кинопоиск',
  ivi: 'russia films иви', okko: 'russia films окко', ok: 'russia одноклассники', netflix: 'films movies series', disney: 'films movies series', primevideo: 'films movies series amazon',
  hbomax: 'films movies series', appletv: 'films movies series', direct: 'file mp4 hls m3u8 dash', dropbox: 'file', gdrive: 'file', soundcloud: 'music podcast', ted: 'talks learning', x: 'twitter',
};
const GROUPS = [
  ['synced', 'Fully synced', 'The best way to watch. Press play once for everybody.'],
  ['countdown', 'Countdown', 'Shows in the room. Everyone presses play on 3, 2, 1.'],
  ['own-tab', 'Own tab', 'Opens separately with your own account. The room keeps time. Any other site works this way too.'],
];
const out = (s) => (s.url ? h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.name) : h('b', {}, s.name));

function draw() {
  const q = $('find').value.trim().toLowerCase();
  const hit = (s) => !q || q.split(/\s+/).every((w) => `${s.name} ${s.paste} ${s.note} ${TAGS[s.id] || ''}`.toLowerCase().includes(w));
  let n = 0;
  $('list').replaceChildren(...GROUPS.flatMap(([level, title, text]) => {
    const found = SITES.filter((s) => s.level === level && hit(s));
    n += found.length;
    if (!found.length) return [];
    return [h('h3', {}, title), h('p', {}, text), level === 'own-tab'
      ? h('ul', { className: 'names' }, found.map((s) => h('li', {}, out(s))))
      : h('ul', { className: 'rows' }, found.map((s) => h('li', {}, out(s), h('span', { className: 'paste' }, s.paste), h('small', {}, s.note))))];
  }));
  $('none').hidden = n > 0;
}
$('find').addEventListener('input', draw);
draw();
