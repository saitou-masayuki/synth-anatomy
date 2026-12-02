import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// クエストの内容（章・手順・説明）が、この音源で本当に成り立つかを機械検証する。
// 「コンテンツの数値の矛盾はテストが検出する」のがこのプロジェクトの運用方針
const ctx = createContext({});
for (const file of ['../content-params.js', '../wavetables.js', '../mod-engine.js', '../recipe-engine.js', '../content-recipes.js',
  '../quest-engine.js', '../content-quests.js']) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
const {
  RECIPES, QUEST_CHAPTERS, QUESTS, paramById, resolveModRoutes, recipeParamDistance,
  questWalk, questFinalPatch, questFirstUnmetStep, questStepMet, questCondMet, questPathView, questRank,
} = ctx;

function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

const KIND_ORDER = { learn: 0, guide: 1, challenge: 2 };
// 道のりの順に進めたとき、ランクが上がる位置（設計書の表と同じ内容。実物から計算した値を写す）
const EXPECTED_RANK_UPS = [
  'E→D 1本目 1-1 osc-hello 1点',
  'D→C 15本目 3-1 env-attack 25点',
  'C→B 31本目 4-9 wobble 58点',
  'B→A 48本目 5-13 open-pad 100点',
  'A→S 67本目 7-9 busy-tone 148点',
];
const STEP_QUESTS = () => QUESTS.filter((q) => q.kind === 'learn' || q.kind === 'guide');
const where = (q, i) => `${q.id} ステップ${i + 1}`;
// 画面に直接のつまみが無いパラメーター（「LFO1をノブにつなぐ」ボタンで操作する）
const ASSIGN_ONLY = Object.keys(ctx.MOD_SOURCE).flatMap((s) => [s + '.src', s + '.dst']);
// 配線の行き先 → 配線するときにクリックするノブ（画面と同じく、content-params.js の MOD_DESTS から取る）
const DEST_KNOB = Object.fromEntries(ctx.MOD_DESTS.map((d) => [d.id, d.knob]));

function paramConds(step) {
  return step.done.filter((c) => !c.ev);
}

// ---- 基本構造 ----

test('章とクエストが存在し、IDが重複しない', () => {
  assert.ok(Array.isArray(QUEST_CHAPTERS) && QUEST_CHAPTERS.length >= 3);
  assert.ok(Array.isArray(QUESTS) && QUESTS.length >= 15);
  const chapterIds = QUEST_CHAPTERS.map((c) => c.id);
  assert.equal(new Set(chapterIds).size, chapterIds.length, '章IDが重複');
  const questIds = QUESTS.map((q) => q.id);
  assert.equal(new Set(questIds).size, questIds.length, 'クエストIDが重複');
  for (const c of QUEST_CHAPTERS) {
    assert.ok(c.title && c.tag && c.tag.length <= 6, `${c.id}: 章の題名または6字以内の tag がない`);
  }
});

test('すべてのクエストが、存在する章に属し、種類が正しい', () => {
  const chapterIds = new Set(QUEST_CHAPTERS.map((c) => c.id));
  for (const q of QUESTS) {
    assert.ok(chapterIds.has(q.chapter), `${q.id}: 章 ${q.chapter} が存在しない`);
    assert.ok(q.kind in KIND_ORDER, `${q.id}: 種類 ${q.kind} が不正`);
  }
  // 道のりの総数がクエスト数と一致する = 地図に載らないクエストが無い
  assert.equal(questPathView(QUEST_CHAPTERS, QUESTS, {}).total, QUESTS.length);
});

test('どの章にも、やさしい段（実験）から再現までの階段がそろっている', () => {
  for (const c of QUEST_CHAPTERS) {
    const kinds = QUESTS.filter((q) => q.chapter === c.id).map((q) => q.kind);
    assert.ok(kinds.includes('learn'), `${c.id}: 実験が無い`);
    assert.ok(kinds.includes('challenge'), `${c.id}: 再現が無い`);
  }
});

test('各章の教材は「実験 → レシピ → 再現」の順で、追加分も実験から始まる', () => {
  for (const c of QUEST_CHAPTERS) {
    const inChapter = QUESTS.filter((q) => q.chapter === c.id);
    for (let i = 1; i < inChapter.length; i++) {
      if (inChapter[i].catalog !== inChapter[i - 1].catalog) {
        assert.ok(inChapter[i].catalog > (inChapter[i - 1].catalog || 0));
        assert.equal(inChapter[i].kind, 'learn');
        continue;
      }
      assert.ok(KIND_ORDER[inChapter[i].kind] >= KIND_ORDER[inChapter[i - 1].kind],
        `${c.id}: ${inChapter[i - 1].id} → ${inChapter[i].id} で、やさしい段が後ろに来ている`);
    }
    const difficulties = inChapter.filter((q) => q.kind === 'challenge')
      .map((q) => RECIPES.find((r) => r.id === q.recipe).difficulty);
    assert.deepEqual(difficulties, difficulties.slice().sort((a, b) => a - b), `${c.id}: 再現が難しさの順になっていない`);
  }
});

test('道のりの最初の一歩は実験（いちばんやさしい段）で、最後はいちばん難しいランクで終わる', () => {
  const view = questPathView(QUEST_CHAPTERS, QUESTS, {});
  assert.equal(view.next.kind, 'learn');
  const lastRow = view.rows[view.rows.length - 1];
  const last = lastRow.cells[lastRow.cells.length - 1].quest;
  assert.equal(questRank(last, RECIPES), 'S');
});

// ---- 再現クエスト（既存の課題をそのまま使う） ----

test('再現クエストは、存在する課題を指し、IDが課題のIDと同じ（以前の進み具合がそのまま数えられる）', () => {
  for (const q of QUESTS.filter((x) => x.kind === 'challenge')) {
    assert.ok(RECIPES.some((r) => r.id === q.recipe), `${q.id}: 課題 ${q.recipe} が存在しない`);
    assert.equal(q.id, q.recipe, `${q.id}: クエストIDと課題IDが違う`);
    assert.equal(q.steps, undefined, `${q.id}: 再現クエストに手順を書いてはいけない`);
  }
});

test('公開済みの課題IDは変えない（変えると、利用者の端末にある完了記録が消える）', () => {
  // 2026-11-29 より前から公開している11課題。完了記録（settings.recipesDone）の鍵なので、ここに固定する
  const published = ['pluck', 'round-bass', 'thin-hp', 'radio', 'tremolo', 'wobble', 'random-wah', 'vibrato-lead', 'tune-up', 'siren', 'wt-pad'];
  const challengeIds = QUESTS.filter((q) => q.kind === 'challenge').map((q) => q.id);
  for (const id of published) {
    assert.ok(challengeIds.includes(id), `${id}: 公開済みの課題が再現クエストから消えている（IDを変えた？）`);
  }
});

test('すべての課題（レシピ）が、どこかの章にちょうど1回ずつ置かれている', () => {
  const placed = QUESTS.filter((q) => q.kind === 'challenge').map((q) => q.recipe).sort();
  assert.deepEqual(placed, RECIPES.map((r) => r.id).sort());
});

// ---- 実験・レシピの手順 ----

test('実験・レシピは、題名・ねらい・導入・試聴フレーズ・手順・持ち帰りの一言を持つ', () => {
  for (const q of STEP_QUESTS()) {
    assert.ok(q.title && q.goal && q.intro && q.insight, `${q.id}: title / goal / intro / insight のどれかがない`);
    assert.ok(Array.isArray(q.audition.notes) && q.audition.notes.length > 0, `${q.id}: audition がない`);
    for (const n of q.audition.notes) {
      assert.ok(Number.isInteger(n) && n >= 12 && n <= 108, `${q.id}: 不正なノート ${n}`);
    }
    assert.ok(q.audition.dur > 0, `${q.id}: audition.dur が不正`);
    assert.ok(q.audition.notes.length * (q.audition.dur + 0.08) <= 8, `${q.id}: 試聴フレーズが長すぎる（8秒まで）`);
    const [min, max] = q.kind === 'learn' ? [2, 6] : [3, 8];
    assert.ok(q.steps.length >= min && q.steps.length <= max, `${q.id}: ステップ数 ${q.steps.length} が ${min}〜${max} の外`);
  }
});

test('各ステップは、指示・完了後の説明・完了条件を持ち、画面に収まる長さである', () => {
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      assert.ok(step.say && step.learned, `${where(q, i)}: say / learned がない`);
      assert.ok(step.say.length <= 64, `${where(q, i)}: 指示が長すぎる（${step.say.length}字）`);
      assert.ok(step.learned.length <= 150, `${where(q, i)}: 説明が長すぎる（${step.learned.length}字）`);
      assert.ok(Array.isArray(step.done) && step.done.length > 0, `${where(q, i)}: 完了条件がない`);
      if (step.watch !== undefined) {
        assert.ok(['oscA', 'filter', 'ampEnv', 'master'].includes(step.watch), `${where(q, i)}: watch=${step.watch} が不正`);
      }
    });
  }
});

test('つまみを操作するステップは、必ず音を鳴らして確かめる。指示の文にも、鳴らすことを書く', () => {
  // 鳴らさないと先へ進まないのに、指示に「弾こう」が無いと、何をすれば完了になるのかが分からない
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      const needsPlay = step.done.some((c) => c.ev === 'play');
      if (paramConds(step).length > 0) assert.ok(needsPlay, `${where(q, i)}: つまみを操作するのに、鳴らして確かめる条件が無い`);
      if (needsPlay) assert.match(step.say, /[弾鳴聴]/, `${where(q, i)}: 鳴らす条件があるのに、指示に「弾く・鳴らす・聴く」が無い`);
    });
  }
});

test('完了条件は、つまみの型に合った比べ方と、範囲内の値を使う', () => {
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      for (const c of step.done) {
        if (c.ev) {
          assert.equal(c.ev, 'play', `${where(q, i)}: 未知の出来事 ${c.ev}`);
          continue;
        }
        const def = paramById(c.id);
        assert.ok(def && def.phase === 1, `${where(q, i)}: 使えないパラメーター ${c.id}`);
        if (def.type === 'enum') {
          assert.equal(c.op, 'is', `${where(q, i)}: 選択肢 ${c.id} は is で比べる`);
          assert.ok(def.values.some((o) => o.v === c.value), `${where(q, i)}: ${c.id} の不正な値 ${c.value}`);
        } else {
          const ops = def.type === 'int' ? ['is', 'lte', 'gte'] : ['lte', 'gte', 'near'];
          assert.ok(ops.includes(c.op), `${where(q, i)}: ${c.id}（${def.type}）に ${c.op} は使えない`);
          assert.ok(typeof c.value === 'number' && c.value >= def.min && c.value <= def.max,
            `${where(q, i)}: ${c.id}=${c.value} が範囲外`);
        }
        if (c.tol !== undefined) {
          assert.ok(c.op === 'near' && c.tol > 0 && c.tol < 0.2, `${where(q, i)}: tol=${c.tol} が不正`);
        }
      }
    });
  }
});

