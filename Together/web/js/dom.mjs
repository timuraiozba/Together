// Small helpers for building the page. Text always goes in as text, never as
// HTML, so nothing a person types can turn into code.

export const $ = (id) => document.getElementById(id);

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
export const setIcon = (btn, name) => {
  const u = btn.querySelector('use');
  if (u.getAttribute('href') !== `#i-${name}`) u.setAttribute('href', `#i-${name}`);
};

export function clock(s) {
  s = Math.max(0, Math.floor(s || 0));
  const p = (n) => String(n).padStart(2, '0');
  const hrs = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return hrs ? `${hrs}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}

export function toast(text, ms = 3500) {
  const t = h('p', {}, text);
  $('toasts').append(t);
  setTimeout(() => t.remove(), ms);
}

const URLS = /\bhttps:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;
/** Plain text with https links made clickable. */
export function linkify(text) {
  const out = [];
  let i = 0;
  for (const m of text.matchAll(URLS)) {
    out.push(text.slice(i, m.index), h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer' }, m[0]));
    i = m.index + m[0].length;
  }
  out.push(text.slice(i));
  return out;
}

export function dialogs() {
  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) $(`d-${open.dataset.open}`).showModal();
    if (e.target.closest('[data-close]')) e.target.closest('dialog').close();
    if (e.target.tagName === 'DIALOG') e.target.close(); // click outside
  });
}
