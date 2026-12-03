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
const theme = $('themeToggle');
theme.value = root.dataset.theme || 'system';
function paintTheme() {
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : systemDark.matches;
  document.querySelector('meta[name="theme-color"]').content = dark ? '#070e18' : '#f3f5f8';
  dispatchEvent(new Event('themechange'));
}
theme.addEventListener('change', () => {
  if (theme.value === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme.value;
  store.set('kineticus.theme', theme.value);
  paintTheme();
});
systemDark.addEventListener('change', paintTheme);
paintTheme();

// ---------- how it works: three slides of real footage with graphics on top ----------
let returnFocus = null, slide = 0, slideStart = 0, raf = 0;
const SLIDE_MS = 6500;
const slides = [...document.querySelectorAll('.slide')], bars = [...document.querySelectorAll('.slide-bars i')];
function showSlide(n) {
  slide = Math.max(0, Math.min(slides.length - 1, n));
  slides.forEach((el, i) => {
    const on = i === slide, v = el.querySelector('video');
    el.hidden = !on; el.classList.remove('on');
    if (on) { void el.offsetWidth; el.classList.add('on'); if (!reduced) { v.currentTime = 0; v.play().catch(() => {}); } }
    else v.pause();
  });
  bars.forEach((b, i) => b.style.setProperty('--p', i < slide ? '100%' : '0%'));
  $('slideCount').textContent = `${slide + 1} of ${slides.length}`;
  $('slideBack').disabled = slide === 0;
  const last = slide === slides.length - 1;
  $('slideNext').hidden = last; $('howtoClose').hidden = !last;
  slideStart = performance.now();
}
function tick(now) {
  if ($('howto').hidden) return;
  const f = Math.min(1, (now - slideStart) / SLIDE_MS);
  bars[slide].style.setProperty('--p', `${(f * 100).toFixed(1)}%`);
  if (f >= 1 && slide < slides.length - 1) showSlide(slide + 1);
  raf = requestAnimationFrame(tick);
}
function openHowto() {
  returnFocus = document.activeElement;
  $('howto').hidden = false;
  showSlide(0);
  const t = $('howtoTitle'); t.tabIndex = -1; t.focus();
  cancelAnimationFrame(raf);
  if (!reduced) raf = requestAnimationFrame(tick);
}
function closeHowto() {
  $('howto').hidden = true;
  cancelAnimationFrame(raf);
  slides.forEach((el) => el.querySelector('video').pause());
  store.set('kineticus.howto.seen', '1');
  if (returnFocus && returnFocus !== document.body && returnFocus.focus) returnFocus.focus();
}
$('howtoOpen').addEventListener('click', openHowto);
$('howtoClose').addEventListener('click', closeHowto);
$('slideNext').addEventListener('click', () => { showSlide(slide + 1); if (slide === slides.length - 1) $('howtoClose').focus(); else $('slideNext').focus(); });
$('slideBack').addEventListener('click', () => showSlide(slide - 1));
$('howto').addEventListener('click', (e) => { if (e.target === $('howto')) closeHowto(); });
addEventListener('keydown', (e) => {
  if ($('howto').hidden) return;
  if (e.key === 'Escape') closeHowto();
  if (e.key === 'ArrowRight') showSlide(slide + 1);
  if (e.key === 'ArrowLeft') showSlide(slide - 1);
  if (e.key === 'Tab') {
    // keep focus inside the card
    const f = [...$('howto').querySelectorAll('button')].filter((b) => !b.hidden && !b.disabled);
    const i = f.indexOf(document.activeElement);
    e.preventDefault();
    f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
  }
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
