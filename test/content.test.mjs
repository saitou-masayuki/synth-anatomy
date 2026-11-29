import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// レシピコンテンツとエンジン定義の整合性を機械検証する。
// 「コンテンツの数値の矛盾はテストが検出する」のがこのプロジェクトの運用方針
const ctx = createContext({});
for (const file of ['../content-params.js', '../wavetables.js', '../mod-engine.js', '../recipe-engine.js', '../content-recipes.js']) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
const {
  PARAMS, RECIPES, paramById, defaultPatch, recipeTargetBlocks, recipeJudgeAll, recipeBlockCloseness, recipeFullTarget,
  recipeParamDistance,
} = ctx;

function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

// 値がパラメーター定義の範囲内かを検証するヘルパー
function assertValidValue(id, v, where) {
  const def = paramById(id);
  assert.ok(def, `${where}: 未定義のパラメーター ${id}`);
  assert.equal(def.phase, 1, `${where}: ${id} はPhase 1で使えない`);
  if (def.type === 'enum') {
    assert.ok(def.values.some((o) => o.v === v), `${where}: ${id} の不正な値 ${v}`);
  } else if (def.type === 'float' || def.type === 'int') {
    assert.ok(typeof v === 'number' && v >= def.min && v <= def.max, `${where}: ${id}=${v} が範囲外`);
  }
}

// ---- 基本構造 ----

test('レシピが存在し、必須フィールドを持つ', () => {
  assert.ok(Array.isArray(RECIPES) && RECIPES.length >= 5);
  const ids = RECIPES.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'レシピIDが重複');
  for (const r of RECIPES) {
    assert.ok(r.title && r.goal, `${r.id}: title/goalがない`);
    assert.ok([1, 2, 3].includes(r.difficulty), `${r.id}: difficultyが不正`);
    assert.ok(Array.isArray(r.audition.notes) && r.audition.notes.length > 0, `${r.id}: auditionがない`);
    assert.ok(r.audition.dur > 0, `${r.id}: audition.durが不正`);
    assert.ok(r.approach && r.approach.length > 0, `${r.id}: approach（ヒント段階1）がない`);
    assert.ok(r.insight && r.insight.length > 0, `${r.id}: insight（完成後の一言）がない`);
    assert.ok(Object.keys(r.target).length > 0, `${r.id}: targetが空`);
  }
});

test('レシピの全パラメーター値が定義の範囲内', () => {
  for (const r of RECIPES) {
    for (const [id, v] of Object.entries(r.init)) assertValidValue(id, v, `${r.id}.init`);
    for (const [id, v] of Object.entries(r.target)) assertValidValue(id, v, `${r.id}.target`);
  }
});

test('blockHints: targetが関わる全ブロックぶんのヒントが過不足なく用意されている', () => {
  for (const r of RECIPES) {
    const blocks = plain(recipeTargetBlocks(r.target)).sort();
    const hintBlocks = Object.keys(r.blockHints).sort();
    assert.deepEqual(hintBlocks, blocks, `${r.id}: blockHintsがtargetのブロック集合と一致しない`);
    for (const [block, text] of Object.entries(r.blockHints)) {
      assert.ok(text && text.length > 0, `${r.id}.${block}: ヒント文言が空`);
    }
  }
});

test('恒等性: init+targetを適用すると答え合わせで完全一致（全ブロックでcloseness=1・ズレ0件）', () => {
  for (const r of RECIPES) {
    const initFull = Object.assign(defaultPatch(), r.init);
    const patch = Object.assign({}, initFull, r.target);
    assert.deepEqual(plain(recipeJudgeAll(patch, r.target)), [], `${r.id}: targetそのものが答え合わせに通らない`);
    for (const block of recipeTargetBlocks(r.target)) {
      assert.equal(recipeBlockCloseness(patch, r.target, block), 1, `${r.id}.${block}: 完全一致でcloseness≠1`);
    }
  }
});

test('レシピのinitはtargetからじゅうぶん離れている（挑戦として成立する）', () => {
  // targetの値をそのまま初期状態にしてしまうと「答え合わせ」が挑戦なしで通ってしまう。
  // 既定パッチ+initがtargetと一致していない（＝最低1ブロックはズレている）ことを保証する
  for (const r of RECIPES) {
    const initFull = Object.assign(defaultPatch(), r.init);
    const offBlocks = recipeJudgeAll(initFull, r.target);
    assert.ok(offBlocks.length > 0, `${r.id}: 開始状態が既にtargetと一致しており、挑戦にならない`);
  }
});

test('レシピのtol（任意の許容誤差上書き）は妥当な範囲にある', () => {
  for (const r of RECIPES) {
    if (r.tol === undefined) continue;
    assert.ok(typeof r.tol === 'number' && r.tol > 0 && r.tol < 0.2, `${r.id}: tol=${r.tol} が不正`);
    // tolを狭めた課題は、initがその狭いtolでも挑戦として成立していること
    const initFull = Object.assign(defaultPatch(), r.init);
    assert.ok(plain(recipeJudgeAll(initFull, r.target, r.tol)).length > 0, `${r.id}: tol指定でも開始状態が一致`);
  }
});