test('見本で止める位置（show）は「以下・以上」の条件だけに書き、同じつまみの条件をすべて満たす', () => {
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      for (const c of paramConds(step)) {
        if (c.show === undefined) continue;
        assert.ok(c.op === 'lte' || c.op === 'gte',
          `${where(q, i)}: show は lte / gte にだけ書く（near / is は value がそのまま止まる位置になる）`);
        const def = paramById(c.id);
        assert.ok(typeof c.show === 'number' && c.show >= def.min && c.show <= def.max,
          `${where(q, i)}: ${c.id} の show=${c.show} が範囲外`);
        const probe = Object.assign(plain(ctx.defaultPatch()), { [c.id]: c.show });
        for (const other of paramConds(step).filter((o) => o.id === c.id)) {
          assert.ok(questCondMet(other, probe), `${where(q, i)}: ${c.id} の show=${c.show} が条件（${other.op} ${other.value}）を満たさない`);
        }
      }
    });
  }
});

test('範囲で判定するステップ（以上と以下の組）は、見本が端ではなく範囲の中で止まるよう show を持つ', () => {
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      const byId = {};
      for (const c of paramConds(step)) (byId[c.id] = byId[c.id] || []).push(c);
      for (const [id, conds] of Object.entries(byId)) {
        if (!(conds.some((c) => c.op === 'lte') && conds.some((c) => c.op === 'gte'))) continue;
        assert.ok(conds.some((c) => c.show !== undefined), `${where(q, i)}: ${id} は範囲で判定しているが show が無い`);
      }
    });
  }
});

test('開始時の状態（init）の値が、定義の範囲内にある', () => {
  for (const q of STEP_QUESTS()) {
    for (const [id, v] of Object.entries(q.init)) {
      const def = paramById(id);
      assert.ok(def && def.phase === 1, `${q.id}.init: 使えないパラメーター ${id}`);
      if (def.type === 'enum') assert.ok(def.values.some((o) => o.v === v), `${q.id}.init: ${id} の不正な値 ${v}`);
      else assert.ok(typeof v === 'number' && v >= def.min && v <= def.max, `${q.id}.init: ${id}=${v} が範囲外`);
    }
  }
});

test('光らせる部品（focus）は、そのステップで実際に操作する部品と一致する', () => {
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      const focus = step.focus || [];
      for (const f of focus) {
        if (f === '@assign' || f === '@keys') continue;
        const def = paramById(f);
        assert.ok(def && def.phase === 1 && !ASSIGN_ONLY.includes(f), `${where(q, i)}: focus ${f} は画面に部品が無い`);
      }
      for (const c of paramConds(step)) {
        if (c.keep) continue; // 前提の設定は、外したときにだけ戻す場所を示す。
        if (ASSIGN_ONLY.includes(c.id)) {
          assert.ok(focus.includes('@assign'), `${where(q, i)}: 配線の条件があるのに「つなぐ」ボタンを光らせていない`);
          if (c.id.endsWith('.dst') && c.value !== 'none') {
            assert.ok(focus.includes(DEST_KNOB[c.value]), `${where(q, i)}: 配線先のノブ ${DEST_KNOB[c.value]} を光らせていない`);
          }
        } else {
          assert.ok(focus.includes(c.id), `${where(q, i)}: 条件のつまみ ${c.id} を光らせていない`);
        }
      }
      // 鳴らすだけのステップは光らせる部品が無くてよいが、つまみを操作するステップには必ず要る
      if (paramConds(step).length > 0) assert.ok(focus.length > 0, `${where(q, i)}: focus がない`);
    });
  }
});

// ---- 手本どおりに進めたときの成り立ち ----

test('どのステップも、出した時点ではまだ達成されておらず、手本どおりに操作すれば達成できる', () => {
  for (const q of STEP_QUESTS()) {
    questWalk(q).forEach(({ before, after }, i) => {
      assert.equal(questStepMet(q.steps[i], before, {}), false, `${where(q, i)}: 出した時点で達成済みになっている`);
      for (const c of paramConds(q.steps[i])) {
        assert.equal(questCondMet(c, after, null, q.steps[i]), true, `${where(q, i)}: 手本どおりに操作しても ${c.id} の条件を満たせない`);
      }
      // つまみを操作するステップは、手本どおりの操作で実際に何かが変わる
      if (paramConds(q.steps[i]).some((cond) => !cond.keep)) {
        assert.notDeepEqual(plain(after), plain(before), `${where(q, i)}: 手本どおりに操作しても何も変わらない`);
      }
    });
  }
});

test('レシピは「近く・一致・鳴らす」の条件だけを使い、完成形がすべてのステップを同時に満たす', () => {
  for (const q of QUESTS.filter((x) => x.kind === 'guide')) {
    q.steps.forEach((step, i) => {
      for (const c of paramConds(step)) {
        assert.ok(c.op === 'near' || c.op === 'is', `${where(q, i)}: レシピに ${c.op} は使えない（完成形が1つに決まらない）`);
      }
    });
    const final = questFinalPatch(q);
    assert.equal(questFirstUnmetStep(q, final), -1, `${q.id}: ステップどうしの条件が食い違っていて、完成形が作れない`);
  }
});

test('レシピの完成形は、開始時の音からじゅうぶん離れている（作る意味がある）', () => {
  for (const q of QUESTS.filter((x) => x.kind === 'guide')) {
    const walk = questWalk(q);
    const start = walk[0].before;
    const final = walk[walk.length - 1].after;
    const moved = Object.keys(final).filter((id) => recipeParamDistance(id, start[id], final[id]) > 0.06);
    assert.ok(moved.length >= 3, `${q.id}: 開始時から大きく変わるつまみが ${moved.length} 個しかない`);
  }
});

// ---- この音源で本当に聴こえる状態か ----
// 一般論では正しくても、このアプリでは音が変わらない組み合わせがある（設計書「この音源で本当に起きること」）。
// 手本どおりに進めた各ステップの完了時のパッチ（学ぶ人が結果を聴く状態）を点検する。
// 境目（サステイン70%超・カットオフ6kHz超・ベーシックのWT位置15%未満にあたる倍音の量）は、説明パネルの「効かない理由」
// （describe-engine.js の describeCaveat。99%以上・8kHz超・10%未満にあたる量）より、わざと厳しくしてある。
// こちらは、教える手順が「はっきり聴こえる」かを見るので、怪しい範囲も問題にする。そろえようとして緩めないこと

// 「倍音がほとんど無い」とみなす境目。ベーシックのWT位置15%のときの倍音の量より少なければ、倍音の無い素材。
// ベーシックでは、以前と同じ「WT位置15%未満」。ほかのテーブルは、テーブルの中身で決まる
const THIN_BASIC_POS = 0.15;

// LFO1がWT位置を揺らしているか
function wtMoving(patch) {
  return resolveModRoutes(patch).some((r) => r.dst === 'oscA.wtPos');
}

// 2つの音色（倍音ごとの大きさ）の違い。0 = 同じ、1 = まったく別
function timbreDistance(a, b) {
  const sa = ctx.wtSpectrumAt(a['oscA.wave'], a['oscA.wtPos']);
  const sb = ctx.wtSpectrumAt(b['oscA.wave'], b['oscA.wtPos']);
  let diff = 0, na = 0, nb = 0;
  for (let n = 1; n < sa.length; n++) {
    diff += (sa[n] - sb[n]) ** 2;
    na += sa[n] ** 2;
    nb += sb[n] ** 2;
  }
  return Math.sqrt(diff) / Math.sqrt(Math.max(na, nb));
}

// before = そのステップの開始時のパッチ（省略可）。「揺れていたものを止める」ステップかどうかの判断に使う
function audibilityProblems(step, after, before) {
  const ids = paramConds(step).map((c) => c.id);
  const touches = (...list) => list.some((id) => ids.includes(id));
  const problems = [];
  const routes = resolveModRoutes(after);
  const lfoRoutes = routes.filter((r) => r.src === 'lfo1');
  const lfoControls = touches('lfo1.shape', 'lfo1.rateHz');
  const lfoSlots = ctx.MOD_SLOTS.lfo1.filter((slot) => touches(slot + '.amt', slot + '.dst'));
  const type = after['filter.type'];
  const cutoff = after['filter.cutoff'];
  const noHarmonics = ctx.wtHarmonicRatio(after['oscA.wave'], after['oscA.wtPos']) < ctx.wtHarmonicRatio('wt.basic', THIN_BASIC_POS);

  if (!touches('oscA.level') && after['oscA.level'] < 0.3) problems.push('OSCのレベルが小さすぎて聴こえない');
  if (!touches('master.gain') && after['master.gain'] < 0.15) problems.push('全体の音量が小さすぎて聴こえない');
  // ハイパス・バンドパスは、カットオフが高すぎると音がほぼ消える
  if (type === 'hp12' && cutoff > 5000) problems.push('ハイパスでカットオフが高すぎ、音がほぼ消える');
  if (type === 'bp12' && (cutoff > 6000 || cutoff < 150)) problems.push('バンドパスのカットオフが端すぎ、音がほぼ消える');
  if (touches('filter.reso') && cutoff > 6000) problems.push('カットオフが高すぎて、レゾナンスの変化が聴こえない');
  if (touches('filter.cutoff', 'filter.type', 'filter.reso') && noHarmonics) {
    problems.push('倍音の無い波形なので、フィルターを動かしても音色がほとんど変わらない');
  }
  if (touches('oscA.wtPos') && !ctx.wtIsTable(after['oscA.wave'])) problems.push('波形がウェーブテーブルでないので、WT位置は音に効かない');
  // 波形やWT位置を変えるステップは、変える前と後で、鳴る音の倍音の並びが実際に変わること。
  // たとえばWT位置0%のままベーシックから倍音の表へ替えても、どちらもサインで、音は変わらない
  // （LFOがWT位置を揺らしている間は、音色が動き続けているので比べない）
  const changesWave = paramConds(step).some((c) => !c.keep && ['oscA.wave', 'oscA.wtPos'].includes(c.id));
  if (before && changesWave && !wtMoving(after) && !wtMoving(before)
    && timbreDistance(before, after) < 0.1) {
    problems.push('波形やWT位置を変えても、音色がほとんど変わらない');
  }
  const changesVoices = paramConds(step).some((c) => !c.keep && ctx.OSC_UNISON_IDS.includes(c.id));
  if (before && changesVoices && ctx.recipeSameSingleVoice(before, after)) {
    problems.push('ユニゾンを動かしても、中央の1声だけが鳴る');
  }
  if (touches('ampEnv.decay') && after['ampEnv.sustain'] > 0.7) problems.push('サステインが高すぎて、ディケイの変化が聴こえない');
  const envControl = ids.some((id) => id.startsWith('env2.'));
  const envSlots = ctx.MOD_SLOTS.env2.filter((slot) => touches(slot + '.amt', slot + '.dst'));
  const envRoutes = routes.filter((r) => r.src === 'env2');
  if (envControl && !envRoutes.length) problems.push('ENV2が音を動かしていない');
  for (const slot of envSlots) {
    if (!envRoutes.some((r) => r.slot === slot) && !(before && resolveModRoutes(before).some((r) => r.slot === slot))) {
      problems.push(slot + 'が音を動かしていない');
    }
  }
  if (before && envControl && !envRoutes.some((r) => motionDifference(before, after, r.dst) > 1e-6)) {
    problems.push('ENV2を回しても、最初の1秒の音が変わらない');
  }
  if (lfoControls && !lfoRoutes.length) problems.push('LFO1が音を動かしていない');
  if ((lfoControls || lfoSlots.length) && after['ampEnv.sustain'] < 0.5) problems.push('音量が下がり、揺れを聴きにくい');
  for (const slot of lfoSlots) {
    const previous = before && resolveModRoutes(before).find((r) => r.slot === slot);
    if (!previous && !routes.some((r) => r.slot === slot)) problems.push(slot + 'が音を動かしていない');
  }
  for (const route of routes) {
    if (!(lfoControls && route.src === 'lfo1') && !touches(route.slot + '.dst', route.slot + '.amt', route.dst)) continue;
    if (route.dst === 'filter.cutoff' && type === 'lp12' && cutoff > 5000) problems.push('カットオフが高すぎる');
    if (route.dst === 'filter.cutoff' && noHarmonics) problems.push('倍音が少なく、明るさが変わらない');
    if (route.dst === 'oscA.wtPos' && !ctx.wtIsTable(after['oscA.wave'])) problems.push('基本波形ではWT位置が効かない');
  }
  return problems;
}

