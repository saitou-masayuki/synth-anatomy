// Synth Anatomy — 教材ウェーブテーブル定義。
// 各フレームを倍音スペクトル（real=コサイン成分 / imag=サイン成分）で持ち、
// エンジンは createPeriodicWave() に渡して音を作る。
// スペクトル定義なので PeriodicWave の自動帯域制限が効き、エイリアシングが出ない。
// 波形描画・スペクトル表示・音が同じデータから導ける（教材として一貫）。

var WT_HARMONICS = 128; // 配列長。インデックス1..127が倍音次数に対応（0はDC、常に0）

function wtBlankFrame() {
  return { real: new Array(WT_HARMONICS).fill(0), imag: new Array(WT_HARMONICS).fill(0) };
}

function wtSineFrame() {
  const f = wtBlankFrame();
  f.imag[1] = 1;
  return f;
}

function wtTriFrame() {
  const f = wtBlankFrame();
  // 奇数倍音のみ、振幅は 1/n²。符号は交互（フーリエ級数の定義通り）
  for (let n = 1; n < WT_HARMONICS; n += 2) {
    f.imag[n] = (8 / (Math.PI * Math.PI)) * (((n - 1) / 2) % 2 === 0 ? 1 : -1) / (n * n);
  }
  return f;
}

function wtSawFrame() {
  const f = wtBlankFrame();
  // 全倍音、振幅は 1/n
  for (let n = 1; n < WT_HARMONICS; n++) {
    f.imag[n] = (2 / Math.PI) * (n % 2 === 1 ? 1 : -1) / n;
  }
  return f;
}

function wtSquareFrame() {
  const f = wtBlankFrame();
  // 奇数倍音のみ、振幅は 1/n
  for (let n = 1; n < WT_HARMONICS; n += 2) {
    f.imag[n] = (4 / Math.PI) / n;
  }
  return f;
}

// パルス（四角い波）。duty = 上にいる時間の割合（0.5 で矩形）。
// 立ち上がりを周期の先頭にそろえてある。どのフレームも立ち上がりの位置が同じなので、
// 隣のフレームと混ぜても打ち消し合わず、下がる位置だけが動く
function wtPulseFrame(duty) {
  if (duty === 0.5) return wtSquareFrame(); // 幅50%は矩形そのもの（計算の丸め誤差を残さない）
  const f = wtBlankFrame();
  for (let n = 1; n < WT_HARMONICS; n++) {
    const k = 2 / (n * Math.PI);
    f.real[n] = k * Math.sin(2 * Math.PI * n * duty);
    f.imag[n] = k * (1 - Math.cos(2 * Math.PI * n * duty));
  }
  return f;
}

// 倍音を count 本だけ持つ波。大きさは 1/n、向きはノコギリと同じ（本数を増やすほどノコギリに近づく）
function wtHarmFrame(count) {
  const f = wtBlankFrame();
  for (let n = 1; n <= count && n < WT_HARMONICS; n++) {
    f.imag[n] = (n % 2 === 1 ? 1 : -1) / n;
  }
  return f;
}

// 母音の表の基準の高さ（鍵盤のいちばん低いド＝C3）。この高さで弾いたとき、響きの山（フォルマント）が
// 下の表のHzに来る。倍音は弾く高さと一緒に動くので、高い鍵盤では山も上へずれる（ウェーブテーブルの性質）
var WT_VOWEL_BASE_HZ = 130.81;

// 声に似せた波。formants = 響きの山の高さ（Hz）を低い順に3つ。
// 倍音の大きさ = 声のもとの傾き（1/n）×（山の合計 + 山の谷間に残す少しの土台）。向きはノコギリと同じにそろえる
function wtVowelFrame(formants) {
  const gain = [1, 0.9, 0.5];     // 山の高さ（1番目がいちばん強い）
  const half = [100, 120, 160];   // 山の幅の半分（Hz）
  const floor = 0.05;
  const f = wtBlankFrame();
  for (let n = 1; n < WT_HARMONICS; n++) {
    const hz = n * WT_VOWEL_BASE_HZ;
    let shape = floor;
    for (let k = 0; k < formants.length; k++) {
      const u = (hz - formants[k]) / half[k];
      shape += gain[k] / (1 + u * u);
    }
    f.imag[n] = (n % 2 === 1 ? 1 : -1) * shape / n;
  }
  return f;
}

