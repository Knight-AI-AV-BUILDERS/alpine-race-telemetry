// First visit: Knight AI+AV, then the challenge, then Kineticus, then the how-to card.
// Theme toggle (saved per viewer). Everything is skippable and honours reduced motion.
const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window: fine */ } },
};
const params = new URLSearchParams(location.search);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- theme ----------
const root = document.documentElement, systemDark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : systemDark.matches);
function paintToggle() { $('themeToggle').setAttribute('aria-label', isDark() ? 'Switch to light mode' : 'Switch to dark mode'); }
$('themeToggle').addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  root.dataset.theme = next;
  store.set('kineticus.theme', next);
  paintToggle();
  dispatchEvent(new Event('themechange'));
});
systemDark.addEventListener('change', () => { paintToggle(); dispatchEvent(new Event('themechange')); });
paintToggle();

// ---------- how it works ----------
let returnFocus = null;
function openHowto() {
  returnFocus = document.activeElement;
  $('howto').hidden = false;
  const t = $('howtoTitle'); t.tabIndex = -1; t.focus();
}
function closeHowto() {
  $('howto').hidden = true;
  store.set('kineticus.howto.seen', '1');
  if (returnFocus && returnFocus !== document.body && returnFocus.focus) returnFocus.focus();
}
$('howtoOpen').addEventListener('click', openHowto);
$('howtoClose').addEventListener('click', closeHowto);
$('howto').addEventListener('click', (e) => { if (e.target === $('howto')) closeHowto(); });
addEventListener('keydown', (e) => {
  if ($('howto').hidden) return;
  if (e.key === 'Escape') closeHowto();
  if (e.key === 'Tab') { e.preventDefault(); $('howtoClose').focus(); }   // the card has one control: keep focus inside
});
const afterIntro = () => { if (!store.get('kineticus.howto.seen') && !params.has('nohowto')) openHowto(); };

// ---------- intro ----------
async function playIntro() {
  const el = $('intro');
  el.hidden = false;
  // start only when the logos are ready, so nothing pops in half-drawn
  await Promise.race([Promise.all([...el.querySelectorAll('img')].map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 900))]);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    store.set('kineticus.intro.seen', '1');
    removeEventListener('keydown', finish);
    el.classList.add('out');
    setTimeout(() => { el.hidden = true; el.classList.remove('run', 'out'); afterIntro(); }, 450);
  };
  el.addEventListener('click', finish);
  addEventListener('keydown', finish);
  el.classList.add('run');
  setTimeout(finish, 3650);
}
if (!store.get('kineticus.intro.seen') && !reduced && !params.has('nointro')) playIntro();
else afterIntro();