test('手本どおりに進めたとき、どのステップの結果も「この音源で聴こえる」状態になっている', () => {
  for (const q of STEP_QUESTS()) {
    questWalk(q).forEach(({ before, after }, i) => {
      // わざと「動かしても音が変わらない」ことを確かめるステップは、この点検から外す
      if (q.steps[i].noEffect) return;
      assert.deepEqual(audibilityProblems(q.steps[i], after, before), [], `${where(q, i)}`);
    });
  }
});

test('わざと「効かない」ことを確かめるステップ（noEffect）は、本当に効かない状態になっている', () => {
  // noEffect を付ければ点検を素通りできてしまうので、付けたステップが実際に「効かない」例であることを確かめる。
  // 「ほとんど聴こえない」ではなく、説明どおり「変わらない」と言える状態だけを認める
  for (const q of STEP_QUESTS()) {
    questWalk(q).forEach(({ before, after }, i) => {
      const step = q.steps[i];
      if (!step.noEffect) return;
      const ids = paramConds(step).map((c) => c.id);
      assert.ok(audibilityProblems(step, after, before).length > 0, `${where(q, i)}: 効く状態なのに noEffect が付いている`);
      if (ids.includes('ampEnv.decay')) {
        // サステインが95%でも、ディケイを変えると音量の下がり方は少し変わる。変わらないと言えるのは100%だけ
        assert.ok(after['ampEnv.sustain'] >= 0.99, `${where(q, i)}: サステインが100%でないのに「ディケイは変わらない」と教えている`);
        // 効かないことを確かめるつまみだけを動かす（サステインの変更と同時だと、何と比べた結果なのか分からない）
        assert.ok(before['ampEnv.sustain'] >= 0.99, `${where(q, i)}: サステインの変更と同じステップで「効かない」を確かめている`);
      }
      if (ids.some((id) => id.startsWith('filter.'))) {
        assert.equal(after['oscA.wave'], 'sine', `${where(q, i)}: サイン以外の波形で「フィルターは効かない」と教えている`);
        // 効かないことを確かめるつまみだけを動かす（波形の変更と同時だと、何と比べた結果なのか分からない）
        assert.equal(before['oscA.wave'], 'sine', `${where(q, i)}: 波形の変更と同じステップで「効かない」を確かめている`);
      }
    });
  }
});

test('わざと「効かない」ことを確かめるステップは、前提（サステイン100%・サイン波）も完了条件に持つ', () => {
  // 前提を崩す（サステインを下げる・波形をノコギリに戻す）と音は変わる。それでも完了になると、
  // 実際には変わった音に「変わりません」という説明が付いてしまう
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      if (!step.noEffect) return;
      const conds = paramConds(step);
      const ids = conds.map((c) => c.id);
      if (ids.includes('oscA.unison')) {
        assert.ok(conds.some((c) => c.id === 'oscA.detune' && c.op === 'is' && c.value === 0), where(q, i));
      }
      if (ids.includes('ampEnv.decay')) {
        assert.ok(conds.some((c) => c.id === 'ampEnv.sustain' && c.op === 'gte' && c.value >= 0.99),
          `${where(q, i)}: 「サステイン100%」を完了条件に持っていない`);
      }
      if (ids.some((id) => id.startsWith('filter.'))) {
        assert.ok(conds.some((c) => c.id === 'oscA.wave' && c.op === 'is' && c.value === 'sine'),
          `${where(q, i)}: 「波形がサイン」を完了条件に持っていない`);
      }
    });
  }
});

test('聴こえる状態の点検は、音に効かない組み合わせを実際に検出できる', () => {
  // 点検そのものが空振りしていないことを、わざと作った悪い例で確かめる
  const base = Object.assign(plain(ctx.defaultPatch()), {});
  const reso = { done: [{ id: 'filter.reso', op: 'gte', value: 0.6 }] };
  assert.ok(audibilityProblems(reso, Object.assign({}, base, { 'filter.reso': 0.6 })).length > 0, '18kHzのままのレゾナンスを見逃した');
  assert.deepEqual(audibilityProblems(reso, Object.assign({}, base, { 'filter.reso': 0.6, 'filter.cutoff': 1200 })), []);
  const wt = { done: [{ id: 'oscA.wtPos', op: 'gte', value: 0.6 }] };
  assert.ok(audibilityProblems(wt, Object.assign({}, base, { 'oscA.wtPos': 0.6 })).length > 0, 'ノコギリ波のままのWT位置を見逃した');
  // どのウェーブテーブルでもWT位置は効く。ベーシックだけが効く、とは判定しない
  for (const wave of ['wt.basic', 'wt.pulse', 'wt.harm', 'wt.vowel']) {
    const from = Object.assign({}, base, { 'oscA.wave': wave, 'oscA.wtPos': 0 });
    assert.deepEqual(audibilityProblems(wt, Object.assign({}, from, { 'oscA.wtPos': 0.6 }), from), [], `${wave} のWT位置を、効かないと誤って判定した`);
  }
  // 波形を替えても音色が変わらない組み合わせ（WT位置0%のベーシック → 倍音の表は、どちらもサイン）
  const toHarm = { done: [{ id: 'oscA.wave', op: 'is', value: 'wt.harm' }] };
  const basicSine = Object.assign({}, base, { 'oscA.wave': 'wt.basic', 'oscA.wtPos': 0 });
  assert.ok(audibilityProblems(toHarm, Object.assign({}, basicSine, { 'oscA.wave': 'wt.harm' }), basicSine).length > 0,
    'サインからサインへの切り替えを見逃した');
  const basicMid = Object.assign({}, basicSine, { 'oscA.wtPos': 0.5 });
  assert.deepEqual(audibilityProblems(toHarm, Object.assign({}, basicMid, { 'oscA.wave': 'wt.harm' }), basicMid), []);
  // 倍音の表の先頭（倍音1本）は、サインと同じく、フィルターを動かしても音色が変わらない
  const cut = { done: [{ id: 'filter.cutoff', op: 'lte', value: 800 }] };
  assert.ok(audibilityProblems(cut, Object.assign({}, base, { 'oscA.wave': 'wt.harm', 'oscA.wtPos': 0, 'filter.cutoff': 800 })).length > 0,
    '倍音1本の素材へのフィルターを見逃した');
  assert.deepEqual(audibilityProblems(cut, Object.assign({}, base, { 'oscA.wave': 'wt.pulse', 'oscA.wtPos': 0, 'filter.cutoff': 800 })), []);
  const rate = { done: [{ id: 'lfo1.rateHz', op: 'gte', value: 8 }] };
  assert.ok(audibilityProblems(rate, Object.assign({}, base, { 'lfo1.rateHz': 8 })).length > 0, '配線なしのLFOの速さを見逃した');
  // ほかの元や別の枠が鳴っていても、操作する枠の音が動くとは限らない。
  const lfoOnly = Object.assign({}, base, ctx.modAssignChanges(base, 'oscA.pitch'));
  const envDecay = { done: [{ id: 'env2.decay', op: 'near', value: 1.2 }] };
  assert.ok(audibilityProblems(envDecay, lfoOnly, base).length);
  for (const slot of ['mod2', 'mod4']) {
    assert.ok(audibilityProblems({ done: [{ id: slot + '.amt', op: 'near', value: 0.8 }] }, lfoOnly, lfoOnly).length);
  }
  const held = { ...lfoOnly, ...ctx.modAssignChanges(lfoOnly, 'oscA.pitch', 'env2'), 'env2.sustain': 1 };
  assert.ok(audibilityProblems(envDecay, { ...held, 'env2.decay': 1.2 }, held).length);
  const hp = { done: [{ id: 'filter.type', op: 'is', value: 'hp12' }] };
  assert.ok(audibilityProblems(hp, Object.assign({}, base, { 'filter.type': 'hp12' })).length > 0, '18kHzのハイパス（無音）を見逃した');
  // 深さを0にするステップ: 揺れていた音を止めるなら聴こえる変化。もともと揺れていないなら、何も変わらない
  const stop = { done: [{ id: 'mod1.amt', op: 'lte', value: 0.01, show: 0 }] };
  const wired = Object.assign({}, base, { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.3 });
  const stopped = Object.assign({}, wired, { 'mod1.amt': 0 });
  assert.deepEqual(audibilityProblems(stop, stopped, wired), [], '揺れを止めるステップを、聴こえないと誤って判定した');
  assert.ok(audibilityProblems(stop, stopped, stopped).length > 0, 'もともと揺れていないのに深さ0にするステップを見逃した');
  const stopAndRate = { done: [{ id: 'mod1.amt', op: 'lte', value: 0.01, show: 0 }, { id: 'lfo1.rateHz', op: 'gte', value: 8 }] };
  assert.ok(audibilityProblems(stopAndRate, Object.assign({}, stopped, { 'lfo1.rateHz': 8 }), wired).length > 0,
    '揺れを止めながら速さを変えるステップ（速さの変化は聴こえない）を見逃した');
});

