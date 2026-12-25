'use strict';
const VERSION = '1.1.0';
const $ = id => document.getElementById(id);
let st = null;                       // { groups, cur, overlap, repeat, level, trim, master, wake, vib }
let editing = false;

// ------------------------------------------------------------------ sonido
const Sound = (() => {
  let ctx, bus, out;
  const cache = new Map(), loading = new Map(), voices = new Set(); let token = 0;
  const cancelled = new Map();       // botón -> última orden anulada
  const BUDGET = 150e6;

  function init() {
    if (ctx) return ctx;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { } // iPhone: suena aunque esté en silencio, si el sistema lo permite
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    bus = ctx.createGain();
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.08;
    out = ctx.createGain(); out.gain.value = 0.82; // compensa la ganancia que agrega el compresor
    bus.connect(lim).connect(out).connect(ctx.destination);
    ctx.onstatechange = showUnlock;
    return ctx;
  }
  const running = () => !!ctx && ctx.state === 'running';

  // Decodifica (una sola vez por sonido) y conserva lo usado recientemente
  function load(id) {
    if (cache.has(id)) { const c = cache.get(id); cache.delete(id); cache.set(id, c); return Promise.resolve(c); }
    if (loading.has(id)) return loading.get(id);
    const p = (async () => {
      const a = await Core.db.audio(id); if (!a) throw new Error('Falta el audio de este botón.');
      const buf = await init().decodeAudioData(a.data.slice(0));
      const c = { buf, info: a.info, peaks: Core.peaks(buf) }; cache.set(id, c); trimCache(); return c;
    })().finally(() => loading.delete(id));
    loading.set(id, p); return p;
  }
  function trimCache() {
    const keep = new Set(st ? st.groups[st.cur].buttons.map(b => b.file) : []); let t = 0;
    const size = c => c.buf.length * c.buf.numberOfChannels * 4;
    for (const c of cache.values()) t += size(c);
    for (const [k, c] of cache) { if (t <= BUDGET) break; if (keep.has(k)) continue; cache.delete(k); t -= size(c); }
  }

  async function play(key, b, opts = {}) {
    init(); const my = ++token;
    if (!running()) { try { await ctx.resume(); } catch { } if (!running()) { showUnlock(); return; } }
    const c = cache.get(b.file) || await load(b.file);
    if ((cancelled.get(key) || 0) >= my || (cancelled.get('*') || 0) >= my) return; // se detuvo mientras cargaba
    const r = Core.range(c.buf.duration, b.start, b.end);
    if (!r) { toast('El recorte queda fuera del sonido. Corrígelo en Editar.'); return; }
    let [from, to] = r;
    if (st.trim && b.start <= 0 && c.info.onset < to - 0.01) from = c.info.onset;
    const src = ctx.createBufferSource(), g = ctx.createGain(), now = ctx.currentTime, loop = b.mode === 2 && !opts.once;
    const level = st.level ? c.info.gain : 1, v = { key, b, peaks: c.peaks, dur: c.buf.duration, src, g, level, from, to, t0: now, loop };
    src.buffer = c.buf;
    g.gain.value = b.volume / 100 * level;
    const env = ctx.createGain(); v.env = env;
    if (from > 0) { env.gain.setValueAtTime(0, now); env.gain.linearRampToValueAtTime(1, now + 0.003); }
    if (loop) { src.loop = true; src.loopStart = from; src.loopEnd = to; src.start(now, from); }
    else {
      const len = to - from, fo = Math.min(0.005, len / 4);
      env.gain.setValueAtTime(1, now + len - fo); env.gain.linearRampToValueAtTime(0, now + len);
      src.start(now, from, len);
    }
    src.connect(env).connect(g).connect(bus);
    src.onended = () => { voices.delete(v); g.disconnect(); };
    voices.add(v); tick();
  }
  function end(v, fade) {
    if (v.stopping) return; v.stopping = true;
    const t = ctx.currentTime; v.g.gain.cancelScheduledValues(t); v.g.gain.setValueAtTime(v.g.gain.value, t); v.g.gain.linearRampToValueAtTime(0, t + fade);
    try { v.src.stop(t + fade + 0.01); } catch { }
  }
  const stop = (key, fade = 0.12) => { cancelled.set(key, token); for (const v of voices) if (v.key === key) end(v, fade); };
  const stopAll = (fade = 0.12, except) => {
    if (except === undefined) cancelled.set('*', token);
    else for (const g of st.groups) for (const b of g.buttons) if (keyOf(b) !== except) cancelled.set(keyOf(b), token);
    for (const v of voices) if (v.key !== except) end(v, fade);
  };
  const playing = key => { for (const v of voices) if (v.key === key && !v.stopping) return true; return false; };
  const progress = key => {
    let p = -1; for (const v of voices) if (v.key === key && !v.stopping) { const d = v.to - v.from; p = ((ctx.currentTime - v.t0) % (v.loop ? d : Infinity)) / d; }
    return Math.min(1, p);
  };
  const volume = (key, vol) => { for (const v of voices) if (v.key === key && !v.stopping) v.g.gain.value = vol / 100 * v.level; };
  const master = v => { if (bus) bus.gain.setTargetAtTime(v / 100, ctx.currentTime, 0.01); };
  const adopt = async a => { cache.set(a.id, { buf: await init().decodeAudioData(a.data.slice(0)), info: a.info, peaks: null }); cache.get(a.id).peaks = Core.peaks(cache.get(a.id).buf); };
  return { init, load, adopt, play, stop, stopAll, playing, progress, volume, master, running, voices, get ctx() { return ctx; }, forget: id => cache.delete(id), get cached() { return cache.size; } };
})();

