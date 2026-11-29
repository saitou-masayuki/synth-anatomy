// Synth Anatomy — アイコンを作るスクリプト（追加の道具なし。Node.js だけで動く）。
//
//   node tools/make-icons.mjs                          icon-192.png / icon-512.png / icon-512-maskable.png を作り直す
//   node tools/make-icons.mjs --out <フォルダー>        別の場所へ出す（見比べ用）
//   node tools/make-icons.mjs --variant <名前> --out …  ほかの絵柄で出す（VARIANTS の名前。ファイル名の頭に名前が付く）
//
// 絵柄は、アプリの OSC A にある「テーブル」の表示と同じ（全フレームを奥へ重ねて並べ、今の位置を明るく描く）。
// 波の形・置き場所は wavetables.js の関数を、色は styles.css の暗い画面の変数を、そのまま使う。
// 線の太さだけはアイコン用に太くしている（タブのアイコンは 32px 以下まで縮むので、画面の 1〜2px の線では消える）。
// 雰囲気は Serum 2 の立体表示（緑の線を奥へ重ね、選んでいる1枚を明るく描く）に寄せた。ロゴや文字は写していない。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { deflateSync } from 'node:zlib';

const ROOT = new URL('../', import.meta.url);

// ---- アプリと同じ波・置き場所・色 ----

const wt = createContext({});
runInContext(readFileSync(new URL('wavetables.js', ROOT), 'utf8'), wt);

function hex(str) {
  return [1, 3, 5].map((i) => parseInt(str.slice(i, i + 2), 16) / 255);
}

// styles.css の暗い画面の変数を読む（アプリの色を変えたら、作り直すだけでアイコンも合う）
function themeColors() {
  const css = readFileSync(new URL('styles.css', ROOT), 'utf8');
  const dark = css.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
  if (!dark) throw new Error('styles.css に暗い画面の変数が見つからない');
  const pick = (name) => {
    const m = dark[1].match(new RegExp(name + ':\\s*(#[0-9A-Fa-f]{6})\\b'));
    if (!m) throw new Error(`styles.css に ${name} が見つからない`);
    return hex(m[1]);
  };
  return {
    bg: pick('--bg'), wave: pick('--scope-wave'), frame: pick('--wt-frame'),
    scopeBg: pick('--scope-bg'), scopeBg2: pick('--scope-bg-2'), border: pick('--border'), head: pick('--head-bg'),
  };
}

// ---- 絵柄 ----
// 寸法は 512×512 の中での値。
//   table / pos   どのテーブルの、どの位置を明るく描くか（アプリの「波形」と「WT位置」と同じ値）
//   box           「テーブル」の表示を置く枠（wtStackLayout に渡す大きさ）
//   frameWidth    全フレームの線の太さ / nowWidth = 今の位置の線の太さ
//   far           いちばん奥のフレームの濃さ（1 = 手前と同じ。小さいほど地の色に近づく）
//   single        重ねずに、今の位置の波を1本だけ大きく描く（box いっぱいの幅。高さは box の 42%）
//   panel         見出しの帯と表示の枠（アプリの OSC A の箱）を描き、その中に置く
//   maskScale     maskable のときに絵を縮める割合（中央の安全な円に収める）

const VARIANTS = {
  // 倍音の8枚（サイン → 倍音8本）。紺の地に、線だけを重ねる
  stack: {
    table: 'wt.harm', pos: 0, box: { x: 46, y: 66, w: 420, h: 380 },
    frameWidth: 6, nowWidth: 15, far: 0.6, maskScale: 0.76,
  },
  // 同じ8枚を、見出しの帯と緑の表示の中に置く
  panel: {
    table: 'wt.harm', pos: 0, box: { x: 78, y: 162, w: 356, h: 270 },
    frameWidth: 5, nowWidth: 13, far: 0.6, maskScale: 0.74,
    panel: { x: 52, y: 60, w: 408, h: 392, radius: 30, head: 84, border: 3 },
  },
  // 見出しの帯と緑の表示の中に、ノコギリを1本（ベーシックの3枚目）
  saw: {
    table: 'wt.basic', pos: 2 / 3, single: true, box: { x: 92, y: 170, w: 328, h: 256 },
    nowWidth: 16, maskScale: 0.74,
    panel: { x: 52, y: 60, w: 408, h: 392, radius: 30, head: 84, border: 3 },
  },
};

