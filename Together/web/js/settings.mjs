// Personal look and feel. Saved in this browser only; nobody else sees it.

export const DEFAULTS = {
  theme: 'dark', accent: 'velvet',
  reactions: true, reactSide: 'right', reactSize: 'medium', reactNames: true,
  emojis: ['❤️', '😂', '😮', '😢', '🔥', '👏', '🍿', '👻'],
  chat: true, chatSide: 'right', chatSize: 'medium', chatTimes: false, chatSound: false, joinNotes: true,
  countdown: 3, fill: true, calm: false, volume: 0.8,
};

const CHOICES = {
  theme: ['system', 'dark', 'light', 'black', 'popcorn'],
  accent: ['velvet', 'butter', 'sea', 'iris', 'leaf'],
  reactSide: ['left', 'right'], reactSize: ['small', 'medium', 'large'],
  chatSide: ['left', 'right'], chatSize: ['small', 'medium', 'large'],
  countdown: [3, 5, 10],
};

export const isEmoji = (s) => typeof s === 'string' && s.length > 0 && s.length <= 24
  && /^[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]+$/u.test(s) && /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(s);

/** Split typed text into separate emoji, keeping flags and families whole. */
export function splitEmojis(text) {
  const parts = 'Segmenter' in Intl
    ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((x) => x.segment) : [...text];
  return [...new Set(parts.filter(isEmoji))].slice(0, 10);
}

function valid(k, v) {
  if (CHOICES[k]) return CHOICES[k].includes(v);
  if (k === 'emojis') return Array.isArray(v) && v.length > 0 && v.length <= 10 && v.every(isEmoji);
  if (k === 'volume') return typeof v === 'number' && v >= 0 && v <= 1;
  return typeof v === typeof DEFAULTS[k];
}

const KEY = 'together.settings';
export const prefs = { ...DEFAULTS };
const listeners = new Set();
export const onPrefs = (fn) => { listeners.add(fn); };

export function setPref(k, v) {
  if (!valid(k, v)) return;
  prefs[k] = v;
  save();
}
export function resetPrefs() { Object.assign(prefs, structuredClone(DEFAULTS)); save(); }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private window: lasts until the tab closes */ }
  applyPrefs();
}

export function applyPrefs() {
  const d = document.documentElement.dataset;
  d.theme = prefs.theme === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : prefs.theme;
  for (const k of ['accent', 'reactSide', 'reactSize', 'chatSide', 'chatSize']) d[k.toLowerCase()] = prefs[k];
  for (const k of ['chat', 'reactions', 'chatTimes', 'calm']) d[k.toLowerCase()] = prefs[k] ? 'on' : 'off';
  for (const fn of listeners) fn(prefs);
}

try {
  const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
  for (const k in DEFAULTS) if (k in saved && valid(k, saved[k])) prefs[k] = saved[k];
} catch { /* unreadable: use the defaults */ }
applyPrefs();
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyPrefs);
