import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// content-params.js（純粋データ+純粋関数）を vm で評価する
const src = readFileSync(new URL('../content-params.js', import.meta.url), 'utf8');
const ctx = createContext({});
runInContext(src, ctx);
const { PARAMS, MOD_DESTS, paramById, normParam, denormParam, clampParam, fmtValue, defaultPatch } = ctx;

function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

test('以前に保存した音にはサブもノイズも重ならない', () => {
  const loaded = ctx.completePatch({ 'oscA.level': 0.4 });
  assert.equal(loaded['oscA.level'], 0.4);
  assert.equal(loaded['oscA.sub'], 0);
  assert.equal(loaded['oscA.noise'], 0);
  assert.deepEqual(plain(ctx.oscLayerLevels(0, 0)), { main: 1, sub: 0, noise: 0 });
});

test('OSC Bは鍵盤と同じ高さのサイン波。以前に保存した音には混ざらない', () => {
  assert.deepEqual(plain(ctx.OSC_B_IDS), ['oscB.wave', 'oscB.semi', 'oscB.level']);
  assert.ok(ctx.OSC_B_IDS.every((id) => paramById(id).block === 'oscB'));
  const old = ctx.completePatch({ 'oscA.wave': 'square', 'oscA.octave': 1 });
  assert.deepEqual(Array.from(ctx.OSC_B_IDS, (id) => old[id]), ['sine', 0, 0]);
  assert.deepEqual(plain(ctx.oscMixLevels(0)), { a: 1, b: 0 });
  assert.deepEqual(plain(paramById('oscB.wave').values.map((w) => w.v)), ['sine', 'tri', 'saw', 'square']);
});

test('OSC Bは上下2オクターブの範囲で半音ずつ移動し、4つの基本波形を保存できる', () => {
  for (const wave of ['sine', 'tri', 'saw', 'square']) {
    const loaded = ctx.completePatch({ 'oscB.wave': wave, 'oscB.semi': 6.9, 'oscB.level': 0.3 });
    assert.equal(loaded['oscB.wave'], wave);
    assert.equal(loaded['oscB.semi'], 7);
    assert.equal(fmtValue('oscB.semi', loaded['oscB.semi']), '+7st');
    assert.equal(loaded['oscB.level'], 0.3);
  }
  assert.equal(ctx.completePatch({ 'oscB.wave': 'wt.basic' })['oscB.wave'], 'sine');
  assert.equal(clampParam('oscB.semi', -25), -24);
  assert.equal(clampParam('oscB.semi', 25), 24);
  assert.equal(clampParam('oscB.level', -0.1), 0);
  assert.equal(clampParam('oscB.level', 1.1), 1);
});

test('OSC Bを足すときはAとBの重みの合計を1に保ち、Bを100%にすると等しく混ざる', () => {
  for (const b of [0, 0.1, 0.5, 0.8, 1]) {
    const levels = ctx.oscMixLevels(b);
    assert.ok(Math.abs(levels.a + levels.b - 1) < 1e-12);
    assert.ok(Math.abs(levels.b / levels.a - b) < 1e-12);
  }
  assert.deepEqual(plain(ctx.oscMixLevels(1)), { a: 0.5, b: 0.5 });
});

test('以前の音は1声・0セント。保存した声数と幅は整数の範囲内に戻す', () => {
  const old = ctx.completePatch({ 'oscA.sub': 0.7 });
  assert.equal(old['oscA.unison'], 1);
  assert.equal(old['oscA.detune'], 0);
  assert.equal(old['oscA.sub'], 0.7);
  const loaded = ctx.completePatch({ 'oscA.unison': 10, 'oscA.detune': 12.7 });
  assert.equal(loaded['oscA.unison'], 7);
  assert.equal(loaded['oscA.detune'], 13);
  assert.equal(fmtValue('oscA.unison', 7), '7声');
  assert.equal(fmtValue('oscA.detune', 0), '0セント');
  assert.equal(fmtValue('oscA.detune', 13), '±13セント');
});

test('1声か幅0なら元の高さの1声だけを鳴らす', () => {
  for (const width of [0, 1, 12, 30]) assert.deepEqual(plain(ctx.oscUnisonOffsets(1, width)), [0]);
  for (let count = 1; count <= 7; count++) assert.deepEqual(plain(ctx.oscUnisonOffsets(count, 0)), [0]);
});

test('2〜7声のピッチは上下対称の等間隔で、両端は設定した幅になる', () => {
  for (let count = 2; count <= 7; count++) {
    for (let width = 1; width <= 30; width++) {
      const offsets = ctx.oscUnisonOffsets(count, width);
      assert.equal(offsets.length, count);
      assert.equal(offsets[0], -width);
      assert.equal(offsets.at(-1), width);
      assert.equal(offsets.includes(0), count % 2 === 1);
      for (let i = 1; i < count; i++) {
        assert.ok(Math.abs(offsets[i] - offsets[i - 1] - 2 * width / (count - 1)) < 1e-10);
        assert.equal(offsets[i] + offsets[count - 1 - i], 0);
      }
    }
  }
});

