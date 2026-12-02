import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// recipe-engine.js は content-params.js と wavetables.js（ウェーブテーブルの並び）を参照するため、同じ vm で評価する
const ctx = createContext({});
for (const file of ['../content-params.js', '../wavetables.js', '../mod-engine.js', '../recipe-engine.js']) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
const { recipeTargetBlocks, recipeJudgeAll, recipeBlockCloseness, recipeTotalDistance, recipeFullTarget, defaultPatch } = ctx;

// vm コンテキスト（別realm）由来のArray/Objectはプロトタイプが異なり deepEqual が
// 通らないため、プレーンな同realm値に変換してから比較する
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

// 「答え合わせ」「近さ枠」の対象となるテスト用ターゲット（ampEnv・filterの2ブロックにまたがる）
const TARGET = {
  'ampEnv.sustain': 0, 'ampEnv.decay': 0.4,
  'filter.cutoff': 2500,
};

// ---- ブロック集合の導出（content-params.jsのparam.blockから機械的に求まる） ----

test('recipeTargetBlocks: targetのparamIdからブロック集合を重複なく導出する', () => {
  const blocks = plain(recipeTargetBlocks(TARGET)).sort();
  assert.deepEqual(blocks, ['ampEnv', 'filter']);
});

test('recipeTargetBlocks: 未定義のparamIdは無視する', () => {
  const blocks = plain(recipeTargetBlocks({ 'ampEnv.sustain': 0, 'no.such.param': 1 }));
  assert.deepEqual(blocks, ['ampEnv']);
});

// ---- 答え合わせ（ブロック単位でズレを返す。パラメーター名や数値は返さない） ----

test('recipeJudgeAll: 完全一致ならズレているブロックは無い', () => {
  const patch = Object.assign(defaultPatch(), TARGET);
  assert.deepEqual(plain(recipeJudgeAll(patch, TARGET)), []);
});

test('サブとノイズを追加する前の音は、2つのノブを0%にした音として採点する', () => {
  const old = defaultPatch();
  delete old['oscA.sub'];
  delete old['oscA.noise'];
  const silentLayers = { 'oscA.sub': 0, 'oscA.noise': 0 };
  assert.equal(recipeBlockCloseness(old, silentLayers, 'oscA'), 1);
  for (const id of Object.keys(silentLayers)) {
    const layered = { ...silentLayers, [id]: 0.7 };
    assert.deepEqual(plain(recipeJudgeAll(old, layered)), ['oscA']);
  }
});

test('ユニゾンが実質1声なら、新ノブのない保存音も、声数やデチューンの異なる設定も同じ音になる', () => {
  const pair = (voices, cents) => ({ 'oscA.unison': voices, 'oscA.detune': cents });
  const old = defaultPatch();
  delete old['oscA.unison'];
  delete old['oscA.detune'];
  for (const target of [pair(1, 0), pair(7, 0), pair(1, 30)]) {
    for (const patch of [old, pair(1, 0), pair(5, 0), pair(1, 20)]) {
      assert.deepEqual(plain(recipeJudgeAll(patch, target)), []);
      assert.equal(recipeBlockCloseness(patch, target, 'oscA'), 1);
    }
    assert.deepEqual(plain(recipeJudgeAll(pair(3, 10), target)), ['oscA']);
    assert.deepEqual(plain(recipeJudgeAll(target, pair(3, 10))), ['oscA']);
  }
  assert.deepEqual(plain(recipeJudgeAll(pair(3, 0), { 'oscA.unison': 5 })), ['oscA'], '一方しか書かないお手本で幅を決めつけた');
});

test('ユニゾンのヒントは、1声が鳴る原因に応じて実際に動かすノブへ案内する', () => {
  const voices = 'oscA.unison', cents = 'oscA.detune';
  const tune = { init: { [voices]: 3 }, target: { [cents]: 12 } };
  const stack = { init: { [cents]: 12 }, target: { [voices]: 3 } };
  const kind = (r, count, width) => ctx.recipeBlockHintKind({ ...defaultPatch(), [voices]: count, [cents]: width }, r, 'oscA');
  // この2つは同じ音だが、一方はデチューン、もう一方は声数だけを直せばよい。
  assert.equal(kind(tune, 3, 0), 'target');
  assert.equal(kind(tune, 1, 12), 'extra');
  assert.equal(kind(stack, 3, 0), 'extra');
  assert.equal(kind(stack, 1, 12), 'target');
  // お手本も現在の音も単一音なら、音に出ないデチューンを直すようには案内しない。
  assert.equal(kind({ target: { [cents]: 0 } }, 1, 12), 'extra');
});

