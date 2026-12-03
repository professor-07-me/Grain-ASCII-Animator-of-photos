(() => {
'use strict';
const $ = s => document.querySelector(s);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/* ---------- Settings ---------- */
const SLIDERS = [
  ['density', 'Particle density', 40, 220, ''],
  ['size', 'Particle size', 30, 200, '%'],
  ['brightness', 'Brightness', -50, 50, ''],
  ['contrast', 'Contrast', -50, 100, ''],
  ['ascii', 'ASCII character density', 3, 10, ''],
  ['speed', 'Animation speed', 20, 250, '%'],
  ['zoom', 'Zoom intensity', 0, 100, '%']
];
const SELECTS = [
  ['style', 'Render style', [['hybrid', 'Particles + ASCII'], ['dots', 'Particles only'], ['ascii', 'ASCII only']]],
  ['mode', 'Color mode', [['bw', 'Black & white'], ['gray', 'Grayscale']]]
];
const DEF = { density: 130, size: 100, brightness: 0, contrast: 25, ascii: 7, speed: 100, zoom: 40, style: 'hybrid', mode: 'bw', bg: '#050505' };
let S = { ...DEF };

const INTRO = 5;
const RAMP = ' .:-=+*#%@';
const MAX_SIDE = 1400, MIN_SIDE = 900;

/* ---------- Water ripple constants ---------- */
const RIPPLE_RES   = 200;    // finer grid = smoother
const RIPPLE_DAMP  = 0.958;  // 0.985 → 0.958  (~65% shorter duration)
const RIPPLE_CLICK = 4.0;    // a bit stronger since diameter is bigger
const RIPPLE_DRAG  = 1.0;
const RIPPLE_MAX   = 8;
const RIPPLE_RAD   = 6;      // click radius in grid cells  (was 4)

/* ---------- Elements ---------- */
const canvas = $('#view'), ctx = canvas.getContext('2d');
const srcC = document.createElement('canvas'), srcX = srcC.getContext('2d', { willReadFrequently: true });
const smC = document.createElement('canvas'), smX = smC.getContext('2d', { willReadFrequently: true });
const frame = $('#frame'), drop = $('#drop'), stage = $('#stage'), fileIn = $('#file');
const origImg = $('#orig'), divider = $('#divider');
const ui = {};

/* ---------- Build controls ---------- */
const controls = $('#controls');
SLIDERS.forEach(([k, label, min, max, unit]) => {
  const d = document.createElement('div'); d.className = 'ctl';
  d.innerHTML = `<label for="c_${k}">${label}<output id="o_${k}"></output></label><input type="range" id="c_${k}" min="${min}" max="${max}" step="1">`;
  controls.appendChild(d);
  const inp = d.querySelector('input'); ui[k] = inp; inp._unit = unit;
  inp.addEventListener('input', () => { S[k] = +inp.value; sync(); rebuild(); });
});
SELECTS.forEach(([k, label, opts]) => {
  const d = document.createElement('div'); d.className = 'ctl';
  d.innerHTML = `<label for="c_${k}">${label}</label><select id="c_${k}">${opts.map(o => `<option value="${o[0]}">${o[1]}</option>`).join('')}</select>`;
  controls.appendChild(d);
  const sel = d.querySelector('select'); ui[k] = sel;
  sel.addEventListener('change', () => { S[k] = sel.value; rebuild(); });
});
{
  const d = document.createElement('div'); d.className = 'ctl';
  d.innerHTML = `<label for="c_bg">Background color</label><input type="color" id="c_bg">`;
  controls.appendChild(d);
  ui.bg = d.querySelector('input');
  ui.bg.addEventListener('input', () => { S.bg = ui.bg.value; rebuild(); });
}
function sync() {
  SLIDERS.forEach(([k, , , , u]) => {
    ui[k].value = S[k];
    $('#o_' + k).textContent = (k === 'brightness' || k === 'contrast') && S[k] > 0 ? '+' + S[k] : S[k] + u;
  });
  SELECTS.forEach(([k]) => ui[k].value = S[k]);
  ui.bg.value = S.bg;
}
sync();

/* ---------- Image loading ---------- */
let hasImg = false, W = 0, H = 0, curURL = null;

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 3200);
}