test('重ねる音の比率を保ち、3つの音量の合計を1にそろえる', () => {
  for (const sub of [0, 0.35, 1]) {
    for (const noise of [0, 0.8, 1]) {
      const levels = ctx.oscLayerLevels(sub, noise);
      assert.ok(Math.abs(levels.main + levels.sub + levels.noise - 1) < 1e-12);
      assert.ok(Math.abs(levels.sub / levels.main - sub) < 1e-12);
      assert.ok(Math.abs(levels.noise / levels.main - noise) < 1e-12);
    }
  }
});

// ---- PARAMS の構造 ----

test('PARAMSは空でない配列', () => {
  assert.ok(Array.isArray(PARAMS));
  assert.ok(PARAMS.length > 0);
});

test('idは一意でドット区切り形式', () => {
  const ids = PARAMS.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-zA-Z0-9]+\.[a-zA-Z0-9]+$/, `不正なid: ${id}`);
});

test('全パラメーターが必須フィールドを持つ', () => {
  for (const p of PARAMS) {
    assert.ok(p.block, `${p.id}: blockがない`);
    assert.ok(p.name, `${p.id}: nameがない`);
    assert.ok(p.short, `${p.id}: short（一言説明）がない`);
    assert.ok(['float', 'int', 'enum', 'bool'].includes(p.type), `${p.id}: 不正なtype`);
    assert.ok(['knob', 'select', 'toggle'].includes(p.ui), `${p.id}: 不正なui`);
    assert.ok(Number.isInteger(p.phase), `${p.id}: phaseがない`);
  }
});

test('数値パラメーターは範囲とカーブを持ち、既定値が範囲内', () => {
  for (const p of PARAMS) {
    if (p.type !== 'float' && p.type !== 'int') continue;
    assert.ok(typeof p.min === 'number' && typeof p.max === 'number' && p.min < p.max, `${p.id}: min/maxが不正`);
    assert.ok(['lin', 'log', 'exp2'].includes(p.curve), `${p.id}: 不正なcurve`);
    assert.ok(p.default >= p.min && p.default <= p.max, `${p.id}: defaultが範囲外`);
    if (p.curve === 'log') assert.ok(p.min > 0, `${p.id}: logカーブはmin>0が必要`);
  }
});

test('enumパラメーターは値一覧を持ち、既定値が一覧に含まれる', () => {
  for (const p of PARAMS) {
    if (p.type !== 'enum') continue;
    assert.ok(Array.isArray(p.values) && p.values.length >= 2, `${p.id}: valuesが不正`);
    const vs = p.values.map((o) => o.v);
    assert.equal(new Set(vs).size, vs.length, `${p.id}: 値が重複`);
    assert.ok(vs.includes(p.default), `${p.id}: defaultが一覧にない`);
    for (const o of p.values) assert.ok(o.name, `${p.id}.${o.v}: 表示名がない`);
  }
});

test('PARAMSは純粋データ（JSON往復で恒等）', () => {
  assert.deepEqual(plain(PARAMS), plain(JSON.parse(JSON.stringify(plain(PARAMS)))));
  for (const p of PARAMS) {
    for (const v of Object.values(p)) assert.notEqual(typeof v, 'function', `${p.id}: 関数を含む`);
  }
});

// ---- モジュレーション定義 ----

test('modTargetパラメーターはmodRateとmodRangeを持つ', () => {
  for (const p of PARAMS) {
    if (!p.modTarget) continue;
    assert.ok(['audio', 'control'].includes(p.modRate), `${p.id}: modRateが不正`);
    assert.ok(typeof p.modRange === 'number' && p.modRange > 0, `${p.id}: modRangeが不正`);
  }
});

test('mod1.dstの全選択肢（none以外）にMOD_DESTSのエントリがある', () => {
  const dstDef = paramById('mod1.dst');
  assert.ok(dstDef, 'mod1.dstが定義されていない');
  for (const o of dstDef.values) {
    if (o.v === 'none') continue;
    const dest = MOD_DESTS.find((d) => d.id === o.v);
    assert.ok(dest, `MOD_DESTSに ${o.v} がない`);
    assert.ok(['audio', 'control'].includes(dest.kind), `${o.v}: kindが不正`);
    assert.ok(typeof dest.range === 'number' && dest.range > 0, `${o.v}: rangeが不正`);
  }
});

// ---- Phase 1 に必要なパラメーターが揃っている ----

