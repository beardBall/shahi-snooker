// Boots the .NET game (WebGame.cs) and gives it a canvas to draw on, sounds, input and the HTML menu.
// The game draws in a 1280 x 720 layout; this scales it to fit the window (letterboxed), sharp on high-DPI screens.
import { dotnet } from './_framework/dotnet.js';

const VIEW_W = 1280, VIEW_H = 720;
const canvas = document.getElementById('table');
const ctx = canvas.getContext('2d');
let dpr = 1, scale = 1, offX = 0, offY = 0;

function resize() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  scale = Math.min(innerWidth / VIEW_W, innerHeight / VIEW_H);
  offX = (innerWidth - VIEW_W * scale) / 2;
  offY = (innerHeight - VIEW_H * scale) / 2;
}
addEventListener('resize', resize);
resize();

// Colours arrive packed as 0xAARRGGBB.
const css = c => `rgba(${(c >>> 16) & 255},${(c >>> 8) & 255},${c & 255},${((c >>> 24) & 255) / 255})`;
// Headings, buttons and names in Cinzel (Roman capitals: the royal look); the rest in the system font.
const font = (size, bold) => bold ? `700 ${size}px Cinzel, Georgia, "Times New Roman", serif`
  : `400 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
document.fonts?.load('700 20px Cinzel').catch(() => {});

function roundRectPath(x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

const gfx = {
  begin(bg) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = css(bg);
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, offX * dpr, offY * dpr);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, VIEW_W, VIEW_H);
    ctx.clip();
  },
  end() { ctx.restore(); },
  rect(x, y, w, h, c) { ctx.fillStyle = css(c); ctx.fillRect(x, y, w, h); },
  rrect(x, y, w, h, r, c) { roundRectPath(x, y, w, h, r); ctx.fillStyle = css(c); ctx.fill(); },
  rrectLine(x, y, w, h, r, width, c) { roundRectPath(x, y, w, h, r); ctx.lineWidth = width; ctx.strokeStyle = css(c); ctx.stroke(); },
  gradV(x, y, w, h, top, bottom) {
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, css(top));
    g.addColorStop(1, css(bottom));
    ctx.fillStyle = g;
    ctx.fillRect(x, y, w, h);
  },
  glow(cx, cy, r, inner, outer) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, css(inner));
    g.addColorStop(1, css(outer));
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  },
  circle(x, y, r, c) { ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, Math.PI * 2); ctx.fillStyle = css(c); ctx.fill(); },
  ring(x, y, r, width, c) { ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, Math.PI * 2); ctx.lineWidth = width; ctx.strokeStyle = css(c); ctx.stroke(); },
  arc(x, y, r, a0, a1, width, c) { ctx.beginPath(); ctx.arc(x, y, r, a0, a1); ctx.lineWidth = width; ctx.strokeStyle = css(c); ctx.stroke(); },
  line(x1, y1, x2, y2, width, c) {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.strokeStyle = css(c); ctx.stroke();
  },
  poly(pts, c) {
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
    ctx.closePath();
    ctx.fillStyle = css(c);
    ctx.fill();
  },
  text(s, x, y, size, c, align, bold) {
    ctx.font = font(size, bold);
    ctx.textBaseline = 'top';
    ctx.textAlign = align === 1 ? 'center' : align === 2 ? 'right' : 'left';
    ctx.fillStyle = css(c);
    ctx.fillText(s, x, y);
  },
  measure(s, size, bold) { ctx.font = font(size, bold); return ctx.measureText(s).width; },
};

// ---------------------------------------------------------------- sound (Web Audio)
// Browsers only allow sound after the player has clicked or tapped, so decoding waits for that.
let audio = null;
const rawSounds = new Map(), buffers = new Map();
function unlockAudio() {
  if (audio) { if (audio.state === 'suspended') audio.resume(); music.apply(); return; }
  audio = new (window.AudioContext || window.webkitAudioContext)();
  for (const [name, bytes] of rawSounds) decode(name, bytes);
  music.apply();
}
function decode(name, bytes) {
  audio.decodeAudioData(bytes.buffer.slice(0)).then(b => {
    buffers.set(name, b);
    // A loop asked for before it could play (the music, before the first click): start it now.
    if (wanted.has(name)) sounds.loop(name, wanted.get(name));
  }).catch(() => {});
}
const wanted = new Map();   // each loop's volume as last asked for
const sounds = {
  load(name, view) {
    const bytes = view.slice(); // copy now: the view is only valid during this call
    rawSounds.set(name, bytes);
    if (audio) decode(name, bytes);
  },
  play(name, volume, rate) {
    const b = buffers.get(name);
    if (!audio || !b || volume <= 0.01) return;
    const src = audio.createBufferSource();
    src.buffer = b;
    src.playbackRate.value = rate;
    const gain = audio.createGain();
    gain.gain.value = volume * 0.8;
    src.connect(gain).connect(audio.destination);
    src.start();
  },
  // Rolling, the room and the music: one looping copy each, its volume eased to `volume` (0 stops it).
  loop(name, volume) {
    wanted.set(name, volume);
    const b = buffers.get(name);
    if (!audio || !b) return;
    let l = loops.get(name);
    if (volume <= 0.001) {
      if (l) { l.gain.gain.setTargetAtTime(0, audio.currentTime, 0.05); l.src.stop(audio.currentTime + 0.3); loops.delete(name); }
      return;
    }
    if (!l) {
      const src = audio.createBufferSource();
      src.buffer = b;
      src.loop = true;
      const gain = audio.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(audio.destination);
      src.start();
      l = { src, gain };
      loops.set(name, l);
    }
    l.gain.gain.setTargetAtTime(volume * 0.8, audio.currentTime, 0.05);
  },
};
const loops = new Map();

// The arena's songs: the .mp3s in arenas/<City>/music/ (listed in arenas/music.txt by scripts/build-web.sh), one
// after another from a random one, streamed through an <audio> element into Web Audio (so its volume works on
// phones too). An arena with no songs plays Sukkur's. Only the songs of the arena on show are downloaded.
const music = {
  list: null, at: -1, el: null, gain: null, vol: 0,
  async init(folder) {
    try {
      const text = await (await fetch('arenas/music.txt', { cache: 'no-cache' })).text();
      const all = text.split('\n').map(s => s.trim()).filter(Boolean);
      let mine = all.filter(p => p.startsWith(folder + '/'));
      if (!mine.length) mine = all.filter(p => p.startsWith('Sukkur/'));
      this.list = mine;
      this.at = Math.floor(Math.random() * mine.length) - 1;
    } catch { this.list = []; }
    this.apply();
  },
  next() {
    this.at = (this.at + 1) % this.list.length;
    this.el.src = 'arenas/' + this.list[this.at].split('/').map(encodeURIComponent).join('/');
    this.el.loop = this.list.length === 1;
  },
  set(v) { this.vol = v; this.apply(); },
  apply() {
    if (!audio || !this.list || !this.list.length) return;   // before the first touch, or no songs
    if (!this.el) {
      this.el = new Audio();
      this.el.preload = 'auto';
      this.el.addEventListener('ended', () => { this.next(); this.apply(); });
      this.el.addEventListener('error', () => { if (this.list.length > 1) { this.next(); this.apply(); } });
      this.gain = audio.createGain();
      audio.createMediaElementSource(this.el).connect(this.gain).connect(audio.destination);
      this.next();
    }
    this.gain.gain.setTargetAtTime(this.vol * 0.8, audio.currentTime, 0.1);
    if (this.vol <= 0.001) { if (!this.el.paused) this.el.pause(); return; }
    if (this.el.paused) this.el.play().catch(() => {});
  },
};
sounds.music = v => music.set(v);

// ---------------------------------------------------------------- menu
const menu = document.getElementById('menu');
const form = document.getElementById('menu-form');
const message = document.getElementById('message');
const nameBox = document.getElementById('name');
const serverBox = document.getElementById('server');
const codeBox = document.getElementById('code');
const levelBox = document.getElementById('level');
let menuOpen = true;

const levelsPanel = document.getElementById('levels');
const ui = {
  showMenu(text) {
    menuOpen = true;
    levelsPanel.classList.add('hidden');
    menu.classList.remove('hidden');
    message.classList.remove('busy');
    message.textContent = text || '';
    for (const b of form.querySelectorAll('button')) b.disabled = false;
  },
  hideMenu() {
    menuOpen = false;
    menu.classList.add('hidden');
    levelsPanel.classList.add('hidden');
  },
  showLevels() { showLevels(); },
};

// ---------------------------------------------------------------- challenges: the level picker
const PROGRESS = 'snooker.progress';
function stars() { return (localStorage.getItem(PROGRESS) || '').split(',').map(n => Math.max(0, Math.min(3, Number(n) || 0))); }
function showLevels() {
  menuOpen = true;
  menu.classList.add('hidden');
  levelsPanel.classList.remove('hidden');
  const grid = document.getElementById('level-grid');
  grid.textContent = '';
  const got = stars();
  let total = 0;
  const levels = JSON.parse(game.ChallengeList());
  for (const lv of levels) {
    const s = got[lv.n - 1] || 0;
    total += s;
    const open = lv.n === 1 || (got[lv.n - 2] || 0) > 0;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'level' + (open ? '' : ' locked') + (s > 0 ? ' done' : '');
    b.disabled = !open;
    const head = document.createElement('span'); head.className = 'lv-head';
    head.textContent = `${lv.n}  ${lv.title}`;
    const goal = document.createElement('span'); goal.className = 'lv-goal';
    goal.textContent = open ? lv.goal : `Pass level ${lv.n - 1} to open.`;
    const st = document.createElement('span'); st.className = 'lv-stars';
    st.textContent = '★'.repeat(s) + '☆'.repeat(3 - s);
    b.append(head, goal, st);
    b.addEventListener('click', () => start('solo', lv.n));
    grid.append(b);
  }
  document.getElementById('levels-sub').textContent =
    `Pass a level to open the next. Fewer shots win more stars.  ${total} / ${levels.length * 3} stars`;
}
document.getElementById('open-levels').addEventListener('click', () => {
  if (!nameBox.value.trim()) { message.textContent = 'Type your name first.'; nameBox.focus(); return; }
  localStorage.setItem('snooker.name', nameBox.value.trim());
  showLevels();
});
document.getElementById('levels-back').addEventListener('click', () => ui.showMenu(''));

// ---------------------------------------------------------------- start .NET
const { setModuleImports, getAssemblyExports, getConfig, runMain } = await dotnet.create();
// ---------------------------------------------------------------- full screen
// A browser only goes full screen straight from a click or tap, so the button on the table (drawn by the game,
// at FULL_BUTTON in the 1280 x 720 layout) and the one on the menu are handled here.
const root = document.documentElement;
const canFullscreen = () => !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
const isFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
function enterFullscreen() {
  if (!canFullscreen() || isFullscreen()) return;
  const go = root.requestFullscreen || root.webkitRequestFullscreen;
  const p = go && go.call(root, { navigationUI: 'hide' });
  // On a phone, turn the game sideways too where the browser allows it (Chrome on Android does).
  const landscape = () => { try { screen.orientation?.lock?.('landscape')?.catch?.(() => {}); } catch { } };
  if (p && p.then) p.then(landscape, () => {}); else landscape();
}
function toggleFullscreen() {
  if (isFullscreen()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else enterFullscreen();
}
const FULL_BUTTON = { x: 10, y: 644, w: 82, h: 26 };

setModuleImports('main.js', { gfx, audio: sounds, ui, page: {
  isHttps: () => location.protocol === 'https:', canFullscreen, isFullscreen,
  pointerLocked: () => document.pointerLockElement === canvas,
  loadProgress: () => localStorage.getItem(PROGRESS) || '',
  saveProgress: text => localStorage.setItem(PROGRESS, text),
} });
const exports = await getAssemblyExports(getConfig().mainAssemblyName);
const game = exports.WebClient.WebGame;
await runMain();

document.getElementById('title').textContent = game.GameName().toUpperCase();
// The hall: ?arena=lahore picks another (Client/Arenas), for its look and its music.
music.init(game.SetArena(new URLSearchParams(location.search).get('arena') || ''));
nameBox.value = localStorage.getItem('snooker.name') || '';
// Opened from this computer (Run: web client (local)): play against the local server unless told otherwise.
const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const savedServer = localStorage.getItem(isLocal ? 'snooker.server.local' : 'snooker.server');
serverBox.value = savedServer || (isLocal ? game.LocalServer() : game.DefaultServer());
levelBox.value = localStorage.getItem('snooker.level') || '1';
document.getElementById('loading').classList.add('hidden');
ui.showMenu('');
// The first touch or key anywhere (the menu too) lets sound start, so the music plays over the menu.
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, unlockAudio, { capture: true });

async function start(kind, soloLevel) {
  unlockAudio();
  // Browsers only allow full screen straight after a click or tap, so it happens here, as the game starts.
  if (autoFull && autoFull.checked) enterFullscreen();
  if (kind === 'join' && codeBox.value.trim().length !== 4) { message.textContent = 'Codes have 4 letters.'; return; }
  localStorage.setItem('snooker.name', nameBox.value.trim());
  localStorage.setItem(isLocal ? 'snooker.server.local' : 'snooker.server', serverBox.value.trim());
  localStorage.setItem('snooker.level', levelBox.value);
  for (const b of form.querySelectorAll('button')) b.disabled = true;
  message.classList.add('busy');
  message.textContent = 'Connecting…';
  const code = kind === 'join' ? codeBox.value.trim() : kind === 'private' ? 'NEW' : '';
  const level = kind === 'solo' ? soloLevel : Number(levelBox.value);
  const error = await game.Start(kind === 'join' ? 'private' : kind, nameBox.value, level, code, serverBox.value);
  if (error) ui.showMenu(error);
}
form.addEventListener('submit', e => { e.preventDefault(); start('quick'); });
const fullLink = document.getElementById('fullscreen');
const autoFull = document.getElementById('autofull');
if (canFullscreen()) {
  fullLink.addEventListener('click', e => { e.preventDefault(); toggleFullscreen(); });
  autoFull.checked = localStorage.getItem('snooker.autofull') !== 'no';
  autoFull.addEventListener('change', () => localStorage.setItem('snooker.autofull', autoFull.checked ? 'yes' : 'no'));
} else {
  fullLink.remove();
  autoFull.closest('label').remove();
}
for (const b of form.querySelectorAll('button[type=button][data-kind]')) b.addEventListener('click', () => start(b.dataset.kind));

// ---------------------------------------------------------------- input
const toView = e => [(e.clientX - offX) / scale, (e.clientY - offY) / scale];
// With the mouse captured (pointer lock) the pointer doesn't move: keep a virtual one from the movement instead.
let lockX = 0, lockY = 0;
function pointer(kind, e) {
  if (menuOpen) return;
  let [x, y] = toView(e);
  if (document.pointerLockElement === canvas) {
    lockX += (e.movementX || 0) / scale;
    lockY += (e.movementY || 0) / scale;
    [x, y] = [lockX, lockY];
  }
  game.Pointer(kind, e.pointerId, x, y, e.button, e.pointerType === 'touch', e.shiftKey);
}
canvas.addEventListener('pointerdown', e => {
  unlockAudio();
  if (!menuOpen && canFullscreen() && game.AtTable()) {
    const [x, y] = toView(e);
    const b = FULL_BUTTON;
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) { toggleFullscreen(); e.preventDefault(); return; }
  }
  if (!menuOpen && e.pointerType === 'mouse' && document.pointerLockElement !== canvas) {
    const [x, y] = toView(e);
    if (game.LockOnClick(x, y) && canvas.requestPointerLock) {
      lockX = x; lockY = y;
      const p = canvas.requestPointerLock();
      if (p && p.catch) p.catch(() => {});
    }
  }
  canvas.setPointerCapture(e.pointerId);
  pointer(0, e);
  e.preventDefault();
});
document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== canvas) game.PointerLockLost(); });
canvas.addEventListener('pointermove', e => pointer(1, e));
canvas.addEventListener('pointerup', e => pointer(2, e));
canvas.addEventListener('pointercancel', e => pointer(3, e));
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => { if (!menuOpen) { game.Wheel(e.deltaY); e.preventDefault(); } }, { passive: false });
addEventListener('keydown', e => {
  if (menuOpen) return;
  game.Key(e.key, true);
  if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault();
});
addEventListener('keyup', e => { if (!menuOpen) game.Key(e.key, false); });

// ---------------------------------------------------------------- the frame loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  game.Frame(dt);
  if (document.pointerLockElement === canvas && !game.WantsPointerLock()) document.exitPointerLock();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