function loadFile(file) {
  if (!file) return;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { toast('Unsupported file. Please choose a JPG, PNG or WEBP image.'); return; }
  const url = URL.createObjectURL(file), img = new Image();
  img.onload = () => {
    const nw = img.naturalWidth, nh = img.naturalHeight;
    let k = Math.min(1, MAX_SIDE / Math.max(nw, nh));
    if (Math.max(nw, nh) * k < MIN_SIDE) k = MIN_SIDE / Math.max(nw, nh);
    W = Math.round(nw * k); H = Math.round(nh * k);
    srcC.width = canvas.width = W; srcC.height = canvas.height = H;
    srcX.imageSmoothingQuality = 'high';
    srcX.drawImage(img, 0, 0, W, H);
    if (curURL) URL.revokeObjectURL(curURL);
    curURL = url;
    $('#thumb').src = url; origImg.src = url;
    $('#meta').textContent = `${nw} × ${nh}px`;
    $('#origCard').hidden = false; drop.hidden = true; frame.hidden = false;
    ['replayBtn', 'compareBtn', 'pngBtn', 'videoBtn'].forEach(id => $('#' + id).disabled = false);
    hasImg = true;
    initRipple();
    rebuild();
    restart();
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('That image could not be read. Try another file.'); };
  img.src = url;
}

/* ---------- Ripple state ---------- */
let RW = 0, RH = 0, rA = null, rB = null, gxA = null, gyA = null;
let rippleActive = false, rippleAcc = 0, rippleDisp = 180;

function initRipple() {
  RW = RIPPLE_RES;
  RH = Math.min(320, Math.max(2, Math.round(RIPPLE_RES * H / W)));
  rA = new Float32Array(RW * RH);
  rB = new Float32Array(RW * RH);
  gxA = new Float32Array(RW * RH);
  gyA = new Float32Array(RW * RH);
  rippleActive = false;
  rippleAcc = 0;
  rippleDisp = Math.min(W, H) * 0.2;
}

function stepRipple() {
  if (!rA) return;
  let maxAbs = 0;
  for (let y = 1; y < RH - 1; y++) {
    const row = y * RW;
    for (let x = 1; x < RW - 1; x++) {
      const i = row + x;
      let v = (rA[i - 1] + rA[i + 1] + rA[i - RW] + rA[i + RW]) * 0.5 - rB[i];
      v *= RIPPLE_DAMP;
      rB[i] = v;
      const av = v < 0 ? -v : v;
      if (av > maxAbs) maxAbs = av;
    }
  }
  for (let x = 0; x < RW; x++) { rB[x] = 0; rB[(RH - 1) * RW + x] = 0; }
  for (let y = 0; y < RH; y++) { rB[y * RW] = 0; rB[y * RW + RW - 1] = 0; }
  const tmp = rA; rA = rB; rB = tmp;

  /* gradient field – computed once per step for smooth bilinear sampling */
  for (let y = 1; y < RH - 1; y++) {
    const row = y * RW;
    for (let x = 1; x < RW - 1; x++) {
      const i = row + x;
      gxA[i] = (rA[i + 1] - rA[i - 1]) * 0.5;
      gyA[i] = (rA[i + RW] - rA[i - RW]) * 0.5;
    }
  }
  rippleActive = maxAbs > 0.002;
}

function bilinearSample(arr, x, y) {
  const x0 = x | 0, y0 = y | 0;
  const fx = x - x0, fy = y - y0;
  const x1 = x0 + 1, y1 = y0 + 1;
  if (x0 < 1 || y0 < 1 || x1 > RW - 1 || y1 > RH - 1) return 0;
  const i00 = y0 * RW + x0, i10 = i00 + 1, i01 = i00 + RW, i11 = i01 + 1;
  const v00 = arr[i00], v10 = arr[i10], v01 = arr[i01], v11 = arr[i11];
  return (v00 + (v10 - v00) * fx) * (1 - fy) + (v01 + (v11 - v01) * fx) * fy;
}