// Cada botón tiene una identidad propia, aunque cambie de lugar o de grupo
const keys = new WeakMap(); let nextKey = 0;
const keyOf = b => { if (!keys.has(b)) keys.set(b, 'k' + ++nextKey); return keys.get(b); };

function trigger(b) {
  if (!b.file) { toast('Este botón no tiene sonido. Toca Editar para agregarlo.'); return; }
  const key = keyOf(b), on = Sound.playing(key);
  if (st.vib && navigator.vibrate) navigator.vibrate(12);
  if (b.mode === 2 && on) { Sound.stop(key); return; }
  if (b.mode === 1 || (on && (st.repeat === 0 || !st.overlap) && st.repeat !== 2)) Sound.stop(key, 0.005);
  else if (on && st.repeat === 2) { Sound.stop(key); return; }
  if (!st.overlap) Sound.stopAll(0.06, key);
  Sound.play(key, b).catch(e => toast(e.message || 'No se pudo reproducir.'));
}

// ------------------------------------------------------------------ pantalla
function render() {
  const has = !!st; $('empty').hidden = has; $('pads').hidden = !has; document.querySelector('footer').hidden = !has; $('bEdit').hidden = !has; $('tabs').hidden = !has;
  $('screen').hidden = $('bFind').hidden = !has;
  if (!has) return;
  const g = st.groups[st.cur]; drawScreen();
  $('tabs').replaceChildren(...st.groups.map((x, i) => {
    const t = document.createElement('button'); t.textContent = x.name; t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', i === st.cur); t.onclick = () => go(i); return t;
  }));
  const sel = $('tabs').children[st.cur]; if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'center' });
  const list = g.buttons.slice(0, g.count).filter(b => b.enabled || editing);
  const cols = list.length <= 2 ? 1 : list.length <= 4 ? 2 : 3;
  $('pads').style.setProperty('--cols', cols); $('pads').style.setProperty('--rows', Math.max(1, Math.ceil(list.length / cols)));
  $('pads').replaceChildren(...list.map(b => pad(b, g.buttons.indexOf(b))));
  $('master').value = st.master;
  document.body.classList.toggle('edit', editing); $('bEdit').setAttribute('aria-pressed', editing);
}

const iconOf = (b, i) => b.icon || (b.file ? (st.emo && Core.emoji(b.name)) || String(i + 1) : '+');

// Pantalla superior: lo que suena (con su contorno y avance) o el grupo
function canvas(id) {
  const c = $(id), r = c.getBoundingClientRect(), k = window.devicePixelRatio || 1, w = Math.round(r.width * k), h = Math.round(r.height * k);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const x = c.getContext('2d'); x.clearRect(0, 0, w, h); return { x, w, h, k };
}
function drawScreen() {
  if (!st) return; let v = null; for (const q of Sound.voices) if (!q.stopping) v = q;
  const g = st.groups[st.cur], n = g.buttons.slice(0, g.count).filter(b => b.file && b.enabled).length;
  $('screen').classList.toggle('live', !!v); document.body.classList.toggle('playing', !!v);
  let p = 0, title = editing ? 'Toca un botón' : g.name, sub = editing ? 'para cambiarlo' : n === 1 ? '1 sonido' : n + ' sonidos';
  if (v) {
    const d = v.to - v.from, e = Sound.ctx.currentTime - v.t0; p = (v.loop ? e % d : Math.min(e, d));
    title = v.b.name || 'Sonando'; sub = v.loop ? 'En bucle' : 'Quedan ' + Math.max(0, d - p).toFixed(1).replace('.', ',') + ' s'; p = (v.from + p) / v.dur;
  }
  if ($('title').textContent !== title) $('title').textContent = title; if ($('sub').textContent !== sub) $('sub').textContent = sub;
  const { x, w, h, k } = canvas('wave'), N = 48, s = w / N, b = Math.max(1, s * 0.6);
  for (let i = 0; i < N; i++) {
    const a = v && v.peaks ? Math.max(v.peaks[i * 2], v.peaks[i * 2 + 1]) : 0, q = Math.max(3 * k, a * h * 0.94);
    x.fillStyle = !v ? '#4a3a14' : i / N < p ? '#ffc246' : '#7a5c1c'; x.fillRect(i * s, (h - q) / 2, b, q);
  }
}