test('チューニング課題: ±8セントは合格し、±9セントと±1半音は不合格', () => {
  const r = RECIPES.find((recipe) => recipe.id === 'tune-up');
  assert.ok(r, 'tune-upレシピがない');
  const judge = (overrides) => plain(recipeJudgeAll(
    Object.assign(defaultPatch(), r.target, overrides), r.target, r.tol,
  ));

  for (const fine of [-8, 8]) {
    assert.deepEqual(judge({ 'oscA.fine': fine }), [], `${fine}セントは許容範囲内`);
  }
  for (const fine of [-9, 9]) {
    assert.deepEqual(judge({ 'oscA.fine': fine }), ['oscA'], `${fine}セントは許容範囲外`);
  }
  for (const semi of [-1, 1]) {
    assert.deepEqual(judge({ 'oscA.semi': semi }), ['oscA'], `${semi}半音は許容範囲外`);
  }
});

test('レシピのaudition.notesは有効なMIDIノート番号', () => {
  for (const r of RECIPES) {
    for (const n of r.audition.notes) {
      assert.ok(Number.isInteger(n) && n >= 12 && n <= 108, `${r.id}: 不正なノート ${n}`);
    }
  }
});

test('レシピは純粋データ（関数や undefined を含まない）', () => {
  // JSON に通した結果どうしを比べるだけでは、関数や undefined が混ざっていても通ってしまうので、中までたどる
  const check = (value, path) => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number') { assert.ok(Number.isFinite(value), `${path}: 数が有限でない`); return; }
    assert.equal(typeof value, 'object', `${path}: ${typeof value} はデータに入れられない`);
    if (Array.isArray(value)) { value.forEach((v, i) => check(v, `${path}[${i}]`)); return; }
    assert.equal(Object.getPrototypeOf(Object.getPrototypeOf(value)), null, `${path}: プレーンなオブジェクトではない`);
    for (const [k, v] of Object.entries(value)) check(v, `${path}.${k}`);
  };
  check(RECIPES, 'RECIPES');
});

// ---- お手本の全体との突き合わせ（画面の答え合わせはこちらを使う） ----

test('お手本の全体と突き合わせても、解いた状態はズレなし・開始状態はズレあり', () => {
  for (const r of RECIPES) {
    const full = recipeFullTarget(r);
    const start = Object.assign(defaultPatch(), r.init);
    const solved = Object.assign({}, start, r.target);
    assert.deepEqual(plain(recipeJudgeAll(solved, full, r.tol)), [], `${r.id}: 解いた状態が合格しない`);
    assert.ok(plain(recipeJudgeAll(start, full, r.tol)).length > 0, `${r.id}: 開始状態が合格してしまう`);
  }
});

test('課題のどのつまみも答え合わせに効いている（1つだけ開始時の値に戻すと、ズレになる）', () => {
  // 「音に出ない違い」の言い換えが、課題で動かすつまみの違いまで飲み込んでいないことを確かめる
  for (const r of RECIPES) {
    const full = recipeFullTarget(r);
    const start = Object.assign(defaultPatch(), r.init);
    const solved = Object.assign({}, start, r.target);
    for (const id of Object.keys(r.target)) {
      // 開始時の値が、もともと目標の許容幅の内側にあるつまみ（仕上げの微調整）は、戻しても合格のままでよい
      const tol = r.tol === undefined ? 0.06 : r.tol;
      if (recipeParamDistance(id, start[id], r.target[id]) <= tol) continue;
      // LFOのサインと三角は、耳で聴き分けにくいので同じ音として扱うと決めている（recipe-engine.js の決まり5）
      const smooth = (v) => v === 'sine' || v === 'tri';
      if (id === 'lfo1.shape' && smooth(start[id]) && smooth(r.target[id])) continue;
      const oneBack = Object.assign({}, solved, { [id]: start[id] });
      assert.ok(plain(recipeJudgeAll(oneBack, full, r.tol)).length > 0, `${r.id}: ${id} を戻しても合格してしまう`);
    }
  }
});

test('お手本の音は、音が出て聴き分けられる状態になっている', () => {
  // お手本そのものが無音・ほぼ無音では、再現のしようがない
  for (const r of RECIPES) {
    const full = recipeFullTarget(r);
    assert.ok(full['oscA.level'] >= 0.3, `${r.id}: お手本のOSCのレベルが小さすぎる`);
    if (full['filter.type'] === 'hp12') assert.ok(full['filter.cutoff'] <= 5000, `${r.id}: ハイパスのカットオフが高すぎて音がほぼ消える`);
    if (full['filter.type'] === 'bp12') assert.ok(full['filter.cutoff'] >= 150 && full['filter.cutoff'] <= 6000, `${r.id}: バンドパスのカットオフが端すぎる`);
  }
});

test('お手本がウェーブテーブルのとき、基本波形と同じ音になる位置に止めない', () => {
  // パルスの0%は矩形、倍音の0%はサインと同じ音。そこをお手本にすると、同じ音を基本波形でも作れてしまい、
  // 「同じ音なのに不正解」になる（WT位置をLFOで揺らすお手本は、音色が動くので当てはまらない）
  for (const r of RECIPES) {
    const full = recipeFullTarget(r);
    if (!ctx.wtIsTable(full['oscA.wave'])) continue;
    const moving = full['mod1.src'] === 'lfo1' && full['mod1.dst'] === 'oscA.wtPos' && !!full['mod1.amt'];
    if (moving) continue;
    assert.equal(ctx.wtClassicAt(full['oscA.wave'], full['oscA.wtPos'], 0.3), null, `${r.id}: 基本波形と同じ音の位置がお手本になっている`);
  }
});