var WT_PULSE_DUTIES = [0.5, 0.45, 0.4, 0.35, 0.3, 0.25, 0.2, 0.15, 0.1];
var WT_HARM_COUNTS = [1, 2, 3, 4, 5, 6, 7, 8];
// 隣どうしの響きが近くなる順（口を少しずつ動かす順）に並べる
var WT_VOWELS = [
  { label: 'い', formants: [300, 2300, 3000] },
  { label: 'え', formants: [480, 1900, 2500] },
  { label: 'あ', formants: [780, 1200, 2500] },
  { label: 'お', formants: [480, 850, 2500] },
  { label: 'う', formants: [320, 1250, 2300] },
];

// 教材テーブル一覧。キーは oscA.wave の enum 値と一致させる（content-params.js の「wt.〜」と1対1）
//   name        短い名前（波形の選択肢では「WT」を付けて出す）
//   fade        隣の2フレームの混ぜ方。power = 等パワー（cos / sin）、linear = 直線（1-mix / mix）。
//               ベーシックは形の違う4枚なので等パワー（以前からの音）。新しいテーブルは隣どうしがよく似ていて、
//               等パワーだと途中で音量が約3dBふくらむので、直線にしている
//   morph       WT位置を回すと何の間を動くか（説明パネルの文に使う）
//   frameNames  基本波形と同じ形のフレームに、その波形のID（oscA.wave の値）。ほかは null。
//               ベーシックは全フレームが基本波形で、音源が基本波形を鳴らすときにも使う
//   frameLabels フレームごとの短い名前（テーブルの表示に出す）
var WAVETABLES = {
  'wt.basic': {
    name: 'ベーシック',
    fade: 'power',
    morph: 'サイン→三角→ノコギリ→矩形',
    frameNames: ['sine', 'tri', 'saw', 'square'],
    frameLabels: ['サイン', '三角', 'ノコギリ', '矩形'],
    frames: [wtSineFrame(), wtTriFrame(), wtSawFrame(), wtSquareFrame()],
  },
  'wt.pulse': {
    name: 'パルス',
    fade: 'linear',
    morph: 'パルスの幅50%→10%',
    frameNames: WT_PULSE_DUTIES.map((d) => (d === 0.5 ? 'square' : null)),
    frameLabels: WT_PULSE_DUTIES.map((d) => Math.round(d * 100) + '%'),
    frames: WT_PULSE_DUTIES.map(wtPulseFrame),
  },
  'wt.harm': {
    name: '倍音',
    fade: 'linear',
    morph: '倍音1本→8本',
    frameNames: WT_HARM_COUNTS.map((c) => (c === 1 ? 'sine' : null)),
    frameLabels: WT_HARM_COUNTS.map((c) => c + '本'),
    frames: WT_HARM_COUNTS.map(wtHarmFrame),
  },
  'wt.vowel': {
    name: '母音',
    fade: 'linear',
    morph: 'い→え→あ→お→う',
    frameNames: WT_VOWELS.map(() => null),
    frameLabels: WT_VOWELS.map((v) => v.label),
    frames: WT_VOWELS.map((v) => wtVowelFrame(v.formants)),
  },
};

// 波形の値（oscA.wave）がウェーブテーブルか。
// 「WT位置が音に効くか」「LFOでWT位置を揺らせるか」は、すべてこの関数で決める
function wtIsTable(wave) {
  return typeof wave === 'string' && Object.prototype.hasOwnProperty.call(WAVETABLES, wave);
}