function pad(b, i) {
  const el = document.createElement('button'), cap = document.createElement('span'), n = document.createElement('span'), face = document.createElement('span');
  el.className = 'pad' + (b.file ? '' : ' void'); cap.className = 'cap'; n.className = 'n'; el._b = b;
  face.className = 'face'; face.textContent = iconOf(b, i); cap.append(face);
  el.style.setProperty('--c', '#' + b.color); n.textContent = b.name || (b.file ? 'Botón ' + (i + 1) : 'Vacío');
  el.setAttribute('aria-label', (editing ? 'Editar ' : '') + n.textContent); el.append(cap, n);
  if (editing) { el.onclick = () => openEdit(i); return el; }
  let pid = null, touched = 0;
  el.addEventListener('pointerdown', e => {
    if (e.button || pid !== null) return; pid = e.pointerId; touched = performance.now();
    try { el.setPointerCapture(pid); } catch { } el.classList.add('down'); trigger(b);
  });
  const up = e => { if (e.pointerId !== pid) return; pid = null; el.classList.remove('down'); if (b.mode === 1) Sound.stop(keyOf(b), 0.06); };
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(t, up);
  el.onclick = () => { if (performance.now() - touched > 1000 && pid === null && !el.matches(':active')) trigger(b); }; // teclado o lector de pantalla
  el.oncontextmenu = e => e.preventDefault();
  return el;
}

let ticking = false;
function tick() {
  if (ticking) return; ticking = true;
  const f = () => {
    let any = false;
    for (const el of $('pads').children) { const p = Sound.progress(keyOf(el._b)); el.classList.toggle('on', p >= 0); if (p >= 0) { any = true; el.firstChild.style.setProperty('--p', p); } }
    drawScreen();
    if (any || Sound.voices.size) requestAnimationFrame(f); else ticking = false;
  };
  requestAnimationFrame(f);
}

function go(i) {
  if (i === st.cur) return;
  for (const b of st.groups[st.cur].buttons) if (b.mode === 2 || b.mode === 1) Sound.stop(keyOf(b)); // un bucle no queda sonando fuera de la vista
  st.cur = i; save(); render(); tick(); warm();
}

// Deja listo primero el grupo a la vista y después los vecinos
async function warm() {
  const at = st.cur, order = [at, at + 1, at - 1].map(i => st.groups[i]).filter(Boolean);
  for (const g of order) for (const b of g.buttons) { if (st.cur !== at) return; if (b.file) try { await Sound.load(b.file); } catch { } }
}

let saving = Promise.resolve();
const plain = () => JSON.parse(JSON.stringify(st));
function save(added) {
  const snap = plain(); const p = saving.then(() => Core.db.save(snap, added));
  saving = p.catch(() => { }); p.catch(() => toast('No se pudo guardar. Revisa el espacio del celular.')); return p;
}

let toastT; function toast(m) { $('toast').textContent = m; $('toast').classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), 3500); }
function showUnlock() { $('unlock').hidden = !st || Sound.running() || document.hidden; }

function ask(title, text, buttons, input) {
  return new Promise(ok => {
    const d = $('dAsk'); $('aTitle').textContent = title; $('aText').textContent = text || ''; $('aText').hidden = !text;
    const inp = $('aInput'); inp.hidden = input === undefined; inp.value = input || '';
    $('aBtns').replaceChildren(...buttons.map(([label, val, main]) => { const b = document.createElement('button'); b.textContent = label; b.value = val; if (main) b.className = 'primary'; else b.type = 'button', b.onclick = () => d.close(val); return b; }));
    d.returnValue = ''; d.onclose = () => ok({ v: d.returnValue, text: inp.value.trim() }); d.showModal(); if (input !== undefined) inp.select();
  });
}
const askName = async (t, v) => { const r = await ask(t, '', [['Cancelar', ''], ['Aceptar', 'ok', true]], v); return r.v === 'ok' && r.text ? r.text : null; };
function uniqueName(n) { let r = n, k = 2; while (st.groups.some(g => g.name.toLowerCase() === r.toLowerCase())) r = `${n} (${k++})`; return r; }

// ------------------------------------------------------------------ importar / exportar
const defaults = () => ({ groups: [], cur: 0, overlap: true, repeat: 0, level: true, trim: true, master: 100, wake: false, vib: !!navigator.vibrate, emo: true });
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