function addRippleRect(rect, clientX, clientY, strength) {
  if (!rA || rect.width === 0 || rect.height === 0) return;
  const px = (clientX - rect.left) / rect.width * W;
  const py = (clientY - rect.top) / rect.height * H;
  const cx = px / W * RW;
  const cy = py / H * RH;
  const radius = RIPPLE_RAD;
  const r2 = radius * radius;
  const gx0 = Math.round(cx), gy0 = Math.round(cy);
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;
      const x = gx0 + dx, y = gy0 + dy;
      if (x < 1 || y < 1 || x >= RW - 1 || y >= RH - 1) continue;
      const fall = 1 - Math.sqrt(d2) / radius;
      const idx = y * RW + x;
      let v = rA[idx] - strength * fall * fall;
      if (v < -RIPPLE_MAX) v = -RIPPLE_MAX;
      else if (v > RIPPLE_MAX) v = RIPPLE_MAX;
      rA[idx] = v;
    }
  }
  rippleActive = true;
}

function addRipple(clientX, clientY, strength) {
  addRippleRect(canvas.getBoundingClientRect(), clientX, clientY, strength);
}

/* ---------- Particle field ---------- */
let M = 0, cell = 8, PXb, PYb, INT, DL, PH, LV, CI, groups = [], chars = [], PX, PY, PE, bgDark = true, levels = 1;

function rebuild() {
  if (!hasImg) return;
  const cols = S.density, rows = Math.max(1, Math.floor(H / (W / cols)));
  cell = W / cols;
  smC.width = cols; smC.height = rows;
  smX.imageSmoothingQuality = 'high';
  smX.drawImage(srcC, 0, 0, cols, rows);
  const d = smX.getImageData(0, 0, cols, rows).data, n = cols * rows;
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;

  const sh = new Float32Array(n);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    let s = 0, c = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < cols && yy < rows) { s += L[yy * cols + xx]; c++; }
    }
    const v = L[y * cols + x];
    sh[y * cols + x] = v + 0.9 * (v - s / c);
  }

  const f = (S.contrast + 100) / 100, b = S.brightness / 100;
  const bg = parseInt(S.bg.slice(1), 16), br = bg >> 16, bgc = (bg >> 8) & 255, bb = bg & 255;
  bgDark = (0.299 * br + 0.587 * bgc + 0.114 * bb) / 255 < 0.5;
  levels = S.mode === 'bw' ? 1 : 8;

  const K = Math.max(2, S.ascii);
  chars = []; for (let i = 0; i < K; i++) chars.push(RAMP[Math.round(1 + i * 8 / (K - 1))]);

  PXb = new Float32Array(n); PYb = new Float32Array(n); INT = new Float32Array(n);
  DL = new Float32Array(n); PH = new Float32Array(n); LV = new Uint8Array(n); CI = new Uint8Array(n);
  let m = 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const v = clamp((sh[y * cols + x] - 0.5) * f + 0.5 + b);
    const inten = bgDark ? v : 1 - v;
    if (inten < 0.06) continue;
    const px = (x + 0.5) * cell, py = (y + 0.5) * cell;
    const fall = y / Math.max(1, rows - 1);
    PXb[m] = px; PYb[m] = py; INT[m] = inten;
    DL[m] = 0.7 * fall + 0.3 * Math.random();
    PH[m] = Math.random() * 6.2832;
    LV[m] = Math.min(levels - 1, Math.floor(v * levels));
    CI[m] = Math.min(K - 1, Math.floor(inten * K));
    m++;
  }
  M = m;
  PX = new Float32Array(m); PY = new Float32Array(m); PE = new Float32Array(m);
  const cnt = new Array(levels).fill(0);
  for (let i = 0; i < m; i++) cnt[LV[i]]++;
  groups = cnt.map(c => new Int32Array(c)); const pos = new Array(levels).fill(0);
  for (let i = 0; i < m; i++) groups[LV[i]][pos[LV[i]]++] = i;
}