// 波形の値 → 音のもとになるテーブルと、固定のフレーム。
// テーブルなら frame は null（WT位置で読む）。基本波形は、ベーシックの決まった1枚（音・波形・スペクトルの出どころを1つにする）。
// 知らない値はノコギリで鳴らす
function wtSource(wave) {
  if (wtIsTable(wave)) return { id: wave, table: WAVETABLES[wave], frame: null };
  const basic = WAVETABLES['wt.basic'];
  const idx = basic.frameNames.indexOf(wave);
  return { id: 'wt.basic', table: basic, frame: idx >= 0 ? idx : 2 };
}

// WT位置（0..1）→ クロスフェードする隣接2フレームと混合比。
// エンジン（Gain2本のクロスフェード）と可視化が同じ計算を使う。
function wtFrameMix(pos, frameCount) {
  const t = Math.min(1, Math.max(0, pos));
  const x = t * (frameCount - 1);
  const lo = Math.min(Math.floor(x), frameCount - 2);
  return { lo, hi: lo + 1, mix: x - lo };
}

// 隣の2フレームの音量（mix = 0..1。0で手前だけ、1で奥だけ）。音源と表示が同じ計算を使う
function wtFadeGains(fade, mix) {
  if (fade === 'linear') return { lo: 1 - mix, hi: mix };
  return { lo: Math.cos(mix * Math.PI / 2), hi: Math.sin(mix * Math.PI / 2) };
}

// ---- 波の形（表示・倍音の量の計算用。音源の PeriodicWave と同じ決まりで計算する） ----
// real = コサイン成分、imag = サイン成分。音源は波形ごとに最大の高さを1にそろえる（createPeriodicWave の既定）ので、
// ここでも同じにそろえる。そろえないと、表示と OSC出口の波形・音量が食い違う

var WT_PEAK_POINTS = 1024;
var wtTrigCache = {};   // 点の数 → { sin, cos }（1周期を等分した三角関数の表）
var wtPeakCache = typeof WeakMap === 'function' ? new WeakMap() : null;
var wtWaveCache = {};   // 'テーブルID:点の数' → フレームごとの波の形

function wtTrig(points) {
  if (!wtTrigCache[points]) {
    const sin = new Array(points), cos = new Array(points);
    for (let i = 0; i < points; i++) {
      sin[i] = Math.sin(2 * Math.PI * i / points);
      cos[i] = Math.cos(2 * Math.PI * i / points);
    }
    wtTrigCache[points] = { sin, cos };
  }
  return wtTrigCache[points];
}

// 1周期ぶんの形（高さをそろえる前）
function wtRawWave(frame, points) {
  const trig = wtTrig(points);
  const out = new Array(points).fill(0);
  for (let n = 1; n < frame.real.length; n++) {
    const re = frame.real[n], im = frame.imag[n];
    if (!re && !im) continue;
    for (let i = 0; i < points; i++) {
      const k = (n * i) % points;
      out[i] += re * trig.cos[k] + im * trig.sin[k];
    }
  }
  return out;
}

// そのフレームの最大の高さ（そろえる前）
function wtFramePeak(frame) {
  if (wtPeakCache && wtPeakCache.has(frame)) return wtPeakCache.get(frame);
  const raw = wtRawWave(frame, WT_PEAK_POINTS);
  let peak = 0;
  for (let i = 0; i < raw.length; i++) peak = Math.max(peak, Math.abs(raw[i]));
  if (wtPeakCache) wtPeakCache.set(frame, peak);
  return peak;
}

// 1周期ぶんの形（points 個の点。最大の高さを1にそろえる）
function wtFrameWave(frame, points) {
  const peak = wtFramePeak(frame) || 1;
  return wtRawWave(frame, points).map((v) => v / peak);
}

// WT位置 → 混ぜる2フレームと、それぞれの音量。基本波形は、位置に関係なく決まった1枚
function wtMixAt(wave, pos) {
  const src = wtSource(wave);
  if (src.frame !== null) return { id: src.id, table: src.table, lo: src.frame, hi: src.frame, gLo: 1, gHi: 0 };
  const m = wtFrameMix(typeof pos === 'number' && pos === pos ? pos : 0, src.table.frames.length);
  const g = wtFadeGains(src.table.fade, m.mix);
  return { id: src.id, table: src.table, lo: m.lo, hi: m.hi, gLo: g.lo, gHi: g.hi };
}