async function makeAudio(name, data) {
  const buf = await Sound.init().decodeAudioData(data.slice(0));
  if (buf.duration > 600) throw new Error('El audio dura más de 10 minutos.');
  const chs = []; for (let i = 0; i < Math.min(2, buf.numberOfChannels); i++) chs.push(buf.getChannelData(i));
  // Lo que Windows no abre (grabaciones, notas de voz) se guarda como WAV, para poder llevarlo de vuelta
  if (!/\.(mp3|wav|m4a|aac|flac)$/i.test(name)) { data = Core.wav(buf); name = name.replace(/\.[^.]*$/, '') + '.wav'; }
  return { id: newId(), name, data, info: Core.analyze(chs, buf.sampleRate) };
}

async function importPack(file, how) {
  if (file.size > 400e6) throw new Error('El archivo es demasiado grande.');
  const z = await Core.unzip(await file.arrayBuffer()), ini = await z.read('config.ini', 4e6);
  if (!ini) throw new Error('El archivo no es una botonera válida.');
  const c = Core.parseIni(new TextDecoder().decode(ini)), mine = st && st.groups.some(g => g.buttons.some(b => b.file));
  if (!how) how = !mine ? 'todo' : (await ask('Importar botonera', '¿Quieres agregar estos grupos a los que ya tienes o reemplazarlos?', [['Cancelar', ''], ['Reemplazar', 'todo'], ['Agregar', 'mas', true]])).v;
  if (!how) return null;
  if (how === 'mas' && st.groups.length + c.groups.length > Core.MAX_GROUPS) throw new Error('Se superaría el máximo de 30 grupos.');
  const added = new Map(), bad = new Set(), all = c.groups.flatMap(g => g.buttons).filter(b => b.file); let k = 0;
  for (const b of all) {
    const path = b.file; k++; b.file = '';
    if (!added.has(path) && !bad.has(path)) {
      toast(`Preparando sonidos… ${k} de ${all.length}`);
      let raw = await z.read(path, 200e6); // un ZIP dañado detiene todo; un audio ilegible solo se informa
      try { if (!raw) throw 0; added.set(path, await makeAudio(path.replace(/^.*\//, ''), raw.buffer)); } catch { bad.add(path); }
    }
    if (added.has(path)) b.file = added.get(path).id;
  }
  const next = how === 'mas' ? plain() : { ...defaults(), ...(st ? plain() : {}), groups: [], overlap: c.overlap, repeat: c.repeat }, at = next.groups.length;
  const before = st;
  Sound.stopAll();
  for (const g of c.groups) { let n = g.name, q = 2; while (next.groups.some(x => x.name.toLowerCase() === n.toLowerCase())) n = `${g.name} (${q++})`; g.name = n; next.groups.push(g); }
  next.cur = how === 'mas' ? at : c.cur;
  st = next;
  try { await save([...added.values()]); } catch (e) { st = before; render(); throw e; } // si no cupo, todo queda como estaba
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { });
  render(); warm(); showUnlock();
  return { groups: c.groups.length, sounds: added.size, bad: [...bad].map(p => p.replace(/^.*\//, '')) };
}

async function exportPack() {
  const names = new Map(), used = new Set(), entries = [];
  for (const b of st.groups.flatMap(g => g.buttons)) {
    if (!b.file || names.has(b.file)) continue;
    const a = await Core.db.audio(b.file); if (!a) continue;
    const m = /^(.*?)(\.[^.]*)?$/.exec(a.name.replace(/[\\/:*?"<>|]/g, '_')); let n = m[1] + (m[2] || ''), k = 2;
    while (used.has(n.toLowerCase())) n = `${m[1]} (${k++})${m[2] || ''}`;
    used.add(n.toLowerCase()); names.set(b.file, 'sonidos/' + n); entries.push(['sonidos/' + n, new Uint8Array(a.data)]);
  }
  entries.push(['config.ini', new TextEncoder().encode(Core.writeIni(st, b => names.get(b.file) || ''))]);
  return Core.zip(entries);
}

async function doImport(f) {
  if (!f) return;
  try {
    const r = await importPack(f); if (!r) return;
    $('dCfg').close();
    toast(`Listo: ${r.groups} grupos y ${r.sounds} sonidos.` + (r.bad.length ? ` No se pudieron leer: ${r.bad.join(', ')}.` : ''));
  } catch (e) { toast(e.message || 'No se pudo importar.'); }
}

// ------------------------------------------------------------------ editar un botón
const COLORS = ['E31212', 'F57A10', 'F5C218', '14D232', '2E7D2E', '34D6E0', '8EB6E6', '1616D6', '8A2BE2', 'F04CA0', 'E6E6EA', '1A1A1E'];
const EMOJIS = ['😂', '😱', '😮', '🤫', '👏', '🎉', '👍', '✅', '❌', '💀', '💨', '🔔', '🎄', '🎵', '🎤', '🥁', '📢', '🐱', '🔥', '❤️'];
const chip = (box, items, make, pick) => $(box).replaceChildren(...items.map(v => { const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; make(b, v); b.onclick = () => { pick(v); preview(); }; return b; }));
chip('eColors', COLORS, (b, v) => { b.style.setProperty('--c', '#' + v); b.setAttribute('aria-label', 'Color ' + v); }, v => { $('eColor').value = '#' + v; });
chip('eEmojis', EMOJIS, (b, v) => { b.textContent = v; }, v => { $('eIcon').value = $('eIcon').value === v ? '' : v; });
function preview() {
  const f = $('ePrev').firstElementChild; $('ePrev').style.setProperty('--c', $('eColor').value);
  f.textContent = iconOf({ icon: $('eIcon').value.trim(), name: $('eName').value, file: ed.b.file }, ed.i);
  for (const b of $('eColors').children) b.setAttribute('aria-pressed', '#' + b.dataset.v === $('eColor').value.toUpperCase());
  for (const b of $('eEmojis').children) b.setAttribute('aria-pressed', b.dataset.v === $('eIcon').value.trim());
}
for (const id of ['eName', 'eIcon', 'eColor']) $(id).addEventListener('input', () => preview());

// Recorte con el dedo sobre el contorno
const num = id => { const v = Number($(id).value); return Number.isFinite(v) && v > 0 ? v : 0; };
function drawTrim() {
  const { x, w, h, k } = canvas('eWave'); if (!ed || !ed.peaks || !ed.dur) return;
  const n = ed.peaks.length, s = w / n, a = num('eStart') / ed.dur, b = (num('eEnd') || ed.dur) / ed.dur;
  ed.peaks.forEach((p, i) => { const q = Math.max(2 * k, p * h * 0.86), m = (i + 0.5) / n; x.fillStyle = m >= a && m <= b ? '#ffc246' : '#4b4d58'; x.fillRect(i * s, (h - q) / 2, Math.max(1, s * 0.62), q); });
  x.fillStyle = '#fff'; for (const e of [a, b]) { const px = Math.min(w - 4 * k, Math.max(0, e * w - 2 * k)); x.fillRect(px, 0, 4 * k, h); x.beginPath(); x.arc(px + 2 * k, h / 2, 8 * k, 0, 7); x.fill(); }
}
{
  let h = null; const c = $('eWave');
  const put = e => {
    const r = c.getBoundingClientRect(), t = Core.clamp((e.clientX - r.left) / r.width, 0, 1) * ed.dur, a = num('eStart'), b = num('eEnd') || ed.dur, gap = Math.min(0.05, ed.dur / 4);
    if (h === 'a') { const v = Math.min(t, b - gap); $('eStart').value = v < ed.dur * 0.015 ? '' : v.toFixed(2); } else { const v = Math.max(t, a + gap); $('eEnd').value = v > ed.dur * 0.985 ? '' : v.toFixed(2); }
    drawTrim();
  };
  c.addEventListener('pointerdown', e => { if (!ed.dur) return; const r = c.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * ed.dur; h = Math.abs(t - num('eStart')) <= Math.abs(t - (num('eEnd') || ed.dur)) ? 'a' : 'b'; c.setPointerCapture(e.pointerId); put(e); });
  c.addEventListener('pointermove', e => { if (h) put(e); }); for (const t of ['pointerup', 'pointercancel']) c.addEventListener(t, () => { h = null; });
  for (const id of ['eStart', 'eEnd']) $(id).addEventListener('input', () => drawTrim());
}

// Grabar con el micrófono, sin el filtro de ruido que suele cortar la voz
let rec = null;
async function startRec() {
  Sound.stopAll(0.02);
  let s; try { s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); } catch { return toast('No se pudo usar el micrófono. Revisa el permiso en Android.'); }
  const parts = [], m = new MediaRecorder(s), t0 = Date.now(); rec = { m };
  rec.done = new Promise(ok => { m.ondataavailable = e => parts.push(e.data); m.onstop = () => { s.getTracks().forEach(t => t.stop()); clearInterval(rec.timer); ok(new Blob(parts)); }; });
  rec.timer = setInterval(() => { const q = (Date.now() - t0) / 1000; $('eRec').textContent = 'Parar ' + Math.floor(q) + ' s'; if (q > 180) stopRec(); }, 200);
  $('eRec').classList.add('rec'); $('eRec').textContent = 'Parar 0 s'; m.start();
}
async function stopRec() {
  if (!rec || rec.ending) return rec && rec.ending; let fin; rec.ending = new Promise(r => fin = r);
  rec.m.stop(); const blob = await rec.done; rec = null; $('eRec').classList.remove('rec'); $('eRec').textContent = 'Grabar';
  const d = new Date(), z = n => String(n).padStart(2, '0');
  try { await useAudio(await makeAudio(`Grabación ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}.${z(d.getMinutes())}.${z(d.getSeconds())}.grab`, await blob.arrayBuffer()), 'Grabación'); toast('Grabación lista. Toca Guardar para conservarla.'); }
  catch { toast('La grabación salió vacía. Inténtalo otra vez.'); }
  fin();
}
$('eRec').onclick = () => rec ? stopRec() : startRec();
async function useAudio(a, name) {
  ed.added = a; ed.b.file = a.id; $('eStart').value = $('eEnd').value = ''; if (!$('eName').value.trim()) $('eName').value = name; await Sound.adopt(a); await editInfo();
}
const closeEdit = () => rec ? toast('Primero para la grabación.') : $('dEdit').close();
$('eCancel').onclick = closeEdit; $('dEdit').addEventListener('cancel', e => { if (rec) { e.preventDefault(); closeEdit(); } });

let ed = null;
function openEdit(i) {
  const g = st.groups[st.cur], b = g.buttons[i]; ed = { i, b: { ...b }, added: null };
  $('eTitle').textContent = 'Botón ' + (i + 1); $('eName').value = b.name; $('eIcon').value = b.icon; $('eColor').value = '#' + b.color; $('eVol').value = b.volume; $('eMode').value = b.mode;
  $('eStart').value = b.start || ''; $('eEnd').value = b.end || ''; $('eLeft').disabled = i === 0; $('eRight').disabled = i >= g.count - 1;
  $('dEdit').showModal(); $('dEdit').scrollTop = 0; $('dEdit').querySelector('details').open = false; preview(); editInfo();
}
async function editInfo() {
  $('eVolOut').textContent = $('eVol').value + '%'; $('eHear').disabled = $('eClear').disabled = !ed.b.file;
  const a = ed.added && ed.added.id === ed.b.file ? ed.added : ed.b.file ? await Core.db.audio(ed.b.file) : null;
  $('eInfo').textContent = a ? `${a.name}\nDura ${a.info.dur.toFixed(1)} s.` + (st.trim && a.info.onset > 0.04 ? ` Salta ${a.info.onset.toFixed(2)} s de silencio inicial.` : '') : 'Sin audio.';
  ed.dur = a ? a.info.dur : 0; ed.peaks = null; const me = ed; drawTrim(); preview();
  if (a) try { const c = await Sound.load(ed.b.file); if (ed === me) { ed.peaks = c.peaks; drawTrim(); } } catch { }
}
function readEdit() {
  const n = id => { const v = Number($(id).value.replace(',', '.')); return Number.isFinite(v) && v > 0 ? v : 0; };
  Object.assign(ed.b, { name: $('eName').value.trim(), icon: $('eIcon').value.trim(), color: $('eColor').value.slice(1).toUpperCase(), volume: +$('eVol').value, mode: +$('eMode').value, start: n('eStart'), end: n('eEnd') });
  if (ed.b.file && !(ed.b.end > 0 && ed.b.end <= ed.b.start) && Core.range(ed.dur, ed.b.start, ed.b.end)) return true;
  if (!ed.b.file) return true;
  toast('El recorte no es válido: debe quedar dentro del sonido.'); return false;
}
async function commitEdit() {
  if (rec) await stopRec();
  if (!readEdit()) return false;
  const g = st.groups[st.cur], old = g.buttons[ed.i]; Sound.stop(keyOf(old));
  g.buttons[ed.i] = { ...ed.b, enabled: true };
  try { await save(ed.added ? [ed.added] : []); } catch { g.buttons[ed.i] = old; return false; }
  return true;
}
$('eVol').oninput = () => { $('eVolOut').textContent = $('eVol').value + '%'; Sound.volume('prueba', +$('eVol').value); };
$('eSave').onclick = async () => { if (await commitEdit()) { $('dEdit').close(); render(); warm(); } };
$('eHear').onclick = async () => {
  if (!readEdit()) return; Sound.stopAll(0.02);
  if (ed.added && ed.added.id === ed.b.file) await Sound.adopt(ed.added); // audio nuevo: se escucha sin guardarlo todavía
  Sound.play('prueba', ed.b, { once: true }).catch(e => toast(e.message));
};
$('eClear').onclick = () => { ed.b.file = ''; $('eStart').value = $('eEnd').value = ''; editInfo(); };
$('eFile').onclick = () => $('fAudio').click();
$('fAudio').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    if (f.size > 100e6) throw new Error('El audio es demasiado grande.');
    await useAudio(await makeAudio(f.name, await f.arrayBuffer()), Core.niceName(f.name));
  } catch (x) { toast(x.message && /10 minutos|grande/.test(x.message) ? x.message : 'El celular no pudo leer ese audio.'); }
};
const move = d => async () => {
  if (!(await commitEdit())) return; const b = st.groups[st.cur].buttons, i = ed.i, j = i + d;
  const a = b[i], c = b[j]; [a.hkmods, a.hkvk, c.hkmods, c.hkvk] = [c.hkmods, c.hkvk, a.hkmods, a.hkvk]; b[i] = c; b[j] = a; // el atajo de Windows se queda en su lugar
  save(); $('dEdit').close(); render();
};
$('eLeft').onclick = move(-1); $('eRight').onclick = move(1);
$('dEdit').onclose = () => Sound.stop('prueba');

// ------------------------------------------------------------------ ajustes
async function openCfg() {
  const has = !!st; for (const id of ['bExport', 'gNew', 'gRen', 'gDel', 'gCount', 'oOver', 'oRep', 'oLevel', 'oTrim', 'oWake', 'oVib', 'oEmo']) $(id).disabled = !has;
  if (has) {
    $('gCount').replaceChildren(...Array.from({ length: Core.MAX }, (_, i) => new Option(i + 1, i + 1))); $('gCount').value = st.groups[st.cur].count; $('gDel').disabled = st.groups.length < 2;
    $('oOver').checked = st.overlap; $('oRep').value = st.repeat; $('oLevel').checked = st.level; $('oTrim').checked = st.trim; $('oWake').checked = st.wake; $('oVib').checked = st.vib; $('oEmo').checked = st.emo;
    $('oWake').disabled = !('wakeLock' in navigator); $('oVib').disabled = !navigator.vibrate;
  }
  $('dCfg').showModal(); info();
}
async function info() {
  const l = ['Versión ' + VERSION, navigator.serviceWorker && navigator.serviceWorker.controller ? 'Lista para usar sin internet.' : 'Todavía no está lista para usar sin internet.'];
  try { l.push(await navigator.storage.persisted() ? 'Sonidos protegidos contra la limpieza automática.' : 'El celular podría borrar los sonidos si le falta espacio. Guarda una copia con Exportar.'); } catch { }
  const c = Sound.ctx; if (c) l.push(`Retraso informado por el celular: ${Math.round(((c.baseLatency || 0) + (c.outputLatency || 0)) * 1000)} ms.`);
  $('info').textContent = l.join('\n');
}
const opt = (id, k, f = e => e.checked) => $(id).onchange = e => { st[k] = f(e.target); save(); if (k === 'wake') wake(); if (k === 'emo') render(); };
opt('oOver', 'overlap'); opt('oRep', 'repeat', e => +e.value); opt('oLevel', 'level'); opt('oTrim', 'trim'); opt('oWake', 'wake'); opt('oVib', 'vib'); opt('oEmo', 'emo');
$('gCount').onchange = e => { const g = st.groups[st.cur]; g.count = +e.target.value; g.buttons.slice(g.count).forEach(b => Sound.stop(keyOf(b))); save(); render(); };
$('gNew').onclick = async () => { if (st.groups.length >= Core.MAX_GROUPS) return toast('Ya tienes 30 grupos.'); const n = await askName('Nuevo grupo', ''); if (n) { st.groups.push(Core.newGroup(uniqueName(n))); $('dCfg').close(); go(st.groups.length - 1); } };
$('gRen').onclick = async () => { const g = st.groups[st.cur], n = await askName('Renombrar grupo', g.name); if (n && n !== g.name) { g.name = ''; g.name = uniqueName(n); save(); render(); } };
$('gDel').onclick = async () => {
  const g = st.groups[st.cur], r = await ask('Eliminar grupo', `Se borrarán de este celular "${g.name}" y sus sonidos. Los del computador no cambian.`, [['Cancelar', ''], ['Eliminar', 'ok', true]]);
  if (r.v !== 'ok') return; g.buttons.forEach(b => Sound.stop(keyOf(b))); st.groups.splice(st.cur, 1); st.cur = Math.min(st.cur, st.groups.length - 1); save(); $('dCfg').close(); render(); warm();
};
$('bExport').onclick = async () => {
  try {
    const f = new File([await exportPack()], 'Mi botonera.botonera', { type: 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch { toast('No se pudo exportar.'); }
};
$('bImport').onclick = $('bImport0').onclick = () => { Sound.init().resume().catch(() => { }); $('fPack').click(); };
$('fPack').onchange = e => { const f = e.target.files[0]; e.target.value = ''; doImport(f); };
$('bBlank').onclick = () => { Sound.init().resume().catch(() => { }); st = { ...defaults(), groups: [Core.newGroup('Principal')] }; editing = true; save(); render(); };
$('bCfg').onclick = openCfg; $('cClose').onclick = () => $('dCfg').close();
$('bEdit').onclick = () => { editing = !editing; if (editing) Sound.stopAll(); render(); };
$('bStop').addEventListener('pointerdown', () => Sound.stopAll()); $('bStop').onclick = () => Sound.stopAll();
$('master').oninput = e => { st.master = +e.target.value; Sound.master(st.master); }; $('master').onchange = () => save();
// ------------------------------------------------------------------ buscar, instalar, recibir desde otras aplicaciones
function find() {
  const w = Core.fold($('fText').value).split(/\s+/).filter(Boolean), out = [];
  st.groups.forEach(g => g.buttons.slice(0, g.count).forEach((b, i) => {
    if (!b.file || !b.enabled || !w.every(x => Core.fold(b.name + ' ' + g.name).includes(x))) return;
    const r = document.createElement('button'), e = document.createElement('span'), t = document.createElement('span'), s = document.createElement('small');
    r.className = 'hit'; e.className = 'dot'; e.style.setProperty('--c', '#' + b.color); e.textContent = iconOf(b, i); t.textContent = b.name || 'Botón ' + (i + 1); s.textContent = g.name; t.append(s); r.append(e, t); r.onclick = () => trigger(b); out.push(r);
  }));
  if (!out.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'No hay sonidos con ese nombre.'; out.push(p); }
  $('fList').replaceChildren(...out);
}
$('bFind').onclick = () => { $('fText').value = ''; find(); $('dFind').showModal(); }; $('fText').oninput = find; $('fClose').onclick = () => $('dFind').close();

let inst = null;
const showInst = () => { $('bInst').hidden = $('bInst0').hidden = !inst; };
addEventListener('beforeinstallprompt', e => { e.preventDefault(); inst = e; showInst(); }); addEventListener('appinstalled', () => { inst = null; showInst(); toast('Instalada. Ábrela desde su ícono.'); });
$('bInst').onclick = $('bInst0').onclick = async () => { const i = inst; inst = null; showInst(); if (i) await i.prompt(); };

async function receive() {
  if (!new URLSearchParams(location.search).has('compartido')) return;
  history.replaceState(null, '', './'); const c = await caches.open('compartido');
  for (const q of await c.keys()) {
    const r = await c.match(q); await c.delete(q); const f = new File([await r.blob()], decodeURIComponent(r.headers.get('X-Nombre') || 'audio'));
    if (/\.(botonera|zip)$/i.test(f.name)) { await doImport(f); continue; }
    if (!st) st = { ...defaults(), groups: [Core.newGroup('Principal')] };
    const order = [st.cur, ...st.groups.keys()]; let gi = order.find(i => st.groups[i].buttons.slice(0, st.groups[i].count).some(b => !b.file));
    try {
      const a = await makeAudio(f.name, await f.arrayBuffer());
      if (gi === undefined) { if (st.groups.length >= Core.MAX_GROUPS) throw new Error('No quedan botones libres.'); st.groups.push(Core.newGroup(uniqueName('Recibidos'))); gi = st.groups.length - 1; }
      const g = st.groups[gi], i = g.buttons.findIndex(b => !b.file); Object.assign(g.buttons[i], { file: a.id, name: Core.niceName(f.name), start: 0, end: 0, enabled: true }); st.cur = gi;
      await save([a]); render(); toast(`Agregado a ${g.name}, botón ${i + 1}.`);
    } catch (e) { toast(/libres|10 minutos/.test(e.message) ? e.message : 'No se pudo leer ese audio.'); }
  }
}

$('bUnlock').onclick = async () => { try { await Sound.init().resume(); } catch { } Sound.master(st.master); showUnlock(); warm(); };

// ------------------------------------------------------------------ pantalla encendida, volver del bloqueo
let lock = null;
async function wake() { try { if (st && st.wake && !document.hidden) lock = await navigator.wakeLock.request('screen'); else if (lock) { await lock.release(); lock = null; } } catch { } }
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { if (st) for (const b of st.groups[st.cur].buttons) if (b.mode === 1) Sound.stop(keyOf(b)); return; }
  wake(); if (Sound.ctx && !Sound.running()) { try { await Promise.race([Sound.ctx.resume(), new Promise(r => setTimeout(r, 400))]); } catch { } } showUnlock();
});

(async () => {
  try { const s = await Core.db.state(); if (s) st = { ...defaults(), ...s }; } catch { toast('El navegador no permite guardar datos (¿modo privado?).'); }
  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => { });
  addEventListener('resize', () => { drawScreen(); if ($('dEdit').open) drawTrim(); });
  render(); try { await receive(); } catch { } if (st) { Sound.init(); Sound.master(st.master); warm(); wake(); } showUnlock();
})();