const DEFAULT_VARIANT = 'stack';
const DESIGN = 512;        // 寸法の基準
const SUPERSAMPLE = 4;     // 何倍の大きさで描いてから縮めるか（線のふちをなめらかにする）
const SAFE_RADIUS = 0.4;   // maskable: 中央の円（直径80%）の中に絵を収める
const WAVE_POINTS = 256;
const NOW_FILL = 0.2;      // 今の位置の波と中心線の間の、淡い塗りの濃さ（アプリの表示と同じ 20%）
const NOW_GLOW = 0.2;      // 明るい線のまわりのにじみ

// アプリの drawWavetable と同じ点の並べ方（置き場所は wtStackLayout、形は wtTableWaves / wtWaveAt）
function stackGeometry(v) {
  if (v.single) {
    const amp = v.box.h * 0.42, base = v.box.y + v.box.h / 2;
    const shape = wt.wtWaveAt(v.table, v.pos, WAVE_POINTS);
    const pts = [];
    for (let i = 0; i <= WAVE_POINTS; i++) pts.push([v.box.x + (i / WAVE_POINTS) * v.box.w, base - shape[i % WAVE_POINTS] * amp]);
    return { amp, frames: [], now: { pts, base } };
  }
  const waves = wt.wtTableWaves(v.table, WAVE_POINTS);
  const L = wt.wtStackLayout(waves.length, v.pos, v.box.w, v.box.h);
  const line = (shape, at) => {
    const pts = [];
    for (let i = 0; i <= WAVE_POINTS; i++) {
      pts.push([v.box.x + at.x + (i / WAVE_POINTS) * L.waveW, v.box.y + at.y - shape[i % WAVE_POINTS] * L.amp]);
    }
    return pts;
  };
  return {
    amp: L.amp,
    frames: waves.map((w, i) => ({ pts: line(w, L.frames[i]), base: v.box.y + L.frames[i].y })),
    now: { pts: line(wt.wtWaveAt(v.table, v.pos, WAVE_POINTS), L.now), base: v.box.y + L.now.y },
  };
}

// ---- 描く（色は 0..1 の RGB。地は不透明なので、上に重ねるだけ） ----

const mix = (c1, c2, t) => c1.map((c, i) => c + (c2[i] - c) * t);
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

function newImage(n, color) {
  const rgb = new Float32Array(n * n * 3);
  for (let k = 0; k < n * n; k++) {
    rgb[k * 3] = color[0]; rgb[k * 3 + 1] = color[1]; rgb[k * 3 + 2] = color[2];
  }
  return { n, rgb };
}

function paint(img, k, color, a) {
  if (a <= 0) return;
  const p = k * 3;
  img.rgb[p] += (color[0] - img.rgb[p]) * a;
  img.rgb[p + 1] += (color[1] - img.rgb[p + 1]) * a;
  img.rgb[p + 2] += (color[2] - img.rgb[p + 2]) * a;
}

// 折れ線までの距離（の2乗）。reach より遠い所は Infinity のまま
function distanceField(n, pts, reach) {
  const d2 = new Float32Array(n * n).fill(Infinity);
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - reach)), x1 = Math.min(n - 1, Math.ceil(Math.max(ax, bx) + reach));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - reach)), y1 = Math.min(n - 1, Math.ceil(Math.max(ay, by) + reach));
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5 - ay;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax;
        const t = len2 ? clamp01((px * dx + py * dy) / len2) : 0;
        const ex = px - t * dx, ey = py - t * dy;
        const v = ex * ex + ey * ey;
        const k = y * n + x;
        if (v < d2[k]) d2[k] = v;
      }
    }
  }
  return d2;
}

// 太さ width の線（角と端は丸い）
function stroke(img, pts, width, color) {
  const r = width / 2;
  const d2 = distanceField(img.n, pts, r + 1);
  for (let k = 0; k < d2.length; k++) {
    if (d2[k] !== Infinity) paint(img, k, color, clamp01(r + 0.5 - Math.sqrt(d2[k])));
  }
}