test('Bが消音なら、全波形・全音程で採点と近さと前回差が一致する。鳴らす課題ではレベルから案内する', () => {
  const latent = (wave, semi, level = 0) => ({ 'oscB.level': level, 'oscB.wave': wave, 'oscB.semi': semi });
  const old = defaultPatch();
  for (const id of ctx.OSC_B_IDS) delete old[id];
  for (const target of [latent('square', -7, 0.7), latent('tri', 12)]) {
    const recipe = { target }, full = recipeFullTarget(recipe);
    const distance = (p) => recipeTotalDistance(p, target, undefined, full);
    const near = (p) => recipeBlockCloseness(p, full, 'oscB');
    const audible = target['oscB.level'] > 0;
    assert.equal(near(old) === 1, !audible);
    assert.equal(distance(old) === 0, !audible);
    for (const { v: wave } of ctx.paramById('oscB.wave').values) {
      for (let semi = -24; semi <= 24; semi++) {
        const muted = { ...old, ...latent(wave, semi) };
        assert.deepEqual(plain(recipeJudgeAll(muted, full)), audible ? ['oscB'] : []);
        assert.equal(distance(muted), distance(old));
        assert.equal(near(muted), near(old));
        assert.equal(ctx.recipeBlockHintKind(muted, recipe, 'oscB'), audible ? 'level' : 'extra');
      }
    }
  }
  assert.deepEqual(plain(recipeJudgeAll({ ...old, ...latent('square', -7, 0) }, latent('square', -7, 0.01))), ['oscB']);
  assert.deepEqual(plain(recipeJudgeAll({ ...old, ...latent('square', -7, 0.01) }, latent('square', -7, 0))), ['oscB']);
  assert.deepEqual(plain(recipeJudgeAll({ ...old, ...latent('square', -7) }, { 'oscB.wave': 'tri' })), ['oscB']);
});

test('recipeJudgeAll: 一部のブロックだけズレている場合、そのブロック名だけを返す', () => {
  const patch = Object.assign(defaultPatch(), TARGET, { 'ampEnv.sustain': 0.8 }); // filterは一致、ampEnvだけズレ
  assert.deepEqual(plain(recipeJudgeAll(patch, TARGET)), ['ampEnv']);
});

test('recipeJudgeAll: 1ブロックに複数パラメーターがあっても、ブロック名は重複せず1回だけ出る', () => {
  const patch = Object.assign(defaultPatch(), TARGET, { 'ampEnv.sustain': 0.9, 'ampEnv.decay': 2 });
  assert.deepEqual(plain(recipeJudgeAll(patch, TARGET)), ['ampEnv']);
});

