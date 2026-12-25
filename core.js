// Formato .botonera (ZIP + config.ini), medición de sonoridad y almacenamiento. Sin interfaz.
'use strict';
const Core = (() => {
  const MAX = 9, MAX_GROUPS = 30;
  const COLORS = ['8EB6E6', 'E31212', '1A1A1E', '14D232', '34D6E0', '1616D6', '2E7D2E', 'F5C218', 'F57A10'];
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const int = (s, d) => /^\s*-?\d+\s*$/.test(s) ? parseInt(s, 10) : d;
  const sec = s => { const v = Number(s); return Number.isFinite(v) && v > 0 && v <= 36000 ? v : 0; };

  const newButton = i => ({ enabled: true, name: '', file: '', icon: '', color: COLORS[i], volume: 100, mode: 0, start: 0, end: 0, hkmods: 6, hkvk: 49 + i });
  const newGroup = (name, count = MAX) => ({ name, count, buttons: Array.from({ length: MAX }, (_, i) => newButton(i)) });

  // ---- config.ini
  function parseIni(text) {
    text = text.replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/), fm = /^format=(\d+)/m.exec(text);
    if (fm && +fm[1] > 2) throw new Error('Este archivo es de una versión más nueva. Actualiza la aplicación del celular.');
    if (fm && !text.trimEnd().endsWith('; fin')) throw new Error('El archivo está incompleto. Vuelve a exportarlo.');
    if (!/^(g\d+\.)?b1\./m.test(text)) throw new Error('El archivo no contiene botones.');
    const out = { groups: [newGroup('Principal', 7)], cur: 0, overlap: true, repeat: 0 };
    for (const line of lines) {
      const eq = line.indexOf('='); if (eq <= 0) continue;
      let k = line.slice(0, eq).trim().toLowerCase(); const v = line.slice(eq + 1);
      let g = out.groups[0], m = /^g(\d+)\.(.+)$/.exec(k);
      if (m) {
        const n = +m[1]; if (n < 1 || n > MAX_GROUPS) continue;
        while (out.groups.length < n) out.groups.push(newGroup('Grupo ' + (out.groups.length + 1)));
        g = out.groups[n - 1]; k = m[2];
        if (k === 'name') { if (v.trim()) g.name = v.trim(); continue; }
      }
      if (k === 'count') { g.count = clamp(int(v, MAX), 1, MAX); continue; }
      if ((m = /^b([1-9])\.(\w+)$/.exec(k))) {
        const b = g.buttons[m[1] - 1];
        switch (m[2]) {
          case 'enabled': b.enabled = v === '1'; break;
          case 'name': b.name = v; break;
          case 'file': b.file = v.trim().replace(/\\/g, '/'); break;
          case 'icon': b.icon = v; break;
          case 'color': if (/^[0-9a-f]{6}$/i.test(v)) b.color = v.toUpperCase(); break;
          case 'volume': b.volume = clamp(int(v, 100), 0, 100); break;
          case 'mode': b.mode = clamp(int(v, 0), 0, 2); break;
          case 'start': b.start = sec(v); break;
          case 'end': b.end = sec(v); break;
          case 'hkmods': b.hkmods = clamp(int(v, 6), 0, 15); break;
          case 'hkvk': b.hkvk = clamp(int(v, 0), 0, 255); break;
        }
      } else if (k === 'current') out.cur = int(v, 1) - 1;
      else if (k === 'overlap') out.overlap = v === '1';
      else if (k === 'repeat') out.repeat = clamp(int(v, 0), 0, 2);
    }
    out.cur = clamp(out.cur, 0, out.groups.length - 1);
    return out;
  }

  function writeIni(st, fileOf) {
    const one = s => String(s || '').replace(/[\r\n]+/g, ' '), num = n => String(Math.round(n * 1000) / 1000);
    const o = ['; Botonera de Sonidos - configuración', 'format=2', 'current=' + (st.cur + 1), 'overlap=' + (st.overlap ? 1 : 0), 'repeat=' + st.repeat];
    st.groups.forEach((g, n) => {
      o.push(`g${n + 1}.name=${one(g.name)}`, `g${n + 1}.count=${g.count}`);
      g.buttons.forEach((b, i) => {
        const p = `g${n + 1}.b${i + 1}.`;
        o.push(p + 'enabled=' + (b.enabled ? 1 : 0), p + 'name=' + one(b.name), p + 'file=' + fileOf(b), p + 'icon=' + one(b.icon), p + 'color=' + b.color, p + 'volume=' + b.volume,
          p + 'mode=' + b.mode, p + 'start=' + num(b.start), p + 'end=' + num(b.end), p + 'hkmods=' + b.hkmods, p + 'hkvk=' + b.hkvk);
      });
    });
    return o.join('\r\n') + '\r\n; fin\r\n';
  }

  // ---- ZIP
  async function unzip(buf) {
    const d = new DataView(buf), u8 = new Uint8Array(buf); let e = -1;
    for (let i = buf.byteLength - 22; i >= 0 && i >= buf.byteLength - 65557; i--) if (d.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('El archivo no es una botonera válida.');
    const n = d.getUint16(e + 10, true); let p = d.getUint32(e + 16, true);
    if (n > 1000) throw new Error('El archivo tiene demasiados elementos.');
    const files = new Map(), td = new TextDecoder();
    for (let k = 0; k < n; k++) {
      if (d.getUint32(p, true) !== 0x02014b50) throw new Error('El archivo está dañado.');
      const method = d.getUint16(p + 10, true), csize = d.getUint32(p + 20, true), size = d.getUint32(p + 24, true);
      const nl = d.getUint16(p + 28, true), xl = d.getUint16(p + 30, true), cl = d.getUint16(p + 32, true), off = d.getUint32(p + 42, true);
      files.set(td.decode(u8.subarray(p + 46, p + 46 + nl)).replace(/\\/g, '/'), { method, csize, size, off });
      p += 46 + nl + xl + cl;
    }
    let total = 0;
    return {
      has: name => files.has(name),
      async read(name, max) {
        const f = files.get(name); if (!f) return null;
        const at = f.off + 30 + d.getUint16(f.off + 26, true) + d.getUint16(f.off + 28, true);
        const raw = u8.subarray(at, at + f.csize), chunks = []; let len = 0;
        const add = c => { len += c.length; total += c.length; if (len > max || total > 400e6) throw new Error('El archivo contiene datos demasiado grandes.'); chunks.push(c); };
        if (f.method === 0) add(raw.slice());
        else if (f.method === 8) {
          if (typeof DecompressionStream === 'undefined') throw new Error('Este navegador es muy antiguo para abrir el archivo. Actualízalo.');
          const r = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
          const next = () => r.read().catch(() => { throw new Error('El archivo está dañado. Vuelve a exportarlo.'); });
          for (let c; !(c = await next()).done;) add(c.value);
        } else throw new Error('Compresión no compatible.');
        if (len !== f.size) throw new Error('El archivo está dañado.');
        const out = new Uint8Array(len); let q = 0; for (const c of chunks) { out.set(c, q); q += c.length; }
        return out;
      }
    };
  }

  const crcT = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
  const crc = u => { let c = ~0; for (let i = 0; i < u.length; i++) c = crcT[(c ^ u[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
  function zip(entries) {
    const te = new TextEncoder(), parts = [], dir = []; let off = 0;
    for (const [name, data] of entries) {
      const nm = te.encode(name), c = crc(data), h = new DataView(new ArrayBuffer(30)), k = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x800, true); h.setUint16(12, 0x21, true);
      h.setUint32(14, c, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true);
      k.setUint32(0, 0x02014b50, true); k.setUint16(4, 20, true); k.setUint16(6, 20, true); k.setUint16(8, 0x800, true); k.setUint16(14, 0x21, true);
      k.setUint32(16, c, true); k.setUint32(20, data.length, true); k.setUint32(24, data.length, true); k.setUint16(28, nm.length, true); k.setUint32(42, off, true);
      parts.push(h.buffer, nm, data); dir.push(k.buffer, nm); off += 30 + nm.length + data.length;
    }
    const size = dir.reduce((s, x) => s + x.byteLength, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
    return new Blob([...parts, ...dir, e.buffer], { type: 'application/octet-stream' });
  }

  // ---- sonoridad (ITU-R BS.1770) y silencio inicial: mismos criterios que en Windows
  function analyze(chs, rate) {
    const n = chs[0].length; let s = 0;
    const quiet = i => { for (const c of chs) if (Math.abs(c[i]) >= 0.00316) return false; return true; };
    while (s < n && quiet(s)) s++;
    const onset = s >= n ? 0 : Math.max(0, s / rate - 0.01);
    let K = Math.tan(Math.PI * 1681.974450955533 / rate), Q = 0.7071752369554196; const Vh = 10 ** (3.999843853973347 / 20), Vb = Vh ** 0.4996667741545416;
    let a0 = 1 + K / Q + K * K; const b0 = (Vh + Vb * K / Q + K * K) / a0, b1 = 2 * (K * K - Vh) / a0, b2 = (Vh - Vb * K / Q + K * K) / a0, a1 = 2 * (K * K - 1) / a0, a2 = (1 - K / Q + K * K) / a0;
    K = Math.tan(Math.PI * 38.13547087602444 / rate); Q = 0.5003270373238773; a0 = 1 + K / Q + K * K; const c1 = 2 * (K * K - 1) / a0, c2 = (1 - K / Q + K * K) / a0;
    const hop = Math.round(rate / 10), e = new Float64Array(Math.floor(n / hop) + 1); let peak = 0;
    for (const c of chs.length === 1 ? [chs[0], chs[0]] : chs.slice(0, 2)) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
      for (let i = 0; i < n; i++) {
        const x = c[i], ab = Math.abs(x); if (ab > peak) peak = ab;
        const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2, z = y - 2 * y1 + y2 - c1 * z1 - c2 * z2;
        x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z; e[Math.floor(i / hop)] += z * z;
      }
    }
    const full = Math.floor(n / hop), bl = [];
    if (full < 4) bl.push(e.reduce((a, b) => a + b, 0) / (hop * 4)); else for (let i = 0; i + 4 <= full; i++) bl.push((e[i] + e[i + 1] + e[i + 2] + e[i + 3]) / (hop * 4));
    const db = p => -0.691 + 10 * Math.log10(Math.max(p, 1e-12)), mean = a => a.reduce((x, y) => x + y, 0) / a.length;
    let loud = -99;
    if (n < rate) loud = db(Math.max(...bl)); else { let g = bl.filter(v => db(v) > -70); if (g.length) { const th = db(mean(g)) - 10; g = g.filter(v => db(v) > th); loud = g.length ? db(mean(g)) : -99; } }
    let gain = 0;
    if (loud > -70) { gain = -16 - loud; if (gain > 0) gain = Math.min(gain, 12, Math.max(0, -1 - 20 * Math.log10(Math.max(peak, 1e-6)))); }
    return { onset, loud, gain: 10 ** (gain / 20), dur: n / rate };
  }

  // Contorno del sonido para dibujarlo (n barras de 0 a 1)
  function peaks(buf, n = 96) {
    const c = buf.getChannelData(0), step = c.length / n, out = new Array(n); let top = 0.02;
    for (let i = 0; i < n; i++) { let m = 0; const e = Math.floor((i + 1) * step), inc = Math.max(1, Math.floor(step / 400)); for (let j = Math.floor(i * step); j < e; j += inc) { const v = Math.abs(c[j]); if (v > m) m = v; } out[i] = m; if (m > top) top = m; }
    return out.map(v => v / top);
  }

  // AudioBuffer -> WAV mono de 16 bits (formato que también abre Windows)
  function wav(buf) {
    const n = buf.length, k = buf.numberOfChannels, ch = Array.from({ length: k }, (_, i) => buf.getChannelData(i)), d = new DataView(new ArrayBuffer(44 + n * 2));
    const s = (o, t) => { for (let i = 0; i < 4; i++) d.setUint8(o + i, t.charCodeAt(i)); };
    s(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, buf.sampleRate, true); d.setUint32(28, buf.sampleRate * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); s(36, 'data'); d.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { let v = 0; for (const c of ch) v += c[i]; d.setInt16(44 + i * 2, Math.round(clamp(v / k, -1, 1) * 32767), true); }
    return d.buffer;
  }

  const fold = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const EMO = [['faaah|grito|scream', '😱'], ['equivoc|oops|ups', '😬'], ['creer|sorpresa|wow', '😮'], ['no creo|duda', '🙄'], ['grillo|silencio', '🦗'], ['callate|shh', '🤫'], ['cheer|fiesta|celebra', '🎉'], ['aplauso|clap', '👏'],
    ['mataron|muert|dead', '💀'], ['brigido|miedo', '😳'], ['fart|pedo|peo', '💨'], ['hallelujah|aleluya', '😇'], ['mariah|cancion|cant', '🎤'], ['foquito|luces', '💡'], ['burrito', '🐴'], ['india', '🪔'], ['brazil|brasil', '🦜'], ['arcangel', '👼'], ['navidad|christmas', '🎄'], ['jingle|campana|bell', '🔔'],
    ['gato|cat|miau', '🐱'], ['perro|dog', '🐶'], ['risa|riendo|laugh|jaja', '😂'], ['ordinario', '🤨'], ['muy bien|bravo|excelente', '👍'], ['acierto|correct|ding', '✅'], ['error|buzzer|incorrect', '❌'], ['wtf|real', '🤯'], ['bocina|horn', '📢'], ['redoble|tambor|drum', '🥁'], ['trompeta', '🎺'], ['suspenso|terror', '👻'], ['grabacion|voz', '🎙️'], ['musica|remix|song', '🎵']]
    .map(([r, e]) => [new RegExp('\\b(' + r + ')'), e]);
  const emoji = name => { const s = fold(name || ''); for (const [r, e] of EMO) if (r.test(s)) return e; return ''; };

  // Recorte en segundos -> [desde, hasta], o null si queda fuera del sonido
  function range(dur, start, end) {
    const a = Math.max(0, start), b = end > 0 ? Math.min(end, dur) : dur;
    return Number.isFinite(a) && Number.isFinite(b) && b - a > 0.002 ? [a, b] : null;
  }

  // ---- IndexedDB
  let dbp;
  const open = () => dbp || (dbp = new Promise((ok, no) => {
    const r = indexedDB.open('botonera', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('audio'); };
    r.onsuccess = () => ok(r.result); r.onerror = () => { dbp = null; no(r.error); };
  }));
  async function tx(stores, mode, fn) {
    const db = await open();
    return new Promise((ok, no) => {
      const t = db.transaction(stores, mode); let r;
      t.oncomplete = () => ok(r && 'result' in r ? r.result : undefined); t.onabort = t.onerror = () => no(t.error || new Error('No se pudo guardar.'));
      r = fn(t);
    });
  }
  const db = {
    state: () => tx(['kv'], 'readonly', t => t.objectStore('kv').get('state')),
    audio: id => tx(['audio'], 'readonly', t => t.objectStore('audio').get(id)),
    // Todo junto o nada: estado, audios nuevos y limpieza de los que ya nadie usa
    save: (state, added = []) => tx(['kv', 'audio'], 'readwrite', t => {
      const au = t.objectStore('audio'); t.objectStore('kv').put(state, 'state');
      for (const a of added) au.put(a, a.id);
      const used = new Set(state.groups.flatMap(g => g.buttons.map(b => b.file)).filter(Boolean));
      au.getAllKeys().onsuccess = ev => { for (const k of ev.target.result) if (!used.has(k)) au.delete(k); };
    })
  };

  // "callate-ctm_ueBxiYZ.mp3" -> "Callate ctm"
  function niceName(f) {
    const raw = f.replace(/^.*\//, '').replace(/\.[^.]+$/, ''); let s = raw.replace(/\s*\(\d+\)$/, '');
    const m = /^(.+)_([A-Za-z0-9]{7})$/.exec(s); if (m && /[A-Z0-9]/.test(m[2])) s = m[1];
    s = s.replace(/[-_ ]mp3$/i, ''); if (!s.includes(' ')) s = s.replace(/[-_]/g, ' ');
    s = s.replace(/\s+/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1) : raw;
  }

  return { MAX, MAX_GROUPS, newGroup, newButton, parseIni, writeIni, unzip, zip, analyze, range, db, niceName, clamp, peaks, wav, fold, emoji };
})();
