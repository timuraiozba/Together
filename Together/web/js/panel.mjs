// The settings window, built from one description so adding an option is one line.

import { h, $ } from './dom.mjs';
import { prefs, setPref, resetPrefs, splitEmojis } from './settings.mjs';

const SIZES = { small: 'Small', medium: 'Medium', large: 'Large' };
const SIDES = { left: 'Left', right: 'Right' };

const GROUPS = [
  ['Look', [
    ['theme', 'Theme', { system: 'Match device', dark: 'Dark', light: 'Light', black: 'Black', popcorn: 'Popcorn' }],
    ['accent', 'Seat colour', { velvet: 'Velvet', butter: 'Butter', sea: 'Sea', iris: 'Iris', leaf: 'Leaf' }],
    ['fill', 'Fill the screen on phones', 'Held sideways, zooms in to hide the black bars. Trims the top and bottom a little'],
    ['calm', 'Less motion', 'Reactions fade in place, nothing slides'],
  ]],
  ['Reactions', [
    ['reactions', 'Show floating emoji', 'You can still send them when hidden'],
    ['reactSide', 'Float on the', SIDES],
    ['reactSize', 'Size', SIZES],
    ['reactNames', 'Show who sent it', ''],
    ['emojis', 'Your emoji', 'emoji'],
  ]],
  ['Chat', [
    ['chat', 'Show chat', 'Also with the chat button or the C key'],
    ['chatSide', 'Chat on the', SIDES],
    ['chatSize', 'Text size', SIZES],
    ['chatTimes', 'Show message times', ''],
    ['joinNotes', 'Say when people come and go', ''],
    ['chatSound', 'Sound for new messages', ''],
  ]],
  ['Countdown', [
    ['countdown', 'Seconds before play', { 3: '3', 5: '5', 10: '10' }],
  ]],
];

function choice(key, label, options) {
  const num = typeof prefs[key] === 'number';
  return h('fieldset', { className: `opt opt-${key}` }, h('legend', {}, label),
    h('div', { className: 'seg' }, Object.entries(options).map(([v, text]) =>
      h('label', { className: `pick pick-${v}` },
        h('input', { type: 'radio', name: `s-${key}`, checked: String(prefs[key]) === v, onchange: () => setPref(key, num ? Number(v) : v) }),
        h('span', {}, text)))));
}

const toggle = (key, label, hint) => h('label', { className: 'switch' },
  h('span', {}, h('b', {}, label), hint && h('small', {}, hint)),
  h('input', { type: 'checkbox', checked: prefs[key], onchange: (e) => setPref(key, e.target.checked) }));

function emojiField(key, label) {
  const input = h('input', { type: 'text', value: prefs[key].join(''), spellcheck: false, autocomplete: 'off' });
  input.addEventListener('change', () => {
    const list = splitEmojis(input.value);
    if (list.length) setPref(key, list);
    input.value = prefs[key].join('');
  });
  return h('label', { className: 'field emoji' }, h('span', {}, `${label} (up to 10)`), input);
}

export function drawSettings() {
  $('settings').replaceChildren(...GROUPS.map(([title, rows]) => h('section', {}, h('h3', {}, title),
    rows.map(([key, label, spec]) => (typeof spec === 'object' ? choice(key, label, spec)
      : spec === 'emoji' ? emojiField(key, label) : toggle(key, label, spec))))));
}

export function setupSettings() {
  drawSettings();
  $('reset').addEventListener('click', () => { resetPrefs(); drawSettings(); });
  $('d-settings').addEventListener('close', drawSettings);
}
