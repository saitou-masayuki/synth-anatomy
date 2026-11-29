// Synth Anatomy — アイコンを作るスクリプト（追加の道具なし。Node.js だけで動く）。
//
//   node tools/make-icons.mjs                    icon-192.png / icon-512.png / icon-512-maskable.png を作り直す
//   node tools/make-icons.mjs --out <フォルダー>  別の場所へ出す（差し替える前に見比べる用）
//
// 絵柄は、アプリの OSC A にある「テーブル」の表示と同じ（全フレームを奥へ重ねて並べ、今の位置を明るく描く）。
// 波の形・置き場所は wavetables.js の関数を、色は styles.css の暗い画面の変数を、そのまま使う。
// アイコン用に変えているのは4つ: 線を太くする（タブのアイコンは 32px 以下まで縮むので、画面の 1〜2px の線では消える）／
// 地を、表示の暗い緑ではなくアプリの背景の紺にする（マニフェストの background_color と同じ）／
// 奥のフレームほど地の色に近づける／明るい線のまわりをにじませる。
// 雰囲気は Serum 2 の立体表示（緑の線を奥へ重ね、選んでいる1枚を明るく描く）に寄せた。ロゴや文字は写していない。
// 2026-11-29 に、本人が3案（この重なり／見出しの帯と緑の表示つき／表示の中にノコギリ1本）から、この絵柄を選んだ。
//
// 絵を変えたら、書き出しのあとに表示される名前（icon-192.png?v=… など）を、manifest.webmanifest・index.html・sw.js に
// 書き写す。?v= のあとは、ファイルの中身から作る目印。Chrome は、マニフェストのアイコンの URL が前と同じだと、
// 入れてあるアプリのアイコンを取り直さないので、絵と一緒に URL も変える。書き忘れは test/assets.test.mjs が検出する。

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { deflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---- 絵柄（寸法は 512×512 の中での値） ----

const ART = {
  table: 'wt.harm',                        // 倍音のテーブル（サイン → 倍音8本の8枚）。アプリの「波形」の値と同じ
  pos: 0,                                  // 明るく描く位置（アプリの「WT位置」と同じ 0..1）。0 = いちばん手前のサイン
  box: { x: 46, y: 66, w: 420, h: 380 },   // 「テーブル」の表示を置く枠（wtStackLayout に渡す大きさ）
  frameWidth: 6,                           // 全フレームの線の太さ
  nowWidth: 15,                            // 今の位置の線の太さ
  far: 0.6,                                // いちばん奥のフレームの濃さ（1 = 手前と同じ。小さいほど地の色に近づく）
  fill: 0.2,                               // 今の位置の波と中心線の間の、淡い塗りの濃さ（アプリの表示と同じ 20%）
  glow: 0.2,                               // 明るい線のまわりのにじみの濃さ
};

const DESIGN = 512;          // 寸法の基準
const SUPERSAMPLE = 4;       // 何倍の大きさで描いてから縮めるか（線のふちをなめらかにする）
const WAVE_POINTS = 256;     // 波1本を描く点の数（アプリの表示と同じ）
const SAFE_RADIUS = 0.4;     // maskable: 端末が丸や角丸に切り抜いても残る、中央の円（直径80%）
const MASKABLE_SCALE = 0.76; // maskable: 絵をその円の中へ縮める割合
const SAFE_TOLERANCE = 8;    // 円の外で「地と同じ色」とみなす差（256段階のうち。にじみの裾は、この差より薄ければ許す）

// ---- アプリと同じ波・置き場所・色 ----

const wt = createContext({});
runInContext(readFileSync(join(ROOT, 'wavetables.js'), 'utf8'), wt);

// styles.css の暗い画面の変数を読む（アプリの色を変えたら、作り直すだけでアイコンも合う）。
// 注釈の中に残した古い色は読まない。同じ名前が2回あれば、あとに書いたほうを使う（CSS と同じ決まり）
function themeColors() {
  const css = readFileSync(join(ROOT, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const dark = css.match(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/);
  if (!dark) throw new Error('styles.css に暗い画面の変数（:root[data-theme="dark"]）が見つからない');
  const pick = (name) => {
    const found = [...dark[1].matchAll(new RegExp('(?<![\\w-])' + name + '\\s*:\\s*#([0-9A-Fa-f]{6})\\b', 'g'))];
    if (!found.length) throw new Error(`styles.css に ${name}（6桁の色）が見つからない`);
    const value = found[found.length - 1][1];
    return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
  };
  return { bg: pick('--bg'), wave: pick('--scope-wave'), frame: pick('--wt-frame') };
}

// アプリの drawWavetable と同じ点の並べ方（置き場所は wtStackLayout、形は wtTableWaves / wtWaveAt）
function stackGeometry() {
  const { table, pos, box } = ART;
  const waves = wt.wtTableWaves(table, WAVE_POINTS);
  const L = wt.wtStackLayout(waves.length, pos, box.w, box.h);
  const line = (shape, at) => {
    const pts = [];
    for (let i = 0; i <= WAVE_POINTS; i++) {
      pts.push([box.x + at.x + (i / WAVE_POINTS) * L.waveW, box.y + at.y - shape[i % WAVE_POINTS] * L.amp]);
    }
    return pts;
  };
  return {
    frames: waves.map((w, i) => line(w, L.frames[i])),
    now: line(wt.wtWaveAt(table, pos, WAVE_POINTS), L.now),
    nowBase: box.y + L.now.y,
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

// ---- 1枚を描く ----
// size = 出す大きさ（px）。maskable = 絵を中央の安全な円の中へ縮める。artless = 地だけ（安全な円の点検用）

function render(size, { maskable = false, artless = false } = {}) {
  const C = themeColors();
  const n = size * SUPERSAMPLE;
  const zoom = (maskable ? MASKABLE_SCALE : 1) * n / DESIGN;
  const shift = n / 2 - (DESIGN / 2) * zoom;   // 縮めるときは、中心を動かさない
  const at = (value) => value * zoom + shift;
  const map = (pts) => pts.map(([x, y]) => [at(x), at(y)]);

  const img = newImage(n, C.bg);
  if (artless) return downsample(img, size);

  const g = stackGeometry();
  const last = g.frames.length - 1;
  // 奥のフレームから手前へ描く（手前が上に重なる）。奥ほど地の色に近づけて、奥行きを出す
  for (let i = last; i >= 0; i--) {
    stroke(img, map(g.frames[i]), ART.frameWidth * zoom, mix(C.frame, C.bg, last ? (i / last) * (1 - ART.far) : 0));
  }
  // 今の位置で鳴る形: にじみ → 淡い塗り → 明るい線
  const now = map(g.now);
  glow(img, now, ART.nowWidth * 1.6 * zoom, C.wave, ART.glow);
  fillToBase(img, now, at(g.nowBase), C.wave, ART.fill);
  stroke(img, now, ART.nowWidth * zoom, C.wave);
  return downsample(img, size);
}

// maskable: 中央の円の外に、絵が出ていないことを確かめてから返す（切り抜かれても絵が欠けない）。
// 「出ていない」= 地の色との差が SAFE_TOLERANCE 以下。線や塗りは円の中に収め、目に見えないにじみの裾だけを許す
function renderMaskable(size) {
  const art = render(size, { maskable: true });
  const plain = render(size, { maskable: true, artless: true });
  const c = (size - 1) / 2, limit = size * SAFE_RADIUS;
  let outside = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - c, y - c) <= limit) continue;
      for (let ch = 0; ch < 3; ch++) {
        const p = (y * size + x) * 3 + ch;
        if (Math.abs(art.data[p] - plain.data[p]) > SAFE_TOLERANCE) { outside++; break; }
      }
    }
  }
  if (outside) throw new Error(`maskable: 安全な円の外に絵が ${outside} 点はみ出している（MASKABLE_SCALE を小さくする）`);
  return art;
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

// 透明なしの RGB 8ビット。2行目からは「上の行との差」で持つ（地の色が続くので小さくなる）
function encodePng({ size, data }) {
  const row = size * 3;
  const raw = Buffer.alloc(size * (row + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (row + 1)] = y === 0 ? 0 : 2;   // 行の先頭の1バイト = 持ち方（0 = そのまま、2 = 上の行との差）
    for (let i = 0; i < row; i++) {
      const up = y === 0 ? 0 : data[(y - 1) * row + i];
      raw[y * (row + 1) + 1 + i] = (data[y * row + i] - up) & 0xFF;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // 1色あたりのビット数
  ihdr[9] = 2;  // RGB（透明なし）
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- 実行 ----

// 参照に付ける目印（ファイルの中身が変われば、必ず変わる）
function iconVersion(png) {
  return createHash('sha256').update(png).digest('hex').slice(0, 8);
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const out = at >= 0 ? args[at + 1] : null;
  const extra = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
  // 「--」で始まる値は、指定の書きまちがいとみなす（そういう名前のフォルダーへ出すときは ./--名前 と書く）
  if (extra.length || (at >= 0 && (!out || out.startsWith('--')))) {
    console.error('使い方: node tools/make-icons.mjs [--out <フォルダー>]');
    process.exit(1);
  }
  const outDir = out ? resolve(out) : ROOT;
  // 3枚とも描き終えて、点検も通ってから書き出す（途中で止まって、新しい絵と古い絵が混ざった状態を残さない）
  const files = [
    ['icon-192.png', render(192)],
    ['icon-512.png', render(512)],
    ['icon-512-maskable.png', renderMaskable(512)],
  ].map(([name, image]) => [name, encodePng(image)]);
  mkdirSync(outDir, { recursive: true });
  for (const [name, png] of files) writeFileSync(join(outDir, name), png);
  console.log('書き出した。manifest.webmanifest・index.html・sw.js には、この名前で書く:');
  for (const [name, png] of files) console.log(`  ${name}?v=${iconVersion(png)}  （${png.length} バイト）`);
}

main();