/* ---------- Rendering ---------- */
function shade(lv) {
  if (levels === 1) return bgDark ? '#ffffff' : '#000000';
  const t = lv / (levels - 1);
  const g = Math.round(bgDark ? 95 + 160 * t : 215 * t);
  return `rgb(${g},${g},${g})`;
}

function draw(el, final) {
  if (!hasImg) return;
  const p = final ? 1 : clamp(el / INTRO), z = S.zoom / 100;
  const sc = final ? 1 : 1 + z * 0.7 * Math.pow(1 - p, 3) + z * 0.05 * Math.sin(el * 0.8) * p;
  const mv = final ? 0 : 1, sz = S.size / 100;
  const applyRipple = rippleActive && !final && el >= INTRO && rA;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = S.bg; ctx.fillRect(0, 0, W, H);
  ctx.setTransform(sc, 0, 0, sc, W / 2 * (1 - sc), H / 2 * (1 - sc));

  for (let i = 0; i < M; i++) {
    const t = clamp((p - DL[i] * 0.6) / 0.4), e = 1 - Math.pow(1 - t, 3), s = (1 - e) * cell * 9, ph = PH[i];
    let x = PXb[i] + Math.cos(ph) * s + mv * Math.sin(el * 1.1 + ph * 3) * cell * 0.2 * e;
    let y = PYb[i] + Math.sin(ph) * s + mv * Math.cos(el * 0.9 + ph * 2) * cell * 0.2 * e;
    if (applyRipple) {
      const gx_ = PXb[i] * RW / W;
      const gy_ = PYb[i] * RH / H;
      x += bilinearSample(gxA, gx_, gy_) * rippleDisp;
      y += bilinearSample(gyA, gx_, gy_) * rippleDisp;
    }
    PX[i] = x; PY[i] = y; PE[i] = e;
  }

  const dots = S.style !== 'ascii', text = S.style !== 'dots', split = S.style === 'hybrid' ? 0.38 : 2;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `${cell * 1.15}px "Courier New",monospace`;

  for (let lv = 0; lv < levels; lv++) {
    const g = groups[lv], col = shade(lv);
    ctx.fillStyle = col;
    if (dots) {
      ctx.beginPath();
      for (let k = 0; k < g.length; k++) {
        const i = g[k]; if (PE[i] <= 0 || (S.style === 'hybrid' && INT[i] < split)) continue;
        const r = cell * 0.56 * sz * Math.pow(INT[i], 0.85) * PE[i];
        if (r < 0.25) continue;
        ctx.moveTo(PX[i] + r, PY[i]); ctx.arc(PX[i], PY[i], r, 0, 6.2832);
      }
      ctx.fill();
    }
    if (text) {
      for (let k = 0; k < g.length; k++) {
        const i = g[k]; if (PE[i] < 0.35 || (S.style === 'hybrid' && INT[i] >= split)) continue;
        const ch = chars[CI[i]]; if (ch === ' ') continue;
        ctx.fillText(ch, PX[i], PY[i]);
      }
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/* ---------- Animation loop ---------- */
let el = 0, last = performance.now();
function restart() { el = 0; }
function loop(now) {
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  el += dt * (S.speed / 100);
  if (rippleActive && rA) {
    rippleAcc += dt;
    const STEP = 1 / 60;
    let guard = 0;
    while (rippleAcc >= STEP && guard++ < 4) {
      stepRipple();
      rippleAcc -= STEP;
    }
    if (guard >= 4) rippleAcc = 0;
  } else {
    rippleAcc = 0;
  }
  draw(el, false);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

/* ---------- Export ---------- */
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('#pngBtn').onclick = () => {
  draw(0, true);
  canvas.toBlob(b => { b ? download(b, 'particle-art.png') : toast('Could not create the PNG.'); }, 'image/png');
};

let recording = false;
$('#videoBtn').onclick = () => {
  if (recording) return;
  if (!canvas.captureStream || !window.MediaRecorder) { toast('Video export is not supported in this browser. Try Chrome, Edge or Firefox.'); return; }
  const mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
  if (!mime) { toast('No supported video format found in this browser.'); return; }
  const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: mime, videoBitsPerSecond: 8e6 }), chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    recording = false; $('#videoBtn').textContent = 'Export video';
    const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
    download(new Blob(chunks, { type: mime }), `particle-art.${ext}`);
    toast(ext === 'mp4' ? 'Saved as MP4.' : 'Saved as WebM (this browser cannot record MP4).');
  };
  recording = true; $('#videoBtn').textContent = 'Recording…'; restart(); rec.start();
  setTimeout(() => rec.stop(), (INTRO / (S.speed / 100) + 2.5) * 1000);
};

/* ---------- Before / After ---------- */
function setSplit() { const v = +$('#split').value; origImg.style.clipPath = `inset(0 ${100 - v}% 0 0)`; divider.style.left = `calc(${v}% - 1px)`; }
$('#compareBtn').onclick = e => {
  const on = !frame.classList.contains('compare');
  frame.classList.toggle('compare', on); $('#compareBar').hidden = !on;
  e.currentTarget.setAttribute('aria-pressed', on); setSplit();
};
$('#split').addEventListener('input', setSplit);

/* ---------- Misc wiring ---------- */
$('#replayBtn').onclick = restart;
$('#resetBtn').onclick = () => { S = { ...DEF }; sync(); rebuild(); restart(); };
$('#uploadBtn').onclick = () => fileIn.click();
drop.onclick = () => fileIn.click();
drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } };
fileIn.onchange = () => { loadFile(fileIn.files[0]); fileIn.value = ''; };