// テーブルの全フレームの形（表示用。毎フレーム計算し直さないよう覚えておく）
function wtTableWaves(tableId, points) {
  const key = tableId + ':' + points;
  if (!wtWaveCache[key]) wtWaveCache[key] = WAVETABLES[tableId].frames.map((f) => wtFrameWave(f, points));
  return wtWaveCache[key];
}

// その位置で鳴る音の、1周期ぶんの形
function wtWaveAt(wave, pos, points) {
  const m = wtMixAt(wave, pos);
  const waves = wtTableWaves(m.id, points);
  const a = waves[m.lo], b = waves[m.hi];
  if (!m.gHi) return a.map((v) => v * m.gLo);
  return a.map((v, i) => v * m.gLo + b[i] * m.gHi);
}

// その位置で鳴る音の、倍音ごとの大きさ（添字 = 倍音の番号。0番は使わない）
function wtSpectrumAt(wave, pos) {
  const m = wtMixAt(wave, pos);
  const a = m.table.frames[m.lo], b = m.table.frames[m.hi];
  const sa = m.gLo / (wtFramePeak(a) || 1), sb = m.gHi / (wtFramePeak(b) || 1);
  const out = new Array(a.real.length).fill(0);
  for (let n = 1; n < out.length; n++) {
    const re = a.real[n] * sa + b.real[n] * sb;
    const im = a.imag[n] * sa + b.imag[n] * sb;
    out[n] = Math.sqrt(re * re + im * im);
  }
  return out;
}

// 倍音の量 = 2番目より上の倍音をまとめた大きさ ÷ 基音の大きさ。サインは0。
// 「倍音がほとんど無く、フィルターを動かしても音色が変わらない素材か」を、テーブルの中身から決めるのに使う
function wtHarmonicRatio(wave, pos) {
  const spec = wtSpectrumAt(wave, pos);
  let upper = 0;
  for (let n = 2; n < spec.length; n++) upper += spec[n] * spec[n];
  if (upper === 0) return 0;
  return spec[1] > 0 ? Math.sqrt(upper) / spec[1] : Infinity;
}

// テーブルの位置が「基本波形と同じ形のフレーム」のちょうど上にあれば、その基本波形のID（無ければ null）。
// tolFrames = 同じ音とみなす、フレームからのずれ（フレーム何枚ぶんか）
function wtClassicAt(wave, pos, tolFrames) {
  if (!wtIsTable(wave)) return null;
  const names = WAVETABLES[wave].frameNames;
  const x = Math.min(1, Math.max(0, pos)) * (names.length - 1);
  const idx = Math.round(x);
  return Math.abs(x - idx) <= tolFrames ? (names[idx] || null) : null;
}

// ---- テーブルの表示（全フレームを奥へ重ねて並べ、今の位置を目立たせる） ----

// 位置にいちばん近いフレームの番号
function wtNearestFrame(pos, frameCount) {
  return Math.round(Math.min(1, Math.max(0, pos)) * (frameCount - 1));
}

// 表示の中での、各フレームの置き場所。手前（0枚目）は左下、奥（最後）は右上。
// 戻り値: { waveW: 波1本の横幅, amp: 波の高さ（中心線から最大値まで）,
//           frames: [{ x: 波の左端, y: 波の中心線 }], now: 今の位置の波の { x, y } }
function wtStackLayout(frameCount, pos, width, height) {
  const padX = 6, padY = 5;
  const innerW = Math.max(1, width - padX * 2);
  const waveW = innerW * 0.64;
  const depthX = innerW - waveW;
  const amp = Math.max(6, height * 0.18);
  const front = height - padY - amp;
  const back = padY + amp;
  const at = (t) => ({ x: padX + depthX * t, y: front + (back - front) * t });
  const frames = [];
  for (let i = 0; i < frameCount; i++) frames.push(at(frameCount > 1 ? i / (frameCount - 1) : 0));
  return { waveW, amp, frames, now: at(Math.min(1, Math.max(0, pos))) };
}