// 線のまわりのにじみ（線から離れるほど弱い光）
function glow(img, pts, radius, color, alpha) {
  const d2 = distanceField(img.n, pts, radius * 2.6);
  for (let k = 0; k < d2.length; k++) {
    if (d2[k] !== Infinity) paint(img, k, color, alpha * Math.exp(-d2[k] / (radius * radius)));
  }
}

// 波と横線（baseY）の間を塗る。pts は x が増える順
function fillToBase(img, pts, baseY, color, alpha) {
  const n = img.n;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
    if (bx <= ax) continue;
    for (let x = Math.max(0, Math.ceil(ax - 0.5)); x <= Math.min(n - 1, Math.ceil(bx - 0.5) - 1); x++) {
      const y = ay + (by - ay) * ((x + 0.5 - ax) / (bx - ax));
      const top = Math.min(y, baseY), bottom = Math.max(y, baseY);
      for (let py = Math.max(0, Math.floor(top)); py <= Math.min(n - 1, Math.ceil(bottom) - 1); py++) {
        paint(img, py * n + x, color, alpha * (Math.min(py + 1, bottom) - Math.max(py, top)));
      }
    }
  }
}

// 角の丸い四角。colorAt(x, y) で場所ごとの色を決める。inset = ふちから内側へ寄せる幅（負なら外へ広げる）
function roundRect(img, rect, colorAt, inset = 0) {
  const n = img.n;
  const x0 = rect.x + inset, y0 = rect.y + inset, x1 = rect.x + rect.w - inset, y1 = rect.y + rect.h - inset;
  const r = Math.max(0, rect.radius - inset);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, hx = (x1 - x0) / 2 - r, hy = (y1 - y0) / 2 - r;
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(n - 1, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(n - 1, Math.ceil(x1)); x++) {
      const qx = Math.abs(x + 0.5 - cx) - hx, qy = Math.abs(y + 0.5 - cy) - hy;
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      paint(img, y * n + x, colorAt(x + 0.5, y + 0.5), clamp01(0.5 - outside));
    }
  }
}

// 見出しの帯と表示の枠（アプリの OSC A の箱と同じ色: 帯 = --head-bg、表示 = --scope-bg-2 → --scope-bg の斜めの濃淡）
function drawPanel(img, rect, C) {
  const angle = 165 * Math.PI / 180;   // styles.css の linear-gradient(165deg, …) と同じ向き
  const dirX = Math.sin(angle), dirY = -Math.cos(angle);
  const span = Math.abs(rect.w * dirX) + Math.abs((rect.h - rect.head) * dirY);
  const midX = rect.x + rect.w / 2, midY = rect.y + rect.head + (rect.h - rect.head) / 2;
  roundRect(img, rect, () => C.border);
  roundRect(img, rect, (x, y) => {
    if (y < rect.y + rect.head) return C.head;
    return mix(C.scopeBg2, C.scopeBg, clamp01(0.5 + ((x - midX) * dirX + (y - midY) * dirY) / span));
  }, rect.border);
  // 帯の左の点灯（アプリの「音が鳴っている」緑）。濃いふちを先に描く
  const led = rect.head * 0.4;
  const ledRect = { x: rect.x + rect.head * 0.34, y: rect.y + (rect.head - led) / 2, w: led, h: led, radius: led * 0.22 };
  roundRect(img, ledRect, () => mix(C.wave, [0, 0, 0], 0.45), -rect.border * 0.8);
  roundRect(img, ledRect, () => C.wave);
}

// ---- 1枚を描く ----
// size = 出す大きさ（px）。maskable = 絵を中央の安全な円の中へ縮める。artless = 地だけ（安全な円の点検用）