['dragenter', 'dragover'].forEach(ev => stage.addEventListener(ev, e => { e.preventDefault(); stage.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => stage.addEventListener(ev, e => { e.preventDefault(); stage.classList.remove('over'); }));
stage.addEventListener('drop', e => loadFile(e.dataTransfer.files[0]));
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); if (!stage.contains(e.target)) loadFile(e.dataTransfer.files[0]); });

/* ---------- Ripple interaction (click + drag) ---------- */
let pointerDown = false, lastPX = 0, lastPY = 0, activePointer = null;

canvas.addEventListener('pointerdown', e => {
  if (!hasImg || el < INTRO || !rA) return;
  if (e.button !== undefined && e.button !== 0) return;
  pointerDown = true;
  activePointer = e.pointerId;
  lastPX = e.clientX; lastPY = e.clientY;
  addRipple(e.clientX, e.clientY, RIPPLE_CLICK);
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  e.preventDefault();
});

canvas.addEventListener('pointermove', e => {
  if (!pointerDown || !hasImg || el < INTRO) return;
  const dx = e.clientX - lastPX, dy = e.clientY - lastPY;
  const dist = Math.hypot(dx, dy);
  if (dist < 6) return;
  const rect = canvas.getBoundingClientRect();
  const steps = Math.min(10, Math.max(1, Math.ceil(dist / 8)));
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    addRippleRect(rect, lastPX + dx * t, lastPY + dy * t, RIPPLE_DRAG);
  }
  lastPX = e.clientX; lastPY = e.clientY;
});

function endPointer() {
  if (!pointerDown) return;
  pointerDown = false;
  if (activePointer !== null) {
    try {
      if (canvas.hasPointerCapture && canvas.hasPointerCapture(activePointer)) {
        canvas.releasePointerCapture(activePointer);
      }
    } catch (_) {}
    activePointer = null;
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', endPointer);

})();