test('recipeJudgeAll: enumパラメーターは完全一致でのみ合格する（正規化距離を使わない）', () => {
  const target = { 'oscA.wave': 'square', 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.level' };
  const patch = Object.assign(defaultPatch(), target);
  assert.deepEqual(plain(recipeJudgeAll(patch, target)), []);
  patch['mod1.dst'] = 'filter.cutoff'; // わずかでも違えば不一致（enumに「近い」は無い）
  assert.deepEqual(plain(recipeJudgeAll(patch, target)), ['mod']);
});

test('recipeJudgeAll: 許容誤差(既定0.06)の範囲内は合格とみなす', () => {
  const patch = Object.assign(defaultPatch(), TARGET);
  // filter.cutoffはlogカーブ。正規化距離で0.03程度ずらす
  const nudged = denormNudge('filter.cutoff', TARGET['filter.cutoff'], 0.03, ctx);
  patch['filter.cutoff'] = nudged;
  assert.deepEqual(plain(recipeJudgeAll(patch, TARGET)), []);
});

test('recipeJudgeAll: カスタム許容誤差を渡すとそちらが優先される', () => {
  const patch = Object.assign(defaultPatch(), TARGET);
  const nudged = denormNudge('filter.cutoff', TARGET['filter.cutoff'], 0.03, ctx);
  patch['filter.cutoff'] = nudged;
  assert.deepEqual(plain(recipeJudgeAll(patch, TARGET, 0.01)), ['filter']);
});

// ---- 近さ（ブロック単位の連続値。UIの「近さ枠」の濃淡に使う） ----

test('recipeBlockCloseness: 完全一致なら1', () => {
  const patch = Object.assign(defaultPatch(), TARGET);
  assert.equal(recipeBlockCloseness(patch, TARGET, 'ampEnv'), 1);
  assert.equal(recipeBlockCloseness(patch, TARGET, 'filter'), 1);
});

test('recipeBlockCloseness: 遠いほど0に近づき、0未満にはならない', () => {
  const patch = Object.assign(defaultPatch(), TARGET, { 'ampEnv.sustain': 1, 'ampEnv.decay': 4 });
  const c = recipeBlockCloseness(patch, TARGET, 'ampEnv');
  assert.ok(c >= 0 && c < 0.5, `期待より近い判定: ${c}`);
});

test('recipeBlockCloseness: そのブロックにtargetの対象が無ければ1（ズレようがない）', () => {
  const patch = defaultPatch();
  assert.equal(recipeBlockCloseness(patch, TARGET, 'lfo1'), 1);
});

test('recipeBlockCloseness: enumの不一致は距離1として寄与する', () => {
  const target = { 'oscA.wave': 'square' };
  const patch = Object.assign(defaultPatch(), { 'oscA.wave': 'saw' });
  assert.equal(recipeBlockCloseness(patch, target, 'oscA'), 0);
});

test('recipeBlockCloseness: 複数パラメーターのうち最も遠いものだけで決まる（平均で薄まらない）', () => {
  // recipeJudgeAllが「1つでも許容誤差を超えたらブロックごとアウト」という
  // 最も厳しい1件で判定する方式なので、連続値のcloseness側も同じ基準に揃える。
  // 片方は完全一致・もう片方は最大距離(1)の場合、平均なら0.5になってしまうが、
  // 最悪の1件を採用するので0が正しい（「サステインだけ大きくズレている」を薄めない）
  const target = { 'ampEnv.sustain': 0, 'ampEnv.decay': 4 };
  const patch = Object.assign(defaultPatch(), { 'ampEnv.sustain': 0, 'ampEnv.decay': 0.01 });
  const c = recipeBlockCloseness(patch, target, 'ampEnv');
  assert.equal(c, 0, `最も遠いパラメーターが結果に反映されていない: ${c}`);
});

// ---- 全体距離（トレンド表示用の連続値） ----

test('recipeTotalDistance: 完全一致なら0', () => {
  const patch = Object.assign(defaultPatch(), TARGET);
  assert.equal(recipeTotalDistance(patch, TARGET), 0);
});

test('recipeTotalDistance: 近づくほど小さくなる（単調性）', () => {
  const far = Object.assign(defaultPatch(), TARGET, { 'ampEnv.sustain': 1, 'filter.cutoff': 18000 });
  const near = Object.assign(defaultPatch(), TARGET, { 'ampEnv.sustain': 0.2, 'filter.cutoff': 3000 });
  const dFar = recipeTotalDistance(far, TARGET);
  const dNear = recipeTotalDistance(near, TARGET);
  assert.ok(dFar > dNear && dNear > 0, `遠い=${dFar} 近い=${dNear}`);
});

test('recipeTotalDistance: 未定義のparamIdは無視する', () => {
  const patch = Object.assign(defaultPatch(), TARGET);
  assert.equal(recipeTotalDistance(patch, Object.assign({ 'no.such.param': 1 }, TARGET)), 0);
});

// ---- 変調の深さ（mod*.amt）: 揺れの有無は数値の近さでなく「活性の不一致」として扱う ----
// mod-engine.resolveModRoutes は amt=0 のルートを「配線なし」として破棄するため、
// 目標が揺れあり(amt≠0)なのに amt=0 のままでは音は一切揺れない。距離だけ見ると
// 極小目標（ビブラートの0.04等）は amt=0 でも許容誤差内に収まってしまうので、
// enum と同じ二値（距離1）として判定する

test('recipeJudgeAll: 目標が揺れあり(amt≠0)のとき、amt=0（実際には揺れない）は不合格', () => {
  const target = { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.04 };
  const patch = Object.assign(defaultPatch(), target, { 'mod1.amt': 0 });
  assert.deepEqual(plain(recipeJudgeAll(patch, target)), ['mod']);
});

test('recipeJudgeAll: 非ゼロの微小な深さは従来どおり許容誤差内で合格する', () => {
  const target = { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.04 };
  const patch = Object.assign(defaultPatch(), target, { 'mod1.amt': 0.05 });
  assert.deepEqual(plain(recipeJudgeAll(patch, target)), []);
});

test('recipeJudgeAll: 逆向き（目標が揺れなし・現在が揺れあり）も不一致になる', () => {
  const target = { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0 };
  const patch = Object.assign(defaultPatch(), target, { 'mod1.amt': 0.1 });
  assert.deepEqual(plain(recipeJudgeAll(patch, target)), ['mod']);
});

test('recipeBlockCloseness: 目標が揺れありでamt=0なら、modブロックの近さは0', () => {
  const target = { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.04 };
  const patch = Object.assign(defaultPatch(), target, { 'mod1.amt': 0 });
  assert.equal(recipeBlockCloseness(patch, target, 'mod'), 0);
});

// テスト用ヘルパー: 指定パラメーターを正規化空間でnだけずらした実値を返す
function denormNudge(id, value, n, ctx) {
  const norm = ctx.normParam(id, value);
  return ctx.denormParam(id, Math.min(1, Math.max(0, norm + n)));
}

// ---- 同じ音になる別の作り方（WTベーシックの位置で、クラシック波形と同じ音を出す） ----
// WTベーシックは サイン→三角→ノコギリ→矩形 を並べた表。位置が各波形のちょうど上にあれば同じ音なので、
// お手本がクラシック波形のときは、この作り方で答えてもズレにしない

const SQUARE_TARGET = { 'oscA.wave': 'square', 'oscA.octave': -1 };
function wtPatch(wtPos, extra) {
  return Object.assign(defaultPatch(), { 'oscA.wave': 'wt.basic', 'oscA.wtPos': wtPos, 'oscA.octave': -1 }, extra);
}

test('お手本が矩形のとき、WTベーシックのWT位置100%（同じ音）で答えてもズレにしない', () => {
  assert.deepEqual(plain(recipeJudgeAll(wtPatch(1), SQUARE_TARGET)), []);
  assert.deepEqual(plain(recipeJudgeAll(wtPatch(0.985), SQUARE_TARGET)), []);
  assert.equal(recipeBlockCloseness(wtPatch(1), SQUARE_TARGET, 'oscA'), 1);
  assert.equal(recipeTotalDistance(wtPatch(1), SQUARE_TARGET), 0);
});

test('WT位置が矩形から離れていれば、同じ音ではないのでズレのまま', () => {
  assert.deepEqual(plain(recipeJudgeAll(wtPatch(0.8), SQUARE_TARGET)), ['oscA']);
  // 94%は、矩形にノコギリが混ざった別の音（等パワーの混合で、ノコギリが矩形の3割ほどの大きさで残る）。
  // ほかのつまみの許容幅（回転量6%）をそのまま当てはめると、これを同じ音としてしまう
  assert.deepEqual(plain(recipeJudgeAll(wtPatch(0.94), SQUARE_TARGET)), ['oscA']);
  // ノコギリの位置（67%）は、矩形のお手本とは別の音
  assert.deepEqual(plain(recipeJudgeAll(wtPatch(0.67), SQUARE_TARGET)), ['oscA']);
});

test('サイン（0%）・三角（33%）・ノコギリ（67%）のお手本でも、同じ位置のWTベーシックをズレにしない', () => {
  const judge = (wave, wtPos) => plain(recipeJudgeAll(
    Object.assign(defaultPatch(), { 'oscA.wave': 'wt.basic', 'oscA.wtPos': wtPos }), { 'oscA.wave': wave }));
  assert.deepEqual(judge('sine', 0), []);
  assert.deepEqual(judge('tri', 0.33), []);
  assert.deepEqual(judge('saw', 0.67), []);
  assert.deepEqual(judge('tri', 0.67), ['oscA']);
});

test('WT位置をLFOで揺らしている間は音色が動くので、同じ音とみなさない', () => {
  const moving = wtPatch(1, { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.5 });
  assert.deepEqual(plain(recipeJudgeAll(moving, SQUARE_TARGET)), ['oscA']);
  // 配線していても深さ0なら揺れない（配線なしと同じ）ので、同じ音として扱う
  const still = wtPatch(1, { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0 });
  assert.deepEqual(plain(recipeJudgeAll(still, SQUARE_TARGET)), []);
});

test('お手本がWTベーシックのときは言い換えない（クラシック波形で答えたらズレ）', () => {
  const target = { 'oscA.wave': 'wt.basic', 'oscA.wtPos': 0.33 };
  assert.deepEqual(plain(recipeJudgeAll(Object.assign(defaultPatch(), { 'oscA.wave': 'tri' }), target)), ['oscA']);
});

test('言い換えは元のパッチを書き換えない', () => {
  const patch = wtPatch(1);
  recipeJudgeAll(patch, SQUARE_TARGET);
  assert.equal(patch['oscA.wave'], 'wt.basic');
});

// ---- ウェーブテーブルが4種類になったあとの決まり（2026-11-29・段階1） ----
// 「同じ音とみなす」のは、位置が「基本波形と同じ形のフレーム」のちょうど上にあるときだけ。
// ベーシックは全フレームが基本波形。新しいテーブルは、パルスの幅50%（＝矩形）と、倍音1本（＝サイン）だけ

test('お手本が矩形のとき、WTパルスのWT位置0%（幅50%＝矩形と同じ音）で答えてもズレにしない', () => {
  const answer = (pos) => Object.assign(defaultPatch(), { 'oscA.wave': 'wt.pulse', 'oscA.wtPos': pos, 'oscA.octave': -1 });
  assert.deepEqual(plain(recipeJudgeAll(answer(0), SQUARE_TARGET)), []);
  // 少しでも進めば、幅の細いパルスが混ざった別の音
  assert.deepEqual(plain(recipeJudgeAll(answer(0.05), SQUARE_TARGET)), ['oscA']);
  assert.deepEqual(plain(recipeJudgeAll(answer(1), SQUARE_TARGET)), ['oscA']);
});

test('お手本がサインのとき、WT倍音のWT位置0%（倍音1本＝サインと同じ音）で答えてもズレにしない', () => {
  const answer = (pos) => Object.assign(defaultPatch(), { 'oscA.wave': 'wt.harm', 'oscA.wtPos': pos });
  assert.deepEqual(plain(recipeJudgeAll(answer(0), { 'oscA.wave': 'sine' })), []);
  assert.deepEqual(plain(recipeJudgeAll(answer(0.2), { 'oscA.wave': 'sine' })), ['oscA']);
  // 母音の表には、基本波形と同じ形のフレームが無い
  const vowel = Object.assign(defaultPatch(), { 'oscA.wave': 'wt.vowel', 'oscA.wtPos': 0 });
  assert.deepEqual(plain(recipeJudgeAll(vowel, { 'oscA.wave': 'sine' })), ['oscA']);
});

test('お手本が新しいテーブルのとき、WT位置が違えばズレ（基本波形のお手本のように、位置を無視しない）', () => {
  const target = { 'oscA.wave': 'wt.pulse', 'oscA.wtPos': 0.75 };
  const answer = (wave, pos) => Object.assign(defaultPatch(), { 'oscA.wave': wave, 'oscA.wtPos': pos });
  assert.deepEqual(plain(recipeJudgeAll(answer('wt.pulse', 0.75), target)), []);
  assert.deepEqual(plain(recipeJudgeAll(answer('wt.pulse', 0.2), target)), ['oscA']);
  // テーブルが違えば別の音
  assert.deepEqual(plain(recipeJudgeAll(answer('wt.basic', 0.75), target)), ['oscA']);
  assert.deepEqual(plain(recipeJudgeAll(answer('square', 0.75), target)), ['oscA']);
});

test('基本波形のままLFO1をWT位置につないでも音は揺れないので、つなぎのズレにしない', () => {
  // WT位置への揺れは、波形がウェーブテーブルのときだけ音に効く。矩形のお手本に、矩形＋「WT位置へのつなぎ」で
  // 答えた音は、お手本と同じ音（Codex の監査の指摘）
  const full = recipeFullTarget({ init: {}, target: SQUARE_TARGET });
  const wired = (wave, pos) => Object.assign(defaultPatch(), {
    'oscA.wave': wave, 'oscA.wtPos': pos, 'oscA.octave': -1,
    'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.5,
  });
  assert.deepEqual(plain(recipeJudgeAll(wired('square', 0), full)), []);
  assert.deepEqual(plain(recipeJudgeAll(wired('square', 0.6), full)), []);
  // ウェーブテーブルなら位置が実際に動くので、別の音（素材もつなぎもズレ）
  assert.deepEqual(plain(recipeJudgeAll(wired('wt.pulse', 0), full)).sort(), ['mod', 'oscA']);
  // 音に効くつなぎ（カットオフ）は、基本波形でもズレのまま
  const cutoff = Object.assign(wired('square', 0), { 'mod1.dst': 'filter.cutoff' });
  assert.deepEqual(plain(recipeJudgeAll(cutoff, full)), ['mod']);
});

// ---- お手本の全体と突き合わせる（課題に出てこないつまみも、お手本と同じでなければ別の音） ----

const PLUCK = {
  init: {},
  target: { 'ampEnv.sustain': 0, 'ampEnv.decay': 0.4, 'filter.cutoff': 2500 },
};
function pluckPatch(extra) {
  return Object.assign(defaultPatch(), PLUCK.target, extra);
}

test('お手本の全体: 既定パッチ + init + target。全体の音量は音色ではないので含めない', () => {
  const full = plain(recipeFullTarget({ init: { 'oscA.semi': 4 }, target: { 'oscA.semi': 0, 'filter.cutoff': 900 } }));
  assert.equal(full['oscA.semi'], 0);
  assert.equal(full['filter.cutoff'], 900);
  assert.equal(full['oscA.wave'], 'saw');
  assert.equal(full['oscA.level'], 0.8);
  assert.equal('master.gain' in full, false);
});

test('お手本の全体と突き合わせると、課題に出てこないつまみを動かした音はズレになる（無音でも合格、を作らない）', () => {
  const full = recipeFullTarget(PLUCK);
  assert.deepEqual(plain(recipeJudgeAll(pluckPatch({}), full)), []);
  assert.deepEqual(plain(recipeJudgeAll(pluckPatch({ 'oscA.level': 0 }), full)), ['oscA']);
  assert.deepEqual(plain(recipeJudgeAll(pluckPatch({ 'filter.type': 'hp12' }), full)), ['filter']);
  // 全体の音量は、いくつでもズレにしない
  assert.deepEqual(plain(recipeJudgeAll(pluckPatch({ 'master.gain': 0.9 }), full)), []);
});

test('配線していないLFOの速さ・波形・深さは音に出ないので、ズレにしない', () => {
  const full = recipeFullTarget(PLUCK);
  // 一度つないで外すと、深さ50%だけが残る。速さや波形も触っていた
  const fiddled = pluckPatch({ 'lfo1.rateHz': 9, 'lfo1.shape': 'square', 'mod1.amt': 0.5 });
  assert.deepEqual(plain(recipeJudgeAll(fiddled, full)), []);
  // つないだままなら、音が揺れるのでズレ
  const wired = pluckPatch({ 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5 });
  assert.notDeepEqual(plain(recipeJudgeAll(wired, full)), []);
});

test('クラシック波形どうしのとき、WT位置は音に出ないのでズレにしない', () => {
  const full = recipeFullTarget(PLUCK);
  assert.deepEqual(plain(recipeJudgeAll(pluckPatch({ 'oscA.wtPos': 0.7 }), full)), []);
  // WTベーシックで同じ音（ノコギリの位置）を作った場合も、位置の違いをズレにしない
  assert.deepEqual(plain(recipeJudgeAll(pluckPatch({ 'oscA.wave': 'wt.basic', 'oscA.wtPos': 0.667 }), full)), []);
});

test('サステインが100%どうしのとき、ディケイは音に出ないのでズレにしない', () => {
  const organ = { init: {}, target: { 'ampEnv.sustain': 1, 'filter.cutoff': 3000 } };
  const full = recipeFullTarget(organ);
  const patch = Object.assign(defaultPatch(), organ.target, { 'ampEnv.decay': 2.5 });
  assert.deepEqual(plain(recipeJudgeAll(patch, full)), []);
  // サステインが下がっていれば、ディケイは音に出るのでズレ
  const audible = Object.assign(defaultPatch(), { 'ampEnv.sustain': 0.8, 'filter.cutoff': 3000, 'ampEnv.decay': 2.5 });
  assert.deepEqual(plain(recipeJudgeAll(audible, recipeFullTarget({ init: {}, target: { 'filter.cutoff': 3000 } }))), ['ampEnv']);
});

// ---- 耳では区別できない違い（LFOは鍵盤を押しても最初から揺れ直さないので、揺れの始まりの位置は音の違いにならない） ----

function wobblePatch(extra) {
  return Object.assign(defaultPatch(), {
    'filter.cutoff': 500, 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.6, 'lfo1.rateHz': 3,
  }, extra);
}
const WOBBLE_FULL = recipeFullTarget({ init: {}, target: {
  'filter.cutoff': 500, 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.6, 'lfo1.rateHz': 3,
} });

test('LFOのサインと三角は、どちらもなめらかな往復で聴き分けにくいので、同じ音として扱う', () => {
  assert.deepEqual(plain(recipeJudgeAll(wobblePatch({ 'lfo1.shape': 'tri' }), WOBBLE_FULL)), []);
  // 矩形やノコギリは揺れ方が違うので、ズレ
  assert.deepEqual(plain(recipeJudgeAll(wobblePatch({ 'lfo1.shape': 'square' }), WOBBLE_FULL)), ['lfo1']);
  assert.deepEqual(plain(recipeJudgeAll(wobblePatch({ 'lfo1.shape': 'saw' }), WOBBLE_FULL)), ['lfo1']);
});

test('揺れの深さの向き（プラス・マイナス）は、ノコギリ以外では揺れの始まりがずれるだけなので、同じ音として扱う', () => {
  assert.deepEqual(plain(recipeJudgeAll(wobblePatch({ 'mod1.amt': -0.6 }), WOBBLE_FULL)), []);
  // 大きさが違えば、向きに関係なくズレ
  assert.deepEqual(plain(recipeJudgeAll(wobblePatch({ 'mod1.amt': -0.2 }), WOBBLE_FULL)), ['mod']);
});

test('ノコギリのLFOは、深さの向きで「上がっていく」と「下がっていく」が入れ替わるので、向きも見る', () => {
  const laserTarget = { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': -1, 'lfo1.shape': 'saw', 'lfo1.rateHz': 4 };
  const full = recipeFullTarget({ init: {}, target: laserTarget });
  const falling = Object.assign(defaultPatch(), laserTarget);
  assert.deepEqual(plain(recipeJudgeAll(falling, full)), []);
  assert.deepEqual(plain(recipeJudgeAll(Object.assign({}, falling, { 'mod1.amt': 1 }), full)), ['mod']);
});

test('同じ高さになる別の合わせ方（オクターブ -1 と 半音 -12）は、同じ音として扱う', () => {
  const full = recipeFullTarget({ init: {}, target: { 'oscA.wave': 'square', 'oscA.octave': -1 } });
  const bySemi = Object.assign(defaultPatch(), { 'oscA.wave': 'square', 'oscA.semi': -12 });
  assert.deepEqual(plain(recipeJudgeAll(bySemi, full)), []);
  // 半音1つ違えば、別の高さ
  assert.deepEqual(plain(recipeJudgeAll(Object.assign({}, bySemi, { 'oscA.semi': -11 }), full)), ['oscA']);
});

test('高さの合計は、課題ごとの許容幅で比べる（チューニングは±8セントまで）', () => {
  const full = recipeFullTarget({ init: { 'oscA.semi': 4, 'oscA.fine': -35 }, target: { 'oscA.semi': 0, 'oscA.fine': 0 } });
  const judge = (overrides) => plain(recipeJudgeAll(Object.assign(defaultPatch(), overrides), full, 0.04));
  // 半音+1とファイン-100は、ちょうど元の高さ
  assert.deepEqual(judge({ 'oscA.semi': 1, 'oscA.fine': -100 }), []);
  assert.deepEqual(judge({ 'oscA.semi': 1, 'oscA.fine': -92 }), []);
  assert.deepEqual(judge({ 'oscA.semi': 1, 'oscA.fine': -90 }), ['oscA']);
});

test('高さの合否は合計で決める: 同じだけずれた音は、どのノブで作っても同じ結果になる（半音-1 と ファイン-100）', () => {
  // ノブごとに比べると、半音1つのずれ（回転量 1/24）は許容幅の内側、ファイン100セントのずれは外側になり、
  // 同じ高さの音なのに合否が分かれていた（Codex の監査の指摘）
  const full = recipeFullTarget({ init: {}, target: { 'oscA.wave': 'square' } });
  const judge = (overrides) => plain(recipeJudgeAll(Object.assign(defaultPatch(), { 'oscA.wave': 'square' }, overrides), full));
  assert.deepEqual(judge({ 'oscA.semi': -1 }), ['oscA'], '半音1つ低い音が合格している');
  assert.deepEqual(judge({ 'oscA.fine': -100 }), ['oscA']);
  assert.deepEqual(judge({ 'oscA.semi': 1 }), ['oscA'], '半音1つ高い音が合格している');
  assert.deepEqual(judge({ 'oscA.octave': 1, 'oscA.semi': -11 }), ['oscA'], '別のノブの組み合わせで作った、半音1つ高い音が合格している');
  // 許容幅（既定は ±12セント）の内側は、どのノブで作っても合格
  assert.deepEqual(judge({ 'oscA.fine': 12 }), []);
  assert.deepEqual(judge({ 'oscA.semi': 1, 'oscA.fine': -90 }), []);
  assert.deepEqual(judge({ 'oscA.fine': 13 }), ['oscA']);
  assert.deepEqual(judge({ 'oscA.semi': 1, 'oscA.fine': -87 }), ['oscA']);
});

test('高さの近さも合計で決まる: 同じだけずれた音は同じ近さ、ずれが小さいほど近い', () => {
  const full = recipeFullTarget({ init: {}, target: { 'oscA.wave': 'square' } });
  const near = (overrides) => recipeBlockCloseness(Object.assign(defaultPatch(), { 'oscA.wave': 'square' }, overrides), full, 'oscA');
  assert.equal(near({ 'oscA.semi': -1 }), near({ 'oscA.fine': -100 }));
  assert.equal(near({ 'oscA.octave': 1 }), near({ 'oscA.semi': 12 }));
  assert.ok(near({ 'oscA.fine': -30 }) > near({ 'oscA.fine': -60 }));
  assert.ok(near({ 'oscA.fine': -60 }) > near({ 'oscA.semi': -1 }));
  assert.equal(near({}), 1);
  assert.equal(near({ 'oscA.octave': -1, 'oscA.semi': 12 }), 1);
});

test('高さの言い換えは、お手本のファインが端に近くても、ずれを許容幅の内側に丸め込まない', () => {
  // お手本のファインが +95 のとき、+20セント高い音を「端（+100）で止める」と、差が5セントになって合格してしまう
  const full = recipeFullTarget({ init: {}, target: { 'oscA.fine': 95 } });
  const judge = (overrides) => plain(recipeJudgeAll(Object.assign(defaultPatch(), overrides), full));
  assert.deepEqual(judge({ 'oscA.fine': 95 }), []);
  assert.deepEqual(judge({ 'oscA.semi': 1, 'oscA.fine': 15 }), ['oscA']);
  assert.deepEqual(judge({ 'oscA.semi': 1, 'oscA.fine': -5 }), []);
});

test('高さが大きくずれているときも、合計のずれが小さくなれば「近づいた」と分かる（答え合わせの勢いの表示）', () => {
  // ずれを全部ファインに寄せるだけだと、半音1つ以上のずれはどれも同じ距離になり、2オクターブ違いから1オクターブ違いへ
  // 近づいても「ほぼ同じ」と出てしまう。ファインに入りきらないぶんは、半音・オクターブの距離として残す
  const full = recipeFullTarget({ init: {}, target: { 'oscA.wave': 'square' } });
  const dist = (overrides) => recipeTotalDistance(Object.assign(defaultPatch(), { 'oscA.wave': 'square' }, overrides), full);
  assert.ok(dist({ 'oscA.octave': 2 }) > dist({ 'oscA.octave': 1 }), '2オクターブ違いと1オクターブ違いが、同じ距離になっている');
  assert.ok(dist({ 'oscA.octave': 1 }) > dist({ 'oscA.semi': 5 }));
  assert.ok(dist({ 'oscA.semi': 5 }) > dist({ 'oscA.semi': 1 }));
  assert.ok(dist({ 'oscA.semi': 1 }) > dist({ 'oscA.fine': 40 }));
  assert.ok(dist({ 'oscA.fine': 40 }) > dist({}));
  // 同じ高さなら、どのノブで作っても同じ距離
  assert.equal(dist({ 'oscA.octave': 1 }), dist({ 'oscA.semi': 12 }));
  assert.equal(dist({ 'oscA.octave': -1, 'oscA.semi': 5 }), dist({ 'oscA.semi': -7 }));
  // 低いほうへのずれも同じ
  assert.ok(dist({ 'oscA.octave': -2 }) > dist({ 'oscA.octave': -1 }));
});

// ---- 2回目の監査の指摘: 高さの距離を1本の物差しにする ----

test('高さの距離: 100セントまではファインの回転量と同じ、それより上は対数でゆっくり増える', () => {
  const d = ctx.recipePitchDistance;
  assert.equal(d(0), 0);
  assert.ok(Math.abs(d(12) - 0.06) < 1e-9, '12セント = 許容幅0.06の境目');
  assert.ok(Math.abs(d(100) - 0.5) < 1e-9);
  assert.equal(d(-100), d(100), '高いほう・低いほうで同じ距離');
  // 大きくずれているときも、近づけば距離が縮む（頭打ちにしない）
  assert.ok(d(101) > d(100) && d(165) > d(101) && d(365) > d(165) && d(1200) > d(365) && d(2400) > d(1200));
  assert.ok(d(4800) <= 1 && d(9600) === 1);
});

test('答え合わせの勢い: 同じ高さの音は、どのノブで作っても前回と同じ距離になる（チューニング）', () => {
  // 勢い（近づいた・遠ざかった）は課題のノブで数えるが、高さはお手本の全体から合計で求める。
  // 課題のノブ（半音・ファイン）だけで比べると、同じ高さでも「遠ざかった」と出ていた
  const recipe = { init: { 'oscA.semi': 4, 'oscA.fine': -35 }, target: { 'oscA.semi': 0, 'oscA.fine': 0 }, tol: 0.04 };
  const full = recipeFullTarget(recipe);
  const dist = (overrides) => recipeTotalDistance(Object.assign(defaultPatch(), overrides), recipe.target, recipe.tol, full);
  assert.equal(dist({ 'oscA.fine': 10 }), dist({ 'oscA.semi': 1, 'oscA.fine': -90 }));
  assert.ok(dist({ 'oscA.fine': 10 }) > 0);
  assert.equal(dist({ 'oscA.semi': 1, 'oscA.fine': -100 }), 0, '同じ高さなのに、距離が0でない');
  // 開始時（+365セント）から近づけていくと、距離が縮み続ける
  assert.ok(dist({ 'oscA.semi': 4, 'oscA.fine': -35 }) > dist({ 'oscA.semi': 2, 'oscA.fine': -35 }));
  assert.ok(dist({ 'oscA.semi': 2, 'oscA.fine': -35 }) > dist({ 'oscA.semi': 1 }));
  assert.ok(dist({ 'oscA.semi': 1 }) > dist({ 'oscA.fine': 30 }));
  // 課題に高さのノブがオクターブしか無いときも、高さのずれは勢いに数える
  const bass = { init: {}, target: { 'oscA.octave': -1 } };
  const bassFull = recipeFullTarget(bass);
  const bassDist = (overrides) => recipeTotalDistance(Object.assign(defaultPatch(), overrides), bass.target, undefined, bassFull);
  assert.ok(bassDist({ 'oscA.octave': 1 }) > bassDist({ 'oscA.octave': 0 }));
  assert.equal(bassDist({ 'oscA.semi': -12 }), 0);
});

test('近さの枠: 課題の許容幅で決まる（不合格なのに、いちばん太い枠にならない）', () => {
  const recipe = { init: {}, target: { 'oscA.semi': 0, 'oscA.fine': 0 }, tol: 0.04 };
  const full = recipeFullTarget(recipe);
  const near = (overrides) => recipeBlockCloseness(Object.assign(defaultPatch(), overrides), full, 'oscA', recipe.tol);
  // ±8セントまでが合格。+10セントは不合格なので、近さは1より小さい
  assert.deepEqual(plain(recipeJudgeAll(Object.assign(defaultPatch(), { 'oscA.fine': 10 }), full, recipe.tol)), ['oscA']);
  assert.ok(near({ 'oscA.fine': 10 }) < 1);
  assert.equal(near({ 'oscA.fine': 8 }), 1);
  // 大きなずれから近づけていくと、枠が太くなり続ける
  assert.ok(near({ 'oscA.semi': 4, 'oscA.fine': -35 }) < near({ 'oscA.semi': 2, 'oscA.fine': -35 }));
  assert.ok(near({ 'oscA.semi': 2, 'oscA.fine': -35 }) < near({ 'oscA.semi': 1 }));
  assert.ok(near({ 'oscA.semi': 1 }) < near({ 'oscA.fine': 30 }));
});

test('具体的なヒントの出し分け: 課題のノブが合っていて、課題に出てこないノブだけがずれているブロックを見分ける', () => {
  // 「はじける音」で、波形は合っているのに半音だけ動かした人に「波形を矩形にしてみて」と出していた
  const recipe = { init: {}, target: { 'oscA.wave': 'square', 'ampEnv.sustain': 0, 'ampEnv.decay': 0.1 } };
  const solved = Object.assign(defaultPatch(), recipe.target);
  const kind = (overrides, block) => ctx.recipeBlockHintKind(Object.assign({}, solved, overrides), recipe, block);
  assert.equal(kind({ 'oscA.semi': 1 }, 'oscA'), 'extra');
  assert.equal(kind({ 'oscA.level': 0.3 }, 'oscA'), 'extra');
  assert.equal(kind({ 'oscA.wave': 'saw' }, 'oscA'), 'target');
  assert.equal(kind({ 'oscA.wave': 'saw', 'oscA.semi': 1 }, 'oscA'), 'target', '課題のノブもずれているときは、課題のヒントを出す');
  assert.equal(kind({ 'ampEnv.attack': 1 }, 'ampEnv'), 'extra');
  assert.equal(kind({ 'ampEnv.sustain': 0.5 }, 'ampEnv'), 'target');
  // 課題に出てこないブロックは、いつも「動かさない」ほう
  assert.equal(kind({ 'filter.cutoff': 500 }, 'filter'), 'extra');
  // 課題に高さのノブ（オクターブ）があるときの高さのずれは、課題のノブのずれ
  const bass = { init: {}, target: { 'oscA.wave': 'square', 'oscA.octave': -1 } };
  assert.equal(ctx.recipeBlockHintKind(Object.assign(defaultPatch(), bass.target, { 'oscA.semi': 1 }), bass, 'oscA'), 'target');
});

test('ENV2のサステインが100%なら、押している間に効かないディケイの違いを数えない', () => {
  const full = { ...defaultPatch(), 'env2.sustain': 1, 'env2.attack': 1.2,
    'mod3.src': 'env2', 'mod3.dst': 'filter.cutoff', 'mod3.amt': 0.6 };
  assert.deepEqual(plain(recipeJudgeAll({ ...full, 'env2.decay': 3 }, full)), []);
  const falling = { ...full, 'env2.sustain': 0.4 };
  assert.ok(recipeJudgeAll({ ...falling, 'env2.decay': 3 }, falling).includes('env2'));
});