// 値が JSON で表せるものだけか（文字列・有限の数・真偽値・配列・プレーンなオブジェクト）を、中までたどって確かめる。
// JSON に通した結果どうしを比べるだけでは、関数や undefined が混ざっていても通ってしまう
function assertPlainData(value, path) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path}: 数が有限でない`);
    return;
  }
  assert.equal(typeof value, 'object', `${path}: ${typeof value} はデータに入れられない`);
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertPlainData(v, `${path}[${i}]`));
    return;
  }
  assert.equal(Object.getPrototypeOf(Object.getPrototypeOf(value)), null, `${path}: プレーンなオブジェクトではない`);
  for (const [k, v] of Object.entries(value)) assertPlainData(v, `${path}.${k}`);
}

test('クエストは純粋データ（関数や undefined を含まない）', () => {
  assertPlainData(QUESTS, 'QUESTS');
  assertPlainData(QUEST_CHAPTERS, 'QUEST_CHAPTERS');
});

test('純粋データの点検は、関数や undefined を実際に検出できる', () => {
  assert.throws(() => assertPlainData([{ say: () => 'x' }], 'x'));
  assert.throws(() => assertPlainData({ a: undefined }, 'x'));
  assert.throws(() => assertPlainData({ a: NaN }, 'x'));
  assert.throws(() => assertPlainData({ a: new Date(0) }, 'x'));
});

// ---- 言葉の決まり（設計書「言葉の決まり」） ----
// 画面のボタンは「LFO1をノブにつなぐ」。本文が別の言葉（割当・配線・変調）で同じ操作を指すと、
// 画面のどれのことか分からなくなる。画面に出る文字列をまとめて点検する

function collectStrings(value, out) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}

test('画面に出る文は、配線を「つなぐ」で書く（割当・配線・変調とは書かない）', () => {
  const banned = /割当|割り当て|配線|変調/;
  const sources = {
    'content-quests.js': collectStrings([QUEST_CHAPTERS, QUESTS], []),
    'content-recipes.js': collectStrings(RECIPES, []),
    'content-params.js': collectStrings([ctx.PARAMS, ctx.MOD_DESTS], []),
  };
  for (const [file, strings] of Object.entries(sources)) {
    for (const text of strings) {
      assert.doesNotMatch(text, banned, `${file}: 「${text.slice(0, 40)}…」`);
    }
  }
  // index.html は、コメントとスクリプトを除いた、画面に出る文字だけを見る
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/g, '');
  const hit = html.match(banned);
  assert.equal(hit, null, `index.html: 「${hit && html.slice(Math.max(0, hit.index - 20), hit.index + 20)}」`);
});

test('言葉の点検は、決まりに反する文を実際に検出できる', () => {
  assert.match('LFOを割り当てたノブ', /割当|割り当て|配線|変調/);
  assert.deepEqual(collectStrings({ a: ['x', { b: 'y' }], c: 3 }, []), ['x', 'y']);
});

test('クエストの題名は重複せず12字以内、結果の1行は32字以内', () => {
  const titles = QUESTS.map((q) => ctx.questInfo(q, RECIPES).title);
  assert.equal(new Set(titles).size, titles.length);
  for (const title of titles) assert.ok(title.length <= 12, title);
  for (const q of STEP_QUESTS()) {
    for (const step of q.steps) {
      const first = step.learned.split('。')[0];
      assert.ok(ctx.questStepHeadline(step).length <= 32, first);
      if (step.short !== undefined) {
        assert.ok(first.length > 32 && step.short.length > 0 && step.short.length < first.length, first);
        let pos = 0;
        for (const ch of first) if (ch === step.short[pos]) pos++;
        assert.equal(pos, step.short.length, step.short);
      }
    }
  }
});

// 本文の文字だけを数える。タグ・属性・コメント・スクリプト・空白は含めない。
function visibleHtmlText() {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  return html.split('<body>')[1].replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<[^>]*>/g, '');
}

test('画面と教材の表記を漢字にそろえる', () => {
  const texts = collectStrings([QUEST_CHAPTERS, QUESTS, RECIPES, ctx.PARAMS, ctx.MOD_DESTS], []);
  for (const text of texts.concat(visibleHtmlText())) {
    assert.doesNotMatch(text, /つぎ|いまの|むずかし|なおす|ねらっ|まるい|うすい|きまぐれ|ゆらめ|くり返/);
  }
});

test('画面に常設する本文の文字数を抑える', () => {
  const count = visibleHtmlText().replace(/\s/g, '').length;
  assert.ok(count > 0 && count <= 354, String(count));
});

// ---- ウェーブテーブルを増やした段階のクエスト（2026-11-29・段階1） ----

test('どのウェーブテーブルも、実験かレシピの手順で選び、再現のお手本でも使う', () => {
  // テーブルを足したのに、どのクエストでも触らないまま、ということを防ぐ
  const stepWaves = new Set();
  for (const q of STEP_QUESTS()) {
    for (const step of q.steps) {
      for (const c of paramConds(step)) if (c.id === 'oscA.wave') stepWaves.add(c.value);
    }
  }
  const targetWaves = new Set(RECIPES.map((r) => ctx.recipeFullTarget(r)['oscA.wave']));
  for (const id of Object.keys(ctx.WAVETABLES)) {
    assert.ok(stepWaves.has(id), `${id}: 実験・レシピの手順に出てこない`);
  }
  // 再現は、新しいテーブルのうち少なくとも1つを使う（全部を再現にすると、基本のクエストが薄まる）
  assert.ok(['wt.pulse', 'wt.harm', 'wt.vowel'].some((id) => targetWaves.has(id)), '新しいテーブルを使う再現が無い');
});

test('LFO1でWT位置を揺らす手順は、新しいテーブルでも用意してある', () => {
  const found = STEP_QUESTS().some((q) => questWalk(q).some(({ after }) =>
    wtMoving(after) && ['wt.pulse', 'wt.harm', 'wt.vowel'].includes(after['oscA.wave'])));
  assert.ok(found, '新しいテーブルのWT位置をLFO1で揺らす手順が無い');
});

test('ランクが上がる位置は、設計書（docs/design.md「データと判定」）の表と同じ', () => {
  // クエストを足したり並べ替えたりすると、ここが変わる。変わったら、設計書の表も書き直す
  const order = questPathView(QUEST_CHAPTERS, QUESTS, {}).rows.reduce((all, row) => all.concat(row.cells), []);
  const done = {};
  const ups = [];
  let prev = 'E';
  order.forEach((cell, i) => {
    done[cell.quest.id] = true;
    const r = ctx.questPlayerRank(QUESTS, RECIPES, done);
    if (r.rank !== prev) {
      ups.push(`${prev}→${r.rank} ${i + 1}本目 ${cell.label} ${cell.quest.id} ${r.points}点`);
      prev = r.rank;
    }
  });
  assert.equal(order.length, 70);
  assert.equal(ctx.questPlayerRank(QUESTS, RECIPES, done).total, 163);
  assert.deepEqual(ups, EXPECTED_RANK_UPS);
});

test('WT位置を「〜まで回す」手順は、合格の境目で止めても、見本が止まる位置とほぼ同じ音色になっている', () => {
  // 境目を広く取りすぎると、説明（「サインになりました」「幅が10分の1に」）と、実際に鳴っている音が食い違う。
  // たとえば倍音の表の5%は、2本目の倍音がまだ15%ほど残っている（Codex の監査の指摘）
  for (const q of STEP_QUESTS()) {
    questWalk(q).forEach(({ after }, i) => {
      if (wtMoving(after) || !ctx.wtIsTable(after['oscA.wave'])) return;
      for (const c of paramConds(q.steps[i])) {
        if (c.id !== 'oscA.wtPos' || (c.op !== 'lte' && c.op !== 'gte') || c.show === undefined) continue;
        const edge = Object.assign({}, after, { 'oscA.wtPos': c.value });
        const shown = Object.assign({}, after, { 'oscA.wtPos': c.show });
        assert.ok(timbreDistance(edge, shown) < 0.12,
          `${where(q, i)}: 境目（${c.value}）と見本の位置（${c.show}）で、音色が ${timbreDistance(edge, shown).toFixed(2)} 違う`);
      }
    });
  }
});

test('「細いピコピコ音」のお手本は、幅25%のフレームのちょうど上にある（ファミコンやゲームボーイが実際に出せる幅）', () => {
  const full = ctx.recipeFullTarget(RECIPES.find((r) => r.id === 'thin-pulse'));
  const table = ctx.WAVETABLES[full['oscA.wave']];
  const x = full['oscA.wtPos'] * (table.frames.length - 1);
  assert.equal(x, Math.round(x), 'フレームの途中（2枚を混ぜた音）になっている');
  assert.equal(table.frameLabels[x], '25%');
});

// ---- 実在の音と結びつけたクエスト（2026-11-29） ----
// 本人の言葉:「ふぁみこんとかでよく使われる音とかこのゲームで使われている音とか、この曲で使われている音とかってのが
// 鍛えるのコーナーで表示されるともっといい」。札（usedIn）と事実（usedFact）は、出どころ（refs）で裏の取れたものだけを書く。
// 数字を書いた事実は、お手本の値と下で照合する

// 実験・レシピはクエスト自身、再現は元の課題に書く
function usedSources() {
  return QUESTS.map((q) => ({ q, src: q.kind === 'challenge' ? RECIPES.find((r) => r.id === q.recipe) : q }));
}

test('実在の音の札は、短い札・事実の文・出どころ2つ以上を、必ずそろえて持つ', () => {
  for (const { q, src } of usedSources()) {
    const has = ['usedIn', 'usedFact', 'refs'].filter((k) => src[k] !== undefined);
    if (has.length === 0) continue;
    assert.equal(has.length, 3, `${q.id}: usedIn / usedFact / refs のどれかが欠けている`);
    assert.ok(src.usedIn.length > 0 && src.usedIn.length <= 16, `${q.id}: 札が16字を超える（${src.usedIn.length}字）`);
    assert.ok(src.usedFact.length <= 80 && src.usedFact.endsWith('。'), `${q.id}: 事実の文が長い（${src.usedFact.length}字）か、文で終わっていない`);
    assert.ok(Array.isArray(src.refs) && new Set(src.refs).size >= 2, `${q.id}: 出どころが2つに満たない`);
    for (const url of src.refs) assert.match(url, /^https:\/\/[^\s]+$/, `${q.id}: 出どころが https の住所ではない`);
    // 札は題名の横に並ぶ。題名とまったく同じ言葉を札にしない（同じ言葉が2つ並ぶだけになる）
    assert.notEqual(src.usedIn, ctx.questInfo(q, RECIPES).title, `${q.id}: 札が題名と同じ`);
    // 再現クエストに書いても画面に出ない（札は元の課題から引く）。書く場所の取り違えを防ぐ
    if (q.kind === 'challenge') assert.equal(q.usedIn, undefined, `${q.id}: 再現の札は、元の課題（content-recipes.js）に書く`);
  }
});

test('実在の音の札は、従来の各章にあり、3つの種類（実験・レシピ・再現）のどれにも付いている', () => {
  const tagged = usedSources().filter(({ src }) => src.usedIn);
  assert.ok(tagged.length >= 12, `札の付いたクエストが ${tagged.length} 本しかない`);
  for (const chapter of ['osc', 'filter', 'env', 'lfo', 'design']) {
    assert.ok(tagged.some(({ q }) => q.chapter === chapter), `${chapter}: 実在の音と結びついたクエストが無い`);
  }
  for (const kind of Object.keys(KIND_ORDER)) {
    assert.ok(tagged.some(({ q }) => q.kind === kind), `${kind}: 実在の音と結びついたクエストが無い`);
  }
  // 札は重複させない（同じ札が並ぶと、どれがどの音か分からない）
  const tags = tagged.map(({ src }) => src.usedIn);
  assert.equal(new Set(tags).size, tags.length, '札が重複している');
});

test('指示文の「」で囲んだ名前は、画面のノブ・設定の名前か、帯やラックのボタンの名前と同じ', () => {
  // 指示文（say）は帯に出る。前の名前（「繰り返す」など）が残っていると、画面のどれのことか分からない
  const names = new Set(ctx.PARAMS.map((p) => p.name));
  for (const button of ['見本', '手本', '今の音', '聴き比べ', 'ループ', '答え合わせ', 'ヒント', '次へ', '道のり', '説明', 'LFO1をノブにつなぐ', 'ENV2をノブにつなぐ', 'もう1か所つなぐ']) names.add(button);
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      for (const m of step.say.matchAll(/「([^」]*)」/g)) {
        assert.ok(names.has(m[1]), `${where(q, i)}: 「${m[1]}」という名前の部品は画面に無い`);
      }
    });
  }
});

const cents = (ratio) => 1200 * Math.log2(ratio);
const PITCH_RANGE = ctx.MOD_DESTS.find((d) => d.id === 'oscA.pitch').range; // 深さ100%のときの上下の幅（セント）
const CUTOFF_RANGE = ctx.MOD_DESTS.find((d) => d.id === 'filter.cutoff').range;
const noteHz = (n) => 440 * Math.pow(2, (n - 69) / 12);

test('「救急車のサイレン」のお手本は、決まり（960Hzと770Hzを0.65秒ずつ）と同じ間隔・同じ速さ', () => {
  const r = RECIPES.find((x) => x.id === 'ambulance');
  const full = ctx.recipeFullTarget(r);
  assert.equal(full['mod1.dst'], 'oscA.pitch');
  assert.equal(full['lfo1.shape'], 'square', '2つの音を行き来するのは、矩形の揺れ');
  // 矩形の揺れは、中心から上下へ同じ幅で動かす。2音の間隔 = 深さ × 幅 × 2
  const interval = Math.abs(full['mod1.amt']) * PITCH_RANGE * 2;
  assert.ok(Math.abs(interval - cents(960 / 770)) < 10, `2音の間隔 ${interval.toFixed(0)} セントが、決まりの ${cents(960 / 770).toFixed(0)} セントから離れている`);
  assert.ok(Math.abs(1 / full['lfo1.rateHz'] - 1.3) < 0.03, `1往復 ${(1 / full['lfo1.rateHz']).toFixed(2)} 秒が、決まりの1.3秒から離れている`);
  // 許容誤差は既定より狭い（既定のままだと、半音1つ〜7つの間隔がすべて合格になる）
  assert.ok(r.tol <= 0.03);
  // お手本のフレーズは、本物に近い高さ（960Hzと770Hzの間）を中心に鳴る
  const center = noteHz(r.audition.notes[0]) * Math.pow(2, full['oscA.octave'] + full['oscA.semi'] / 12);
  assert.ok(center > 770 && center < 960, `中心の高さ ${center.toFixed(0)}Hz`);
});

test('「話し中の音」のお手本は、決まり（400Hz±20Hzを、0.5秒鳴らして0.5秒休む）と同じ', () => {
  const r = RECIPES.find((x) => x.id === 'busy-tone');
  const full = ctx.recipeFullTarget(r);
  assert.equal(full['oscA.wave'], 'sine');
  assert.equal(full['mod1.dst'], 'oscA.level');
  assert.equal(full['lfo1.shape'], 'square', 'スイッチのように鳴ったり止まったりするのは、矩形の揺れ');
  assert.equal(full['lfo1.rateHz'], 1, '矩形の1Hz = 0.5秒鳴って0.5秒休む');
  assert.equal(full['mod1.amt'], 1, '深さ100%で、休む側の音量が0になる');
  const hz = noteHz(r.audition.notes[0]) * Math.pow(2, full['oscA.octave'] + full['oscA.semi'] / 12);
  assert.ok(Math.abs(hz - 400) <= 20, `お手本のフレーズの高さ ${hz.toFixed(0)}Hz が、400Hz±20Hz の外`);
  // 合格の境目でも、「鳴って、休む」と言える音になっている（既定の許容誤差だと、休む側に音量が1割残る深さ88%や、
  // 0.36秒ごとに切り替わる1.4Hzが通っていた。Codex の監査の指摘）
  const edge = (id, sign) => ctx.denormParam(id, ctx.normParam(id, full[id]) + sign * r.tol);
  assert.ok(1 - edge('mod1.amt', -1) <= 0.07, `合格の境目の深さ ${edge('mod1.amt', -1).toFixed(2)} では、休む側の音量が残りすぎる`);
  for (const sign of [-1, 1]) {
    const half = 0.5 / edge('lfo1.rateHz', sign);
    assert.ok(half > 0.4 && half < 0.62, `合格の境目の速さでは、鳴る・休むが ${half.toFixed(2)} 秒ずつになる`);
  }
});

test('再現のお手本は、課題に出てこないノブを開始状態（init）で動かしておかない', () => {
  // 課題に出てこないブロックがズレたときのヒントは「ダブルクリックで元に戻す」。戻る先は音源の最初の値なので、
  // 開始状態で動かしてあるノブは、ヒントのとおりにしても直らない（Codex の監査の指摘。全体の音量は答え合わせに入らない）
  for (const r of RECIPES) {
    for (const id of Object.keys(r.init)) {
      if (id === 'master.gain') continue;
      assert.ok(id in r.target, `${r.id}: ${id} を開始状態で動かしているが、課題（target）に出てこない`);
    }
  }
});

test('「はじける音」のお手本は、公開されている作り方（矩形・サステイン0・ごく短いディケイ）のとおり', () => {
  const full = ctx.recipeFullTarget(RECIPES.find((x) => x.id === 'popcorn'));
  assert.equal(full['oscA.wave'], 'square');
  assert.equal(full['ampEnv.sustain'], 0);
  assert.ok(full['ampEnv.decay'] <= 0.15, 'ディケイが長いと、はじける音にならない');
});

test('「ファミコンのベース」の完成形は、三角波・1オクターブ下・音量は「鳴らすか止めるか」だけ', () => {
  const final = questFinalPatch(QUESTS.find((q) => q.id === 'env-fc-bass'));
  assert.equal(final['oscA.wave'], 'tri');
  assert.equal(final['oscA.octave'], -1);
  assert.equal(final['ampEnv.sustain'], 1, '押さえている間、音量が下がらない');
  assert.ok(final['ampEnv.release'] <= 0.03, '離した瞬間に止まる');
});

test('「高速アルペジオ」の完成形は、弾いた鍵盤の音と、その1オクターブ上を、1秒に約40回切り替える', () => {
  const q = QUESTS.find((x) => x.id === 'lfo-arp');
  const final = questFinalPatch(q);
  assert.equal(final['mod1.dst'], 'oscA.pitch');
  assert.equal(final['lfo1.shape'], 'square');
  const half = Math.abs(final['mod1.amt']) * PITCH_RANGE; // 中心から上下への幅
  assert.equal(half * 2, 1200, '2つの音の間が、ちょうど1オクターブではない');
  // 中心を半オクターブ上げてあるので、低い方が鍵盤の高さ・高い方がその1オクターブ上になる
  const centerCents = final['oscA.octave'] * 1200 + final['oscA.semi'] * 100 + final['oscA.fine'];
  assert.equal(centerCents - half, 0, '低い方の音が、弾いた鍵盤の高さになっていない');
  assert.equal(centerCents + half, 1200);
  // 「2音の間は1オクターブ」と説明するので、つなぐ手順が深さも見る。合格の境目でも、間隔は半音1つ以内のずれ
  // （つなぐだけで進めると、深さ38%＝912セントでも「ちょうど1オクターブ」と出ていた。Codex の監査の指摘）
  const wire = q.steps.find((step) => step.done.some((c) => c.id === 'mod1.dst'));
  const depth = wire.done.find((c) => c.id === 'mod1.amt');
  assert.ok(depth && depth.op === 'near' && depth.value === 0.5, 'つなぐ手順が、深さを見ていない');
  assert.match(wire.say, /「深さ」/, 'つなぐ手順の指示に、深さのことが書かれていない（札は未達なのに、何をすればよいか分からない）');
  // 2音の間隔を説明する手順（LFO1の波形を矩形にする）でも、深さを見る（深さ0%に戻しても進めてしまうのを防ぐ）
  const shape = q.steps.find((step) => step.done.some((c) => c.id === 'lfo1.shape'));
  assert.ok(shape.done.some((c) => c.id === 'mod1.amt' && c.op === 'near' && c.value === 0.5), '音程を説明する手順が、深さを見ていない');
  // 許容幅があるので、説明は「ちょうど」と言い切らない
  for (const step of q.steps) assert.doesNotMatch(step.learned, /ちょうど1オクターブ/);
  for (const sign of [-1, 1]) {
    const amt = ctx.denormParam('mod1.amt', ctx.normParam('mod1.amt', depth.value) + sign * depth.tol);
    assert.ok(Math.abs(amt * PITCH_RANGE * 2 - 1200) < 100, `合格の境目の深さ ${amt.toFixed(2)} では、間隔が ${(amt * PITCH_RANGE * 2).toFixed(0)} セントになる`);
  }
  // 速さの手順は、合格の境目でも1秒に35回以上の切り替え（説明の「約40回」と言える範囲）
  const rate = q.steps.find((step) => step.done.some((c) => c.id === 'lfo1.rateHz')).done.find((c) => c.id === 'lfo1.rateHz');
  const edge = ctx.denormParam('lfo1.rateHz', ctx.normParam('lfo1.rateHz', rate.value) - rate.tol);
  assert.equal(rate.value, 20);
  assert.ok(edge * 2 >= 35, `合格の境目 ${edge.toFixed(1)}Hz では、切り替えが1秒に ${(edge * 2).toFixed(0)} 回しかない`);
});

test('「動くアルペジオ」の完成形は、説明のとおり（カットオフが上下に2オクターブずつ・約4秒で1往復・短く切れる音）', () => {
  const q = QUESTS.find((x) => x.id === 'design-arp');
  const final = questFinalPatch(q);
  assert.equal(final['mod1.dst'], 'filter.cutoff');
  assert.equal(Math.abs(final['mod1.amt']) * CUTOFF_RANGE, 2400, 'カットオフの動く幅が、上下に2オクターブずつではない');
  assert.equal(final['ampEnv.sustain'], 0);
  // 「上下に2オクターブずつ動きます」と説明するので、つなぐ手順が深さも見る（深さ0%のままでは進めない）
  const wire = q.steps.find((step) => step.done.some((c) => c.id === 'mod1.dst'));
  const depth = wire.done.find((c) => c.id === 'mod1.amt');
  assert.ok(depth && depth.op === 'near' && depth.value === 0.5, 'つなぐ手順が、深さを見ていない');
  assert.match(wire.say, /「深さ」/, 'つなぐ手順の指示に、深さのことが書かれていない');
  const low = ctx.denormParam('mod1.amt', ctx.normParam('mod1.amt', depth.value) - depth.tol);
  assert.ok(low * CUTOFF_RANGE > 2000, `合格の境目の深さ ${low.toFixed(2)} では、動く幅が ${(low * CUTOFF_RANGE).toFixed(0)} セントしかない`);
  // 「押さえていても、すぐに消える」と説明するので、サステインは消えたと言える範囲（2%以下）まで下げる
  const sustain = q.steps.find((step) => step.done.some((c) => c.id === 'ampEnv.sustain')).done.find((c) => c.id === 'ampEnv.sustain');
  assert.ok(sustain.value === 0 && sustain.tol <= 0.02);
  const rate = q.steps.find((step) => step.done.some((c) => c.id === 'lfo1.rateHz')).done.find((c) => c.id === 'lfo1.rateHz');
  for (const sign of [-1, 1]) {
    const edge = ctx.denormParam('lfo1.rateHz', ctx.normParam('lfo1.rateHz', rate.value) + sign * rate.tol);
    assert.ok(1 / edge > 3 && 1 / edge < 5, `合格の境目 ${edge.toFixed(2)}Hz では、1往復が ${(1 / edge).toFixed(1)} 秒になり「約4秒」と言えない`);
  }
  // つないだ直後の説明「1秒に2回のテンポ」は、LFO1の速さの最初の値（2Hz）のこと
  assert.equal(ctx.defaultPatch()['lfo1.rateHz'], 2);
});

// ---- 耳で合わせる手順（2回目以降のノブは、数値を伏せる） ----

const { questStepMode, questSeenKeys, questStepKeys, questStepDemoIds, questStepClues, questClueStages, questTaskLine } = ctx;

// 道のりの順に、1本ずつクリアしながら進めたときの、各手順の出し方
function modesInPathOrder() {
  const done = {};
  const out = [];
  for (const row of questPathView(QUEST_CHAPTERS, QUESTS, {}).rows) {
    for (const cell of row.cells) {
      const q = cell.quest;
      if (q.kind !== 'challenge') {
        const seen = questSeenKeys(QUESTS, done);
        q.steps.forEach((step, i) => out.push({ q, i, step, mode: questStepMode(q, i, seen) }));
      }
      done[q.id] = true;
    }
  }
  return out;
}

test('道のりの順に進めたとき、見せる手順と耳で合わせる手順の数が、設計書の数字と合う', () => {
  const count = { learn: { play: 0, show: 0, ear: 0 }, guide: { play: 0, show: 0, ear: 0 } };
  for (const m of modesInPathOrder()) count[m.q.kind][m.mode] += 1;
  // 内容を足したら、ここと docs/design.md の「耳で合わせる手順」の数字を、実物から数え直して写す
  assert.deepEqual(count, { learn: { play: 9, show: 61, ear: 35 }, guide: { play: 9, show: 9, ear: 50 } });
});

test('clues を show にしているのは、最初の1本・波形とユニゾンとOSC Bの比較・原因を探す3本', () => {
  const shown = plain(QUESTS.filter((q) => q.clues !== undefined).map((q) => q.id));
  assert.deepEqual(shown, ['osc-hello', 'lfo-shapes', 'layer-unison', 'layer-osc-b', 'design-diagnose', 'design-fix', 'design-source']);
  for (const q of QUESTS.filter((x) => x.clues !== undefined)) {
    assert.equal(q.clues, 'show', `${q.id}: clues に書けるのは 'show' だけ`);
    assert.notEqual(q.kind, 'challenge', `${q.id}: 再現には手順が無い`);
  }
});

test('耳で合わせる手順は、手本の音が今の音と違う（聴いて合わせる違いがある）', () => {
  for (const m of modesInPathOrder().filter((x) => x.mode === 'ear')) {
    const before = questWalk(m.q)[m.i].before;
    assert.ok(questStepDemoIds(m.step, before).length > 0, `${where(m.q, m.i)}: 手本どおりに変えるものが無い`);
    assert.ok(!m.step.noEffect, `${where(m.q, m.i)}: 音が変わらない手順は、耳では合わせられない`);
    assert.ok(!questStepKeys(m.step).includes('master.gain'), `${where(m.q, m.i)}: 音量は、手本では聴けない`);
  }
});

test('耳で合わせる手順の札と1行に、答えの数字・選択肢の名前・つなぎ先が出ない（手本どおりに進めた、どの時点でも）', () => {
  const session = (i) => ({ stepIdx: i, reached: i, events: {}, finished: false });
  for (const m of modesInPathOrder().filter((x) => x.mode === 'ear')) {
    const walk = questWalk(m.q)[m.i];
    // 答えになる文字: 見せる手順の札に出る値（「800Hz」「矩形」「LFO1 → カットオフ」）
    const answers = ctx.questStepChips(m.step, walk.after, {}).filter((c) => c.type !== 'play' && !(c.type === 'param' && c.kept))
      .map((c) => c.text.replace(/^[↑↓] /, ''));
    for (const patch of [walk.before, walk.after]) {
      const chips = questStepClues(m.step, patch, { play: true }, 0, null).filter((c) => !(c.type === 'param' && c.kept));
      const text = chips.map((c) => (c.name || '') + ' ' + c.text).join(' / ');
      for (const a of answers) assert.ok(!text.includes(a), `${where(m.q, m.i)}: 伏せた札に答え「${a}」が出ている: ${text}`);
      assert.ok(chips.every((c) => !c.met), `${where(m.q, m.i)}: 伏せた札に達成の印が出ている`);
    }
    const line = questTaskLine(m.q, RECIPES, session(m.i), true);
    assert.ok(!/[0-9０-９]/.test(line), `${where(m.q, m.i)}: 伏せた1行に数字がある: ${line}`);
    assert.ok(questClueStages(m.step).includes('demo'), `${where(m.q, m.i)}: 最後のヒント（実演）が無い`);
  }
});

test('耳で合わせる手順の手本は、ほかのノブをどう動かしたあとでも、その手順の条件を満たす', () => {
  const { questStepFixed, questStepSample, defaultPatch } = ctx;
  for (const m of modesInPathOrder().filter((x) => x.mode === 'ear')) {
    const walk = questWalk(m.q);
    const fixed = questStepFixed(m.step, walk[m.i].before);
    // 入った時点の音・最初の状態・完成形の、どれに重ねても合格する
    for (const live of [walk[m.i].before, defaultPatch(), questFinalPatch(m.q)]) {
      const sample = questStepSample(fixed, live, m.step);
      assert.ok(paramConds(m.step).every((c) => questCondMet(c, sample, null, m.step)), `${where(m.q, m.i)}: 手本の設定が、手順の条件を満たさない`);
    }
  }
});

test('耳で合わせる手順の答えが、その間に画面へ出る言葉（題名・札・事実・導入・直前の説明）に書かれていない', () => {
  // questStepMode の決まり（questAnswerNamed）とは別の数え方で確かめる: 手本どおりに動かす設定の、見せる手順なら札に出る値
  for (const m of modesInPathOrder().filter((x) => x.mode === 'ear')) {
    const walk = questWalk(m.q)[m.i];
    const moving = questStepDemoIds(m.step, walk.before);
    const answers = ctx.questStepChips(m.step, walk.after, {})
      .filter((c) => c.type !== 'play' && moving.includes(c.id || 'mod1.dst'))
      .map((c) => c.text.replace(/^[↑↓] /, '').replace(/^(LFO1|ENV2) → /, ''));
    const shown = [m.q.title, m.q.usedIn, m.q.usedFact, m.q.intro, m.i > 0 ? m.q.steps[m.i - 1].learned : ''].filter(Boolean);
    for (const a of answers) {
      const numeric = /^[0-9.+\-−]/.test(a);
      for (const text of shown) {
        const at = text.indexOf(a);
        const inside = numeric && at > 0 && /[0-9.]/.test(text[at - 1]); // 「100%」の中の「0%」は数えない
        assert.ok(at < 0 || inside, `${where(m.q, m.i)}: 答え「${a}」が出ている: ${text}`);
      }
    }
  }
});

test('高さのノブを2つ以上使う手順は、クリア済みのやり直しでも値つき', () => {
  const allDone = Object.fromEntries(QUESTS.map((q) => [q.id, true]));
  const seen = questSeenKeys(QUESTS, allDone);
  const pitch = ['oscA.octave', 'oscA.semi', 'oscA.fine'];
  let found = 0;
  for (const q of STEP_QUESTS()) {
    q.steps.forEach((step, i) => {
      if (questStepKeys(step).filter((k) => pitch.includes(k)).length < 2) return;
      found += 1;
      assert.equal(questStepMode(q, i, seen), 'show', where(q, i));
    });
  }
  assert.ok(found >= 2, '高さのノブを2つ使う手順が見つからない（内容が変わった）');
});

test('動かす章は指定の順の15本。出どころを確かめていない札は付けない', () => {
  const ids = 'env2-connect env2-decay env2-amount env2-pitch lfo-two motion-mix motion-pluck motion-kick motion-growl acid-pluck env-zap tom open-pad growl-bass moving-pad'.split(' ');
  const chapter = QUEST_CHAPTERS.at(4);
  assert.deepEqual(plain(chapter), { id: 'motion', title: '動かす', tag: 'MOTION' });
  const quests = QUESTS.filter((q) => q.chapter === chapter.id);
  assert.deepEqual(plain(quests.map((q) => q.id)), ids);
  assert.equal(quests.map((q) => questRank(q, RECIPES)).join(''), 'DDDDDDCCCBBAASS');
  for (const q of quests) {
    const r = RECIPES.find((r) => r.id === q.id) || q;
    for (const key of ['usedIn', 'usedFact', 'refs']) assert.equal(r[key], undefined);
  }
});

test('重ねる章では、サブとノイズを一つずつ聴いてから、それらを使ったレシピと再現に進む', () => {
  assert.deepEqual(plain(QUEST_CHAPTERS.slice(-2).map((c) => c.id)), ['layers', 'design']);
  const quests = QUESTS.filter((q) => q.chapter === 'layers');
  assert.deepEqual(plain(quests.slice(0, 4).map((q) => q.kind)), ['learn', 'learn', 'guide', 'challenge']);
  for (const [i, id] of ['oscA.sub', 'oscA.noise'].entries()) {
    const q = quests[i];
    const walk = questWalk(q);
    const start = walk[0].before;
    const other = id === 'oscA.sub' ? 'oscA.noise' : 'oscA.sub';
    assert.equal(start[id], 0);
    assert.equal(start['oscA.wave'], 'sine');
    assert.ok(q.audition.dur >= 0.7);
    if (id === 'oscA.sub') assert.ok(q.audition.notes.every((n) => n >= 72));
    assert.ok(walk.every(({ after }) => after[other] === 0 && after['filter.cutoff'] >= 8000));
    assert.ok(walk.some(({ after }) => after[id] >= 0.65));
    assert.equal(walk.at(-1).after[id], 0);
    assert.ok(ctx.questFinalPatch(quests[2])[id] >= 0.35);
    const recipe = RECIPES.find((r) => r.id === quests[3].recipe);
    const target = ctx.recipeFullTarget(recipe);
    const missing = { ...target, [id]: 0 };
    assert.deepEqual(plain(ctx.recipeJudgeAll(missing, target, recipe.tol)), ['oscA']);
  }
});

test('重ねる章では以前の4本の番号と完了記録を保ち、ユニゾンの2本だけが新しいノブを出す', () => {
  const previous = QUESTS.filter((q) => (q.catalog || 0) < 4);
  assert.equal(previous.length, 66);
  const done = Object.fromEntries(previous.map((q) => [q.id, true]));
  const view = questPathView(QUEST_CHAPTERS, QUESTS, done);
  const cells = view.rows.flatMap((row) => row.cells);
  const chapter = cells.filter((cell) => cell.quest.chapter === 'layers');
  assert.deepEqual(plain(chapter.map((cell) => [cell.label, cell.quest.id, cell.state])), [
    ['6-1', 'layer-sub', 'done'], ['6-2', 'layer-noise', 'done'], ['6-3', 'layer-breath', 'done'],
    ['6-4', 'layer-reed', 'done'], ['6-5', 'layer-unison', 'next'], ['6-6', 'layer-unison-lead', 'todo'],
    ['6-7', 'layer-osc-b', 'todo'], ['6-8', 'layer-osc-b-harmony', 'todo'],
  ]);
  assert.equal(view.done, 66);
  assert.equal(view.next.id, 'layer-unison');
  const previousOrder = cells.filter((cell) => (cell.quest.catalog || 0) < 4);
  const previousS = Object.fromEntries(previousOrder.slice(0, 63).map((cell) => [cell.quest.id, true]));
  assert.equal(ctx.questPlayerRank(previous, RECIPES, previousS).points, 140);
  assert.equal(ctx.questPlayerRank(QUESTS, RECIPES, previousS).rank, 'A');
  assert.equal(ctx.questCarryRank(QUESTS, RECIPES, previousS, undefined, 3), 'S');
  for (const q of QUESTS) {
    const ids = ctx.questUsedParamIds(q, RECIPES.find((r) => r.id === q.recipe));
    for (const id of ctx.OSC_UNISON_IDS) assert.equal(ids.includes(id), q.catalog === 4, q.id + ' ' + id);
  }
});

test('長い同じソで、1声・同じ高さの3声・高さをずらした3声を往復して確かめる', () => {
  const q = QUESTS.find((quest) => quest.id === 'layer-unison');
  const r = RECIPES.find((recipe) => recipe.id === 'layer-unison-lead');
  assert.deepEqual(plain(QUESTS.filter((quest) => quest.playCue).map((quest) => quest.id)), [q.id, 'layer-osc-b']);
  assert.equal(q.playCue, 'now');
  assert.ok(q.steps.every((step) => step.say.includes('「今の音」')));
  assert.deepEqual(plain(q.audition.notes), [67]);
  assert.ok(q.audition.dur >= 2);
  assert.deepEqual(plain(r.audition), plain(q.audition));
  const states = [[1, 0], [3, 0], [3, 10], [3, 0], [1, 0]];
  let session = ctx.questSessionStart();
  for (const [i, { after }] of questWalk(q).entries()) {
    assert.deepEqual([after['oscA.unison'], after['oscA.detune']], states[i]);
    assert.equal(after['oscA.wave'], 'saw');
    assert.equal(after['oscA.sub'], 0);
    assert.equal(after['oscA.noise'], 0);
    for (const [id, wrong] of [['oscA.unison', 5], ['oscA.detune', 22], ['oscA.wave', 'sine']]) {
      const different = { ...after, [id]: wrong };
      const played = ctx.questSessionPlayed(q, session, different);
      assert.equal(ctx.questSessionAdvance(q, played, after).session.stepIdx, i, '別の設定で鳴らした音を数えた');
      const chip = ctx.questStepChips(q.steps[i], different, {}).find((c) => c.id === id);
      assert.ok(chip && !chip.kept && chip.met === false, '前提を戻す場所が分からない: ' + id);
    }
    session = ctx.questSessionAdvance(q, ctx.questSessionPlayed(q, session, after), after).session;
    assert.equal(session.stepIdx, i + 1);
  }
  assert.equal(session.finished, true);
});

test('うねるリードは3声で10〜14セントだけが合格し、同じ1声が鳴る間は近さと前回差が変わらない', () => {
  const r = RECIPES.find((recipe) => recipe.id === 'layer-unison-lead');
  const full = ctx.recipeFullTarget(r);
  assert.equal(r.init['oscA.unison'], full['oscA.unison']);
  const start = ctx.questInitPatch(r);
  const closeness = (p) => ctx.recipeBlockCloseness(p, full, 'oscA', r.tol);
  const distance = (p) => ctx.recipeTotalDistance(p, r.target, r.tol, full);
  const baseNear = closeness(start), baseDist = distance(start);
  assert.ok(baseNear < 1 && baseDist > 0);
  for (let voices = 1; voices <= 7; voices++) {
    for (let cents = 0; cents <= 30; cents++) {
      const patch = { ...full, 'oscA.unison': voices, 'oscA.detune': cents };
      const off = ctx.recipeJudgeAll(patch, full, r.tol);
      assert.deepEqual(plain(off), voices === 3 && cents >= 10 && cents <= 14 ? [] : ['oscA']);
      if (voices === 1 || cents === 0) {
        assert.equal(closeness(patch), baseNear);
        assert.equal(distance(patch), baseDist);
      }
    }
  }
});

test('旧68本を終えた人は6-7に進み、OSC Bは新しい2本だけに出る。以前のSも引き継ぐ', () => {
  const previous = QUESTS.filter((q) => (q.catalog || 0) < 5);
  const done = Object.fromEntries(previous.map((q) => [q.id, true]));
  const view = questPathView(QUEST_CHAPTERS, QUESTS, done);
  assert.equal(view.done, 68);
  assert.equal(view.next.id, 'layer-osc-b');
  const oldOrder = questPathView(QUEST_CHAPTERS, previous, {}).rows.flatMap((row) => row.cells);
  const previousS = Object.fromEntries(oldOrder.slice(0, 65).map((cell) => [cell.quest.id, true]));
  assert.equal(ctx.questPlayerRank(previous, RECIPES, previousS).points, 144);
  assert.equal(ctx.questPlayerRank(QUESTS, RECIPES, previousS).rank, 'A');
  assert.equal(ctx.questCarryRank(QUESTS, RECIPES, previousS, undefined, 4), 'S');
  for (const q of QUESTS) {
    const ids = ctx.questUsedParamIds(q, RECIPES.find((r) => r.id === q.recipe));
    for (const id of ctx.OSC_B_IDS) assert.equal(ids.includes(id), q.catalog === 5, q.id + ' ' + id);
  }
});

test('OSC Bの実験は、同じドを弾きながら一度に一つだけ設定を変え、最後にAだけの音に戻す', () => {
  const q = QUESTS.find((quest) => quest.id === 'layer-osc-b');
  assert.deepEqual(plain(q.audition), { notes: [60], dur: 1.6 });
  assert.ok(q.playCue === 'now' && q.steps.every((s) => s.say.includes('「今の音」')));
  const expected = [
    ['sine', 7, 0], ['sine', 7, 0.5], ['square', 7, 0.5],
    ['square', 12, 0.5], ['square', 7, 0.5], ['square', 7, 0],
  ];
  let session = ctx.questSessionStart();
  for (const [i, { before, after }] of questWalk(q).entries()) {
    assert.deepEqual([after['oscB.wave'], after['oscB.semi'], after['oscB.level']], expected[i]);
    assert.equal(Object.keys(before).filter((id) => before[id] !== after[id]).length, i ? 1 : 0);
    const step = q.steps[i];
    for (const [id, value] of [['oscA.wave', 'square'], ['oscA.level', 0], ['oscA.semi', 2]]) {
      assert.equal(ctx.questSessionPlayed(q, session, { ...after, [id]: value }).events.play, undefined, where(q, i));
    }
    if (i >= 1 && i <= 4) {
      for (const [id, value] of [['oscB.wave', 'tri'], ['oscB.semi', -1], ['oscB.level', 0]]) {
        const wrong = { ...after, [id]: value };
        assert.equal(ctx.questSessionPlayed(q, session, wrong).events.play, undefined, where(q, i));
        const chip = ctx.questStepChips(step, wrong, {}).find((c) => c.id === id);
        assert.ok(chip && !chip.kept && chip.name.startsWith('OSC B '), where(q, i));
      }
    }
    session = ctx.questSessionAdvance(q, ctx.questSessionPlayed(q, session, after), after).session;
    assert.equal(session.stepIdx, i + 1);
  }
  assert.ok(session.finished);
});

test('下で鳴るハーモニーは矩形の−7半音だけを認め、1半音のずれとAの変更を区別する', () => {
  const r = RECIPES.find((recipe) => recipe.id === 'layer-osc-b-harmony');
  const full = ctx.recipeFullTarget(r);
  for (const { v: wave } of paramById('oscB.wave').values) {
    for (let semi = -24; semi <= 24; semi++) {
      const patch = { ...full, 'oscB.wave': wave, 'oscB.semi': semi };
      assert.deepEqual(plain(ctx.recipeJudgeAll(patch, full, r.tol)), wave === 'square' && semi === -7 ? [] : ['oscB']);
    }
  }
  for (const [level, off] of [[0.63, ['oscB']], [0.64, []], [0.76, []], [0.77, ['oscB']]]) {
    assert.deepEqual(plain(ctx.recipeJudgeAll({ ...full, 'oscB.level': level }, full, r.tol)), off);
  }
  assert.deepEqual(plain(ctx.recipeJudgeAll({ ...full, 'oscA.semi': -7 }, full, r.tol)), ['oscA']);
  assert.deepEqual(plain(ctx.recipeJudgeAll({ ...full, 'oscA.wave': 'square', 'oscB.wave': 'sine' }, full, r.tol)).sort(), ['oscA', 'oscB']);
});

test('サブとノイズの実験は、先に動かした設定を戻して基準の音を弾くまで進まない', () => {
  for (const [questId, knob, other] of [
    ['layer-sub', 'oscA.sub', 'oscA.noise'], ['layer-noise', 'oscA.noise', 'oscA.sub'],
  ]) {
    const q = QUESTS.find((quest) => quest.id === questId);
    let session = ctx.questSessionStart();
    for (const [i, { after }] of questWalk(q).entries()) {
      const step = q.steps[i];
      const damaged = { ...after, [other]: 0.8, 'oscA.wave': 'saw' };
      if (i === 0) damaged[knob] = 1;
      const expected = Object.keys(damaged).filter((id) => damaged[id] !== after[id]);
      for (const id of expected) {
        const wrong = { ...after, [id]: damaged[id] };
        const heard = ctx.questSessionPlayed(q, session, wrong);
        assert.equal(ctx.questSessionAdvance(q, heard, wrong).session.stepIdx, i, where(q, i));
        assert.equal(ctx.questSessionAdvance(q, heard, after).session.stepIdx, i, '合っていないときに鳴らした音を数えた');
      }
      const visible = ctx.questStepClues(step, damaged, {}, 0).filter((chip) => !chip.kept);
      for (const id of expected) {
        const chip = visible.find((c) => c.id === id);
        assert.ok(chip && !chip.hidden && chip.text.includes(ctx.fmtValue(id, after[id])), where(q, i) + ': ' + id);
      }
      if (i > 0) assert.ok(visible.find((c) => c.id === knob).hidden, '本題の答えを出している');
      Object.assign(damaged, ctx.questStepChanges(step, damaged));
      assert.ok(ctx.questStepChips(step, damaged, {}).every((c) => !expected.includes(c.id) || c.kept));
      session = ctx.questSessionAdvance(q, ctx.questSessionPlayed(q, session, damaged), damaged).session;
      assert.equal(session.stepIdx, i + 1);
    }
    assert.equal(session.finished, true);
  }
});

test('つなぐ順番を逆にしても、動かす章の判定・近さ・目印は同じ音を指す', () => {
  for (const q of QUESTS.filter((q) => q.chapter === 'motion')) {
    const r = RECIPES.find((r) => r.id === q.id);
    const solved = r ? ctx.recipeFullTarget(r) : questFinalPatch(q);
    const flipped = { ...solved };
    for (const [a, b] of Object.values(ctx.MOD_SLOTS)) {
      for (const field of ['src', 'dst', 'amt']) {
        flipped[a + '.' + field] = solved[b + '.' + field];
        flipped[b + '.' + field] = solved[a + '.' + field];
      }
    }
    if (r) {
      assert.deepEqual(plain(ctx.recipeJudgeAll(flipped, solved, r.tol)), [], q.id);
      for (const block of ctx.recipeTargetBlocks(r.target)) assert.equal(ctx.recipeBlockCloseness(flipped, solved, block, r.tol), 1);
    } else if (q.kind === 'guide') {
      assert.equal(questFirstUnmetStep(q, flipped), -1, q.id);
      assert.deepEqual(plain(ctx.questStrayParams(q, flipped)), [], q.id);
      for (const step of q.steps) {
        for (const c of paramConds(step).filter((c) => c.id.endsWith('.amt'))) {
          const targets = ctx.questKnobTargets(step, flipped);
          assert.ok(Object.keys(targets).some((id) => id.endsWith('.amt') && flipped[id] === c.value), q.id);
        }
      }
    }
  }
});

// 音源と同じ式で、鍵盤を押し続けた最初の1秒を1msずつ比べる。
// ENV2は終わりの値が同じでも、頭の数十msで高さや明るさが大きく違う。
function motionDifference(before, after, dst) {
  function trajectory(patch) {
    const routes = resolveModRoutes(patch).filter((r) => r.dst === dst);
    const env = ctx.envelopeAdsr(patch, 'env2');
    return (t) => {
      const values = {
        env2: ctx.envHeldValue(env, t),
        lfo1: ctx.lfoValue(patch['lfo1.shape'], t * patch['lfo1.rateHz'], 1),
      };
      const sum = routes.reduce((n, r) => n + ctx.modContribution(r, values[r.src]), 0);
      if (dst === 'filter.cutoff') return 1200 * Math.log2(ctx.clampParam(dst, patch[dst] * 2 ** (sum / 1200)));
      if (dst === 'oscA.pitch') return sum;
      if (dst === 'oscA.level') return 20 * Math.log10(Math.max(0.0001, patch[dst] * Math.min(2, Math.max(0, 1 + sum))));
      return ctx.wtIsTable(patch['oscA.wave']) ? ctx.clampParam(dst, patch[dst] + sum) : 0;
    };
  }
  const a = trajectory(before), b = trajectory(after);
  let peak = 0;
  for (let ms = 1; ms <= 1000; ms++) peak = Math.max(peak, Math.abs(a(ms / 1000) - b(ms / 1000)));
  return peak;
}

test('動かす章の各操作は合格の境目でも、最初の1秒で聴き分けられる変化を作る', () => {
  const minimum = { 'filter.cutoff': 600, 'oscA.pitch': 100, 'oscA.level': 3, 'oscA.wtPos': 0.08 };
  for (const q of STEP_QUESTS().filter((q) => q.chapter === 'motion')) {
    questWalk(q).forEach(({ before, after }, i) => {
      const step = q.steps[i];
      const routes = resolveModRoutes(after);
      for (const c of paramConds(step)) {
        const [block, field] = c.id.split('.');
        if (field === 'src' || c.keep) continue;
        const slot = ctx.questActualId(c.id, after, step).split('.')[0];
        const related = routes.filter((r) => r.slot === slot || r.src === block);
        if (ctx.MOD_SOURCE[block] || block === 'env2' || block === 'lfo1') {
          assert.ok(related.length, where(q, i) + ': つなぎが無効');
        }
        const values = c.op === 'near' ? [-1, 0, 1].map((sign) => ctx.denormParam(c.id, ctx.normParam(c.id, c.value) + sign * c.tol)) : [c.value];
        for (const value of values) {
          const edge = { ...after, [ctx.questActualId(c.id, after, step)]: value };
          if (['attack', 'decay', 'release', 'rateHz'].includes(field)) {
            assert.ok(Math.max(value / before[c.id], before[c.id] / value) >= 1.5, where(q, i) + ': 時間の差が小さい');
          }
          const dests = related.map((r) => r.dst);
          if (c.id === 'filter.cutoff') dests.push(c.id);
          for (const dst of dests) {
            assert.ok(motionDifference(before, edge, dst) >= minimum[dst], where(q, i) + ': ' + dst);
          }
          if (c.id === 'ampEnv.sustain' || c.id === 'ampEnv.decay') {
            const [a, b] = [before, edge].map((p) => ctx.envelopeAdsr(p, 'ampEnv'));
            const audible = Array.from({ length: 100 }, (_, j) => (j + 1) / 100).some((t) => {
              const x = ctx.envHeldValue(a, t), y = ctx.envHeldValue(b, t);
              return Math.max(x, y) > 0.1 && Math.abs(20 * Math.log10(x / y)) >= 3;
            });
            assert.ok(audible, where(q, i) + ': 音量の差が小さい');
          }
          if (c.id === 'filter.reso') {
            assert.ok(Math.abs(value - before[c.id]) >= 0.2 && edge['filter.cutoff'] <= 3000, where(q, i));
          }
        }
      }
    });
  }
});

test('動かす章では、つなぎを外したり深さを0にしたまま、その動きを聴いたことにはならない', () => {
  const q = (id) => QUESTS.find((quest) => quest.id === id);
  for (const [id, i, slot] of [
    ['env2-connect', 0, 'mod3'], ['env2-connect', 1, 'mod3'], ['env2-decay', 1, 'mod3'],
    ['lfo-two', 1, 'mod1'], ['lfo-two', 1, 'mod2'], ['motion-mix', 1, 'mod3'],
    ['motion-growl', 2, 'mod2'],
  ]) {
    const after = questWalk(q(id))[i].after;
    for (const change of [ctx.modUnassignChanges(slot), { [slot + '.amt']: 0 }]) {
      const silent = { ...after, ...change };
      assert.ok(!questStepMet(q(id).steps[i], silent, { play: true }), id + ' ' + slot);
      const repaired = { ...silent, ...ctx.questStepChanges(q(id).steps[i], silent) };
      assert.ok(questStepMet(q(id).steps[i], repaired, { play: true }), id + 'の見本がつなぎを直せない');
    }
  }
});