function render(variantName, size, { maskable = false, artless = false } = {}) {
  const v = VARIANTS[variantName];
  if (!v) throw new Error(`絵柄 ${variantName} は無い（${Object.keys(VARIANTS).join(' / ')}）`);
  const C = themeColors();
  const n = size * SUPERSAMPLE;
  const zoom = (maskable ? v.maskScale : 1) * n / DESIGN;
  const shift = n / 2 - (DESIGN / 2) * zoom;   // 縮めるときは、中心を動かさない
  const at = (value) => value * zoom + shift;
  const map = (pts) => pts.map(([x, y]) => [at(x), at(y)]);

  const img = newImage(n, C.bg);
  if (artless) return downsample(img, size);

  if (v.panel) {
    const p = v.panel;
    drawPanel(img, { x: at(p.x), y: at(p.y), w: p.w * zoom, h: p.h * zoom, radius: p.radius * zoom, head: p.head * zoom, border: p.border * zoom }, C);
  }
  const g = stackGeometry(v);
  const ground = v.panel ? C.scopeBg : C.bg;
  const last = g.frames.length - 1;
  // 奥のフレームから手前へ描く（手前が上に重なる）
  for (let i = last; i >= 0; i--) {
    const pts = map(g.frames[i].pts);
    stroke(img, pts, v.frameWidth * zoom, mix(C.frame, ground, last ? (i / last) * (1 - v.far) : 0));
  }
  // 今の位置で鳴る形: にじみ → 淡い塗り → 明るい線
  const now = map(g.now.pts);
  glow(img, now, v.nowWidth * 1.6 * zoom, C.wave, NOW_GLOW);
  fillToBase(img, now, at(g.now.base), C.wave, NOW_FILL);
  stroke(img, now, v.nowWidth * zoom, C.wave);
  return downsample(img, size);
}

// ---- 縮める（明るさを正しく平均する）→ PNG ----

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

function downsample(img, size) {
  const s = img.n / size;
  const data = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let yy = 0; yy < s; yy++) {
          for (let xx = 0; xx < s; xx++) sum += toLinear(img.rgb[((y * s + yy) * img.n + x * s + xx) * 3 + ch]);
        }
        data[(y * size + x) * 3 + ch] = Math.round(toSrgb(sum / (s * s)) * 255);
      }
    }
  }
  return { size, data };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const head = Buffer.alloc(4), tail = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

// 透明なしの RGB 8ビット。行ごとに「上の行との差」で持つ（地の色が続くので小さくなる）
function encodePng({ size, data }) {
  const row = size * 3;
  const raw = Buffer.alloc(size * (row + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (row + 1)] = y === 0 ? 0 : 2;
    for (let i = 0; i < row; i++) {
      const up = y === 0 ? 0 : data[(y - 1) * row + i];
      raw[y * (row + 1) + 1 + i] = (data[y * row + i] - up) & 0xFF;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // 1色あたりのビット数
  ihdr[9] = 2;  // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// maskable の点検: 中央の円の外に、地と違う色の点が無いこと（端末が丸や角丸に切り抜いても絵が欠けない）
function renderMaskable(variantName, size) {
  const art = render(variantName, size, { maskable: true });
  const plain = render(variantName, size, { maskable: true, artless: true });
  const c = (size - 1) / 2, limit = size * SAFE_RADIUS;
  let outside = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - c, y - c) <= limit) continue;
      const p = (y * size + x) * 3;
      const diff = Math.max(Math.abs(art.data[p] - plain.data[p]), Math.abs(art.data[p + 1] - plain.data[p + 1]), Math.abs(art.data[p + 2] - plain.data[p + 2]));
      if (diff > 8) outside++;
    }
  }
  if (outside) throw new Error(`maskable（${variantName}）: 安全な円の外に絵が ${outside} 点はみ出している（maskScale を小さくする）`);
  return art;
}

// ---- 実行 ----

function main() {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  const variant = opt('--variant', DEFAULT_VARIANT);
  const outArg = opt('--out', null);
  const outDir = outArg ? new URL(outArg.replace(/\/?$/, '/'), `file://${process.cwd()}/`) : ROOT;
  if (outArg) mkdirSync(outDir, { recursive: true });
  const prefix = args.includes('--variant') ? `${variant}-` : '';
  const files = [
    [`${prefix}icon-192.png`, () => render(variant, 192)],
    [`${prefix}icon-512.png`, () => render(variant, 512)],
    [`${prefix}icon-512-maskable.png`, () => renderMaskable(variant, 512)],
  ];
  for (const [name, make] of files) {
    const png = encodePng(make());
    writeFileSync(new URL(name, outDir), png);
    console.log(`${name}  ${png.length} バイト`);
  }
}

main();
