// Works out how much screen there really is, and keeps the layout to it.
//
// Phones get this wrong surprisingly often, above all when the site was added to
// the home screen: after typing sideways and turning upright, iPhones can go on
// reporting the old, half-size height (WebKit bug 218983), and an app opened
// sideways can lose a strip (bug 336512). So: measure in several ways, notice
// when the answer cannot be right, and nudge the browser into measuring again.

const root = document.documentElement;
const vv = window.visualViewport;
const coarse = matchMedia('(pointer: coarse)');
const isApp = () => navigator.standalone === true; // only iPhones and iPads have this, and the bugs
export const isTyping = () => !!document.activeElement?.matches?.('input:not([type=range], [type=checkbox], [type=radio], [type=file]), textarea');

const probe = document.createElement('div');
probe.className = 'probe';
document.body.append(probe);

export const view = { w: innerWidth, h: innerHeight, sideways: false };
const listeners = new Set();
export const onView = (fn) => { listeners.add(fn); };

const long = () => Math.max(screen.width, screen.height);
const short = () => Math.min(screen.width, screen.height);
const upright = () => (window.matchMedia('(orientation: portrait)').matches || innerWidth <= short() * 1.05) && innerWidth <= short() * 1.05;

/** How much height is missing, for an app that should own the whole screen. */
function missing(h) {
  if (!isApp() || !coarse.matches || isTyping()) return 0;
  return (upright() ? long() : short()) - h;
}

function measure() {
  const typing = isTyping();
  const zoomed = vv && vv.scale > 1.01;
  const full = Math.max(innerHeight, probe.offsetHeight);
  let h = full, top = 0;
  if (vv && !zoomed && typing && vv.height < full - 60) { h = vv.height; top = vv.offsetTop; } // keyboard is open
  // Still claims half a screen after every nudge: trust the screen itself.
  else if (tries >= NUDGES.length && upright() && missing(h) > long() * 0.25) h = long() - 60;

  const w = innerWidth;
  view.w = w;
  view.h = h;
  // The shape matters, not just the height: an open keyboard also makes the page short.
  view.sideways = coarse.matches && w / full >= 1.5 && full <= 500;
  root.style.setProperty('--h', `${Math.round(h)}px`);
  root.style.setProperty('--top', `${Math.round(top)}px`);
  root.classList.toggle('sideways', view.sideways);
  root.classList.toggle('typing', typing && !view.sideways && w <= 820 && h < 540);
  if (!typing && !zoomed && (window.scrollY || window.scrollX)) window.scrollTo(0, 0); // left behind by the keyboard
  for (const fn of listeners) fn(view);
}

/** Taking the page away and putting it back makes WebKit measure from scratch. */
function nudge() {
  const el = [...document.querySelectorAll('.room, .home')].find((x) => !x.hidden);
  if (!el) return;
  const log = document.getElementById('log'), at = log?.scrollTop;
  el.classList.add('gone');
  void root.offsetHeight;
  el.classList.remove('gone');
  void root.offsetHeight;
  if (log) log.scrollTop = at;
}

const NUDGES = [350, 900, 1800];
let tries = 0, timers = [], told = false, tell = () => {};
/** Called once if a strip of the screen stays missing after everything was tried. */
export const onStuck = (fn) => { tell = fn; };

function settle() {
  timers.forEach(clearTimeout);
  tries = 0;
  measure();
  // Phones finish turning at their own pace, so look again a few times.
  timers = NUDGES.map((ms) => setTimeout(() => {
    tries += 1;
    if (missing(Math.max(innerHeight, probe.offsetHeight)) > (upright() ? long() * 0.25 : 40) && !told) nudge();
    measure();
    if (tries === NUDGES.length && !told && !upright() && missing(Math.max(innerHeight, probe.offsetHeight)) > 40) { told = true; tell(); }
  }, ms));
}

let turned = innerWidth > innerHeight;
function changed() {
  const now = innerWidth > innerHeight;
  if (now !== turned) { turned = now; settle(); } else measure();
}
addEventListener('resize', changed);
addEventListener('orientationchange', settle);
addEventListener('pageshow', settle);
document.addEventListener('visibilitychange', () => { if (!document.hidden) settle(); });
document.addEventListener('focusin', measure);
document.addEventListener('focusout', () => setTimeout(settle, 150));
vv?.addEventListener('resize', measure);
vv?.addEventListener('scroll', measure);
settle();