test('Phase 1のコアパラメーターが定義されている', () => {
  const required = [
    'oscA.wave', 'oscA.wtPos', 'oscA.octave', 'oscA.semi', 'oscA.fine', 'oscA.level',
    'filter.type', 'filter.cutoff', 'filter.reso',
    'ampEnv.attack', 'ampEnv.decay', 'ampEnv.sustain', 'ampEnv.release',
    'lfo1.shape', 'lfo1.rateHz',
    'mod1.src', 'mod1.dst', 'mod1.amt',
    'master.gain',
  ];
  for (const id of required) {
    const p = paramById(id);
    assert.ok(p, `${id} が未定義`);
    assert.equal(p.phase, 1, `${id} はphase 1であるべき`);
  }
});

// ---- 正規化・カーブ写像 ----

test('normParamは端点で0と1を返す', () => {
  for (const p of PARAMS) {
    if (p.type !== 'float' && p.type !== 'int') continue;
    assert.ok(Math.abs(normParam(p.id, p.min) - 0) < 1e-9, `${p.id}: norm(min)≠0`);
    assert.ok(Math.abs(normParam(p.id, p.max) - 1) < 1e-9, `${p.id}: norm(max)≠1`);
  }
});

test('denormParam∘normParamは恒等（代表値で往復）', () => {
  for (const p of PARAMS) {
    if (p.type !== 'float' && p.type !== 'int') continue;
    for (const t of [0.1, 0.5, 0.9]) {
      const v = denormParam(p.id, t);
      const back = denormParam(p.id, normParam(p.id, v));
      assert.ok(Math.abs(back - v) < 1e-6 * Math.max(1, Math.abs(v)), `${p.id}: 往復がズレる (${v} → ${back})`);
    }
  }
});

test('logカーブは中点が幾何平均になる', () => {
  const v = denormParam('filter.cutoff', 0.5);
  const def = paramById('filter.cutoff');
  const geo = Math.sqrt(def.min * def.max);
  assert.ok(Math.abs(v - geo) / geo < 0.01, `中点${v}が幾何平均${geo}とズレる`);
});

test('intパラメーターのdenormは整数を返す', () => {
  const v = denormParam('oscA.octave', 0.37);
  assert.equal(v, Math.round(v));
});

test('clampParamは範囲外を丸める', () => {
  assert.equal(clampParam('filter.cutoff', 999999), paramById('filter.cutoff').max);
  assert.equal(clampParam('filter.cutoff', 1), paramById('filter.cutoff').min);
  assert.equal(clampParam('mod1.amt', -5), -1);
});

// ---- 表示フォーマット ----

test('fmtValueが人間向けの表記を返す', () => {
  assert.equal(fmtValue('filter.cutoff', 8200), '8.2kHz');
  assert.equal(fmtValue('filter.cutoff', 350), '350Hz');
  assert.equal(fmtValue('ampEnv.attack', 0.005), '5ms');
  assert.equal(fmtValue('ampEnv.release', 1.5), '1.50s');
  assert.equal(fmtValue('ampEnv.sustain', 0.8), '80%');
  assert.equal(fmtValue('oscA.semi', 7), '+7st');
  assert.equal(fmtValue('oscA.wave', 'saw'), 'ノコギリ');
});

// ---- 既定パッチ ----

test('defaultPatchは全Phase 1パラメーターのid→既定値の辞書', () => {
  const patch = defaultPatch();
  for (const p of PARAMS.filter((q) => q.phase === 1)) {
    assert.ok(p.id in patch, `${p.id} がdefaultPatchにない`);
    assert.equal(patch[p.id], p.default);
  }
});

test('配線の行き先は、つなぐときにクリックするノブ（画面にあるノブ）を持つ', () => {
  // 画面（app.js）とクエストの内容の検査が、同じ対応を使う。ピッチには専用のノブが無いので、ファインのノブを使う
  for (const d of MOD_DESTS) {
    const knob = paramById(d.knob);
    assert.ok(knob, `${d.id}: knob ${d.knob} が定義に無い`);
    assert.equal(knob.ui, 'knob', `${d.id}: ${d.knob} はノブではない`);
    assert.equal(knob.phase, 1, `${d.id}: ${d.knob} は画面に出ない`);
  }
  assert.equal(MOD_DESTS.find((d) => d.id === 'oscA.pitch').knob, 'oscA.fine');
});

test('以前に保存した音は新しいノブを既定値で補う', () => {
  const patch = ctx.completePatch({ 'oscA.wave': 'square', 'mod1.amt': 0.2, 'env2.attack': 'x', 'mod4.src': 'lfo1' });
  assert.equal(patch['oscA.wave'], 'square');
  assert.equal(patch['mod1.amt'], 0.2);
  assert.equal(patch['env2.attack'], 0.005);
  assert.equal(patch['mod4.src'], 'none');
});
