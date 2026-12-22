// Sizes people set by hand: how big the picture is, where it sits, and how much
// room chat gets. Upright and sideways are remembered separately.

import { $ } from './dom.mjs';
import { prefs, setPref, setPrefs, onPrefs } from './settings.mjs';
import { view, onView } from './screen.mjs';

let allowed = () => false;
let changed = () => {};
const wide = () => view.w > view.h;
const key = (name) => name + (wide() ? 'Wide' : 'Tall');
const FILL = 0; // stored instead of a number, so it adapts to every screen
const clamp = (n, a, b) => Math.min(Math.max(n, a), b);

/** Fit the player to the size that was asked for. */
export function applySize() {
  const mount = $('mount'), el = mount.firstElementChild;
  const ok = !!el && allowed();
  $('fit').hidden = !ok;
  if (!ok) $('sizer').hidden = true;
  if (!el) return;
  const pref = ok ? prefs[key('zoom')] : 1;
  // Zoomed pictures may run under the notch; whole ones keep clear of it.
  $('room').classList.toggle('fill', pref === FILL || pref > 1);
  const W = mount.clientWidth, H = mount.clientHeight;
  if (!W || !H) return;
  const shape = el.videoWidth ? el.videoWidth / el.videoHeight : 16 / 9;
  const box = W / H;
  const fill = Math.max(box / shape, shape / box);
  const z = pref === FILL ? fill : pref;
  // First grow only the side that has bars. The player itself centres the video.
  let w = 1, h = 1;
  if (z < 1) w = h = z;
  else if (box > shape) { h = z; w = Math.max(1, z / fill); } else { w = z; h = Math.max(1, z / fill); }
  const shift = ok && h > 1 ? prefs[key('shift')] : 0;
  const s = el.style;
  if (w === 1 && h === 1) { s.removeProperty('inset'); s.width = s.height = s.left = s.top = ''; } else {
    s.inset = 'auto';
    s.width = `${w * 100}%`;
    s.height = `${h * 100}%`;
    s.left = `${(1 - w) * 50}%`;
    s.top = `${(1 - h) * 50 + shift * (h - 1) * 50}%`;
  }
  const pct = Math.round(z * 100);
  $('zoom').value = pct;
  $('zoom').style.setProperty('--at', `${((pct - 60) / 140) * 100}%`);
  $('zoom-out').textContent = `${pct}%`;
  $('shift').value = shift * 100;
  $('shift').style.setProperty('--at', `${shift * 50 + 50}%`);
  $('shift').disabled = h <= 1.005;
  $('z-whole').setAttribute('aria-pressed', String(pref === 1));
  $('z-fill').setAttribute('aria-pressed', String(pref === FILL));
}

function applySplit() {
  const small = view.w <= 820;
  const room = $('room');
  // Leave space for the top bar, the buttons, a few messages, and this panel if it is open.
  const most = view.h - 330 - ($('sizer').hidden ? 0 : 100);
  room.classList.toggle('sized', small && prefs.split > 0 && most > 130);
  room.style.setProperty('--stage-h', `${Math.round(clamp(prefs.split * view.h, 120, Math.max(130, most)))}px`);
  room.style.setProperty('--chat-w', `${Math.round(clamp(prefs.chatWidth, 240, Math.max(240, view.w * 0.5)))}px`);
}

export function layout() { applySplit(); applySize(); }

export function setupSize(opts) {
  allowed = opts.allowed;
  changed = opts.changed;
  const show = (on) => { $('sizer').hidden = !on; layout(); changed(); };
  $('fit').addEventListener('click', () => show($('sizer').hidden));
  $('sizer-x').addEventListener('click', () => show(false));
  $('z-whole').addEventListener('click', () => setPrefs({ [key('zoom')]: 1, [key('shift')]: 0 }));
  $('z-fill').addEventListener('click', () => setPrefs({ [key('zoom')]: FILL, [key('shift')]: 0 }));
  $('zoom').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    setPref(key('zoom'), Math.abs(v - 100) < 3 ? 1 : v / 100); // easy to land on exactly 100%
  });
  $('shift').addEventListener('input', (e) => {
    const v = Number(e.target.value) / 100;
    setPref(key('shift'), Math.abs(v) < 0.06 ? 0 : v);
  });

  // The bar between video and chat.
  const grip = $('grip');
  const stacked = () => view.w <= 820;
  const flip = () => (prefs.chatSide === 'left' ? 1 : -1);
  const now = () => (stacked() ? $('stage').offsetHeight : parseFloat($('room').style.getPropertyValue('--chat-w')));
  const set = (px) => {
    if (stacked()) setPref('split', clamp(px / view.h, 0.1, 0.9));
    else setPref('chatWidth', Math.round(clamp(px, 240, Math.min(800, view.w * 0.5))));
  };
  let from = null;
  grip.addEventListener('pointerdown', (e) => {
    grip.setPointerCapture(e.pointerId);
    from = { x: e.clientX, y: e.clientY, size: now() };
    e.preventDefault();
  });
  grip.addEventListener('pointermove', (e) => {
    if (!from) return;
    const d = stacked() ? e.clientY - from.y : (e.clientX - from.x) * flip();
    if (Math.abs(d) > 2) set(from.size + d);
  });
  for (const ev of ['pointerup', 'pointercancel']) grip.addEventListener(ev, () => { from = null; });
  grip.addEventListener('dblclick', () => setPrefs(stacked() ? { split: 0 } : { chatWidth: 330 }));
  grip.addEventListener('keydown', (e) => {
    const step = { ArrowUp: -20, ArrowDown: 20, ArrowLeft: -20, ArrowRight: 20 }[e.key];
    if (!step) return;
    set(now() + (stacked() ? step : step * flip()));
    e.preventDefault();
    e.stopPropagation();
  });

  new ResizeObserver(applySize).observe($('mount'));
  onView(layout);
  onPrefs(layout);
}
