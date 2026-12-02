import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// quest-engine.js は content-params.js・mod-engine.js・recipe-engine.js の関数を使うため、同じ vm で評価する
const ctx = createContext({});
for (const file of ['../content-params.js', '../wavetables.js', '../mod-engine.js', '../recipe-engine.js', '../quest-engine.js']) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
const {
  questCondMet, questStepMet, questStepChanges, questWalk, questFinalPatch, questFirstUnmetStep,
  questSessionStart, questSessionEvent, questSessionPlayed, questSessionAdvance, questStrayParams, questStepNeedsFreshNote,
  questPathView, questInfo,
  questRank, questPlayerRank, defaultPatch,
  questEvalDeadline, questUsedParamIds,
} = ctx;

// vm コンテキスト（別realm）由来の値はプロトタイプが異なり deepEqual が通らないため、同realmの値に変換する
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}
function patchWith(overrides) {
  return Object.assign(plain(defaultPatch()), overrides);
}

// 実験（learn）の見本: 下げる → 上げる → 鳴らして確かめる
const LEARN = {
  id: 't-learn', chapter: 'c1', kind: 'learn',
  init: { 'filter.cutoff': 2000 },
  steps: [
    { say: 's0', done: [{ id: 'filter.cutoff', op: 'lte', value: 500 }], learned: 'l0' },
    { say: 's1', done: [{ id: 'filter.cutoff', op: 'gte', value: 8000 }], learned: 'l1' },
    { say: 's2', done: [{ ev: 'play' }], learned: 'l2' },
  ],
};

// レシピ（guide）の見本: 波形 → カットオフ → 配線 → 深さ
const GUIDE = {
  id: 't-guide', chapter: 'c1', kind: 'guide',
  init: {},
  steps: [
    { say: 'g0', done: [{ id: 'oscA.wave', op: 'is', value: 'square' }], learned: 'x' },
    { say: 'g1', done: [{ id: 'filter.cutoff', op: 'near', value: 1000 }], learned: 'x' },
    { say: 'g2', done: [{ id: 'mod1.dst', op: 'is', value: 'filter.cutoff' }], learned: 'x' },
    { say: 'g3', done: [{ id: 'mod1.amt', op: 'near', value: 0.8 }], learned: 'x' },
  ],
};

// ---- 条件1つの判定 ----

test('is: 選択肢が一致したときだけ満たす', () => {
  const cond = { id: 'oscA.wave', op: 'is', value: 'sine' };
  assert.equal(questCondMet(cond, patchWith({ 'oscA.wave': 'sine' })), true);
  assert.equal(questCondMet(cond, patchWith({ 'oscA.wave': 'saw' })), false);
});

test('is: 整数のつまみ（オクターブ）にも使える', () => {
  const cond = { id: 'oscA.octave', op: 'is', value: -1 };
  assert.equal(questCondMet(cond, patchWith({ 'oscA.octave': -1 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'oscA.octave': 0 })), false);
});

test('lte: 境界の値ちょうどは満たし、わずかに上は満たさない', () => {
  const cond = { id: 'filter.cutoff', op: 'lte', value: 500 };
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 300 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 500 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 501 })), false);
});

test('gte: 境界の値ちょうどは満たし、わずかに下は満たさない', () => {
  const cond = { id: 'filter.cutoff', op: 'gte', value: 8000 };
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 12000 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 8000 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 7999 })), false);
});

test('lte / gte: 選択肢（文字列）のつまみには使えない', () => {
  assert.equal(questCondMet({ id: 'oscA.wave', op: 'lte', value: 'saw' }, patchWith({})), false);
  assert.equal(questCondMet({ id: 'oscA.wave', op: 'gte', value: 'saw' }, patchWith({})), false);
});

test('near: 既定の許容幅はつまみの回転量で±6%（カットオフ1kHzなら約665Hz〜約1504Hz）', () => {
  // カットオフは対数カーブ（20Hz〜18kHz）。回転量6%は周波数の比で exp(0.06×ln(900)) ≒ 1.504 倍
  const cond = { id: 'filter.cutoff', op: 'near', value: 1000 };
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 1400 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 1600 })), false);
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 700 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'filter.cutoff': 640 })), false);
});

test('near: tol で許容幅を上書きできる（ファインを±8セントまで）', () => {
  const cond = { id: 'oscA.fine', op: 'near', value: 0, tol: 0.04 };
  assert.equal(questCondMet(cond, patchWith({ 'oscA.fine': 8 })), true);
  assert.equal(questCondMet(cond, patchWith({ 'oscA.fine': 9 })), false);
});

test('near: 揺れの深さは、目標が「揺れあり」なら0では満たさない（配線が捨てられて音が揺れないため）', () => {
  const cond = { id: 'mod1.amt', op: 'near', value: 0.04 };
  assert.equal(questCondMet(cond, patchWith({ 'mod1.amt': 0 })), false);
  assert.equal(questCondMet(cond, patchWith({ 'mod1.amt': 0.05 })), true);
});

test('ev: そのステップ中に音を鳴らした記録があるときだけ満たす', () => {
  const cond = { ev: 'play' };
  assert.equal(questCondMet(cond, patchWith({}), { play: true }), true);
  assert.equal(questCondMet(cond, patchWith({}), {}), false);
  assert.equal(questCondMet(cond, patchWith({})), false);
});

test('未定義のつまみ・未知の条件・中身の無い条件は満たさない', () => {
  assert.equal(questCondMet({ id: 'no.such', op: 'is', value: 1 }, patchWith({})), false);
  assert.equal(questCondMet({ id: 'filter.cutoff', op: 'around', value: 18000 }, patchWith({})), false);
  assert.equal(questCondMet({}, patchWith({})), false);
});

// ---- ステップ（条件の集まり） ----

test('ステップは、すべての条件を満たしたときだけ完了になる', () => {
  const step = { done: [{ id: 'oscA.wave', op: 'is', value: 'square' }, { id: 'filter.cutoff', op: 'lte', value: 1000 }] };
  assert.equal(questStepMet(step, patchWith({ 'oscA.wave': 'square', 'filter.cutoff': 800 })), true);
  assert.equal(questStepMet(step, patchWith({ 'oscA.wave': 'square' })), false);
  assert.equal(questStepMet(step, patchWith({ 'filter.cutoff': 800 })), false);
});

test('条件が空のステップは完了にならない（勝手に先へ進まない）', () => {
  assert.equal(questStepMet({ done: [] }, patchWith({})), false);
  assert.equal(questStepMet({}, patchWith({})), false);
});

// ---- 手本どおりの操作（内容の検証と、完成形の導出に使う） ----

test('手本どおりの操作: しきい値はその値まで動かし、一致・近くは目標値にする', () => {
  const patch = patchWith({ 'filter.cutoff': 2000 });
  assert.deepEqual(plain(questStepChanges(LEARN.steps[0], patch)), { 'filter.cutoff': 500 });
  assert.deepEqual(plain(questStepChanges(LEARN.steps[1], patch)), { 'filter.cutoff': 8000 });
  assert.deepEqual(plain(questStepChanges(GUIDE.steps[0], patch)), { 'oscA.wave': 'square' });
  assert.deepEqual(plain(questStepChanges(GUIDE.steps[1], patch)), { 'filter.cutoff': 1000 });
});

test('手本どおりの操作: すでに満たしているしきい値は動かさない', () => {
  const patch = patchWith({ 'filter.cutoff': 300 });
  assert.deepEqual(plain(questStepChanges(LEARN.steps[0], patch)), {});
});

test('手本どおりの操作: show（指示文に書いた数字）があれば、しきい値ではなくその位置まで動かす', () => {
  // 「リリースを最小（10ms）に」の見本が、合格の境目の30msで止まらないようにする
  const step = { done: [{ id: 'ampEnv.release', op: 'lte', value: 0.03, show: 0.01 }] };
  assert.deepEqual(plain(questStepChanges(step, patchWith({ 'ampEnv.release': 2 }))), { 'ampEnv.release': 0.01 });
});

test('手本どおりの操作: 範囲（以上と以下の組）は、片方に書いた show の位置へ動かす', () => {
  const step = { done: [
    { id: 'filter.reso', op: 'gte', value: 0.7, show: 0.78 },
    { id: 'filter.reso', op: 'lte', value: 0.85 },
  ] };
  // 下から来ても、上から来ても、同じ位置で止まる
  assert.deepEqual(plain(questStepChanges(step, patchWith({ 'filter.reso': 0.1 }))), { 'filter.reso': 0.78 });
  assert.deepEqual(plain(questStepChanges(step, patchWith({ 'filter.reso': 1 }))), { 'filter.reso': 0.78 });
});

test('手本どおりの操作: show があっても、すでに条件を満たしているつまみは動かさない', () => {
  const step = { done: [{ id: 'ampEnv.release', op: 'lte', value: 0.03, show: 0.01 }] };
  assert.deepEqual(plain(questStepChanges(step, patchWith({ 'ampEnv.release': 0.02 }))), {});
});

test('手本どおりの操作: 配線のステップは、ボタンで配線したときと同じ副作用（変調元=LFO1・深さ0.5）を含む', () => {
  assert.deepEqual(plain(questStepChanges(GUIDE.steps[2], patchWith({}))),
    { 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5 });
  // すでに深さが付いているときは、その深さを保つ
  assert.deepEqual(plain(questStepChanges(GUIDE.steps[2], patchWith({ 'mod1.amt': 0.3 }))),
    { 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.3 });
});

test('手本どおりの操作: 同じステップに深さの条件があれば、配線の既定の深さより優先する', () => {
  const step = { done: [{ id: 'mod1.dst', op: 'is', value: 'oscA.level' }, { id: 'mod1.amt', op: 'near', value: 0.8 }] };
  assert.deepEqual(plain(questStepChanges(step, patchWith({}))),
    { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.level', 'mod1.amt': 0.8 });
});

test('手本どおりの操作: 配線を外すステップは、変調元も外す', () => {
  const step = { done: [{ id: 'mod1.dst', op: 'is', value: 'none' }] };
  const wired = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5 });
  assert.deepEqual(plain(questStepChanges(step, wired)), { 'mod1.src': 'none', 'mod1.dst': 'none' });
});

test('道筋: 開始時の状態（init）から、各ステップの開始時と完了時のパッチを順に返す', () => {
  const walk = plain(questWalk(LEARN));
  assert.equal(walk.length, 3);
  assert.equal(walk[0].before['filter.cutoff'], 2000);
  assert.equal(walk[0].after['filter.cutoff'], 500);
  assert.equal(walk[1].before['filter.cutoff'], 500);
  assert.equal(walk[1].after['filter.cutoff'], 8000);
  // 音を鳴らすだけのステップはパッチを変えない
  assert.deepEqual(walk[2].after, walk[2].before);
});

test('完成形: レシピを手本どおりに最後まで進めたパッチ（お手本の音）になる', () => {
  assert.deepEqual(plain(questFinalPatch(GUIDE)), patchWith({
    'oscA.wave': 'square', 'filter.cutoff': 1000,
    'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.8,
  }));
});

test('ズレの検出: つまみの条件を満たしていない最初のステップ番号を返す（すべて満たせば -1）', () => {
  assert.equal(questFirstUnmetStep(GUIDE, patchWith({})), 0);
  assert.equal(questFirstUnmetStep(GUIDE, patchWith({ 'oscA.wave': 'square' })), 1);
  const finished = plain(questFinalPatch(GUIDE));
  assert.equal(questFirstUnmetStep(GUIDE, finished), -1);
  assert.equal(questFirstUnmetStep(GUIDE, Object.assign({}, finished, { 'filter.cutoff': 5000 })), 1);
});

test('ズレの検出: 「音を鳴らす」条件は見ない（つまみの状態だけで判定する）', () => {
  const quest = { steps: [{ done: [{ ev: 'play' }] }, { done: [{ id: 'oscA.wave', op: 'is', value: 'sine' }] }] };
  assert.equal(questFirstUnmetStep(quest, patchWith({ 'oscA.wave': 'sine' })), -1);
  assert.equal(questFirstUnmetStep(quest, patchWith({ 'oscA.wave': 'saw' })), 1);
});

// ---- 進行（いま何ステップ目か） ----

test('進行: 条件を満たすまでは同じステップにとどまる', () => {
  const s0 = questSessionStart(LEARN);
  assert.equal(s0.stepIdx, 0);
  assert.equal(s0.finished, false);
  const r = questSessionAdvance(LEARN, s0, patchWith({ 'filter.cutoff': 2000 }));
  assert.equal(r.session.stepIdx, 0);
  assert.deepEqual(plain(r.completed), []);
  assert.equal(r.session.finished, false);
});

test('進行: 条件を満たすと次のステップへ進み、完了したステップ番号を返す', () => {
  const r = questSessionAdvance(LEARN, questSessionStart(LEARN), patchWith({ 'filter.cutoff': 400 }));
  assert.equal(r.session.stepIdx, 1);
  assert.deepEqual(plain(r.completed), [0]);
  assert.equal(r.session.finished, false);
});

test('進行: 実験クエストは、最後のステップを終えるとクリアになる', () => {
  let s = questSessionStart(LEARN);
  s = questSessionAdvance(LEARN, s, patchWith({ 'filter.cutoff': 400 })).session;
  s = questSessionAdvance(LEARN, s, patchWith({ 'filter.cutoff': 9000 })).session;
  assert.equal(s.stepIdx, 2);
  // 鳴らしていない間は進まない
  const waiting = questSessionAdvance(LEARN, s, patchWith({ 'filter.cutoff': 9000 }));
  assert.equal(waiting.session.stepIdx, 2);
  assert.equal(waiting.session.finished, false);
  const played = questSessionAdvance(LEARN, questSessionEvent(s, 'play'), patchWith({ 'filter.cutoff': 9000 }));
  assert.deepEqual(plain(played.completed), [2]);
  assert.equal(played.session.finished, true);
});

test('進行: 音を鳴らした記録は、次のステップへ持ち越さない', () => {
  const quest = { kind: 'learn', steps: [{ done: [{ ev: 'play' }] }, { done: [{ ev: 'play' }] }] };
  const r = questSessionAdvance(quest, questSessionEvent(questSessionStart(quest), 'play'), patchWith({}));
  assert.deepEqual(plain(r.completed), [0]);
  assert.equal(r.session.stepIdx, 1);
  assert.equal(r.session.finished, false);
});

test('進行: 複数のステップの条件が同時に満たされていれば、まとめて進む', () => {
  const r = questSessionAdvance(GUIDE, questSessionStart(GUIDE), patchWith({ 'oscA.wave': 'square', 'filter.cutoff': 1000 }));
  assert.deepEqual(plain(r.completed), [0, 1]);
  assert.equal(r.session.stepIdx, 2);
});

test('進行: レシピは、最後まで進んでも完成形とズレたステップがあればそこへ戻し、クリアにしない', () => {
  let s = questSessionStart(GUIDE);
  s = questSessionAdvance(GUIDE, s, patchWith({ 'oscA.wave': 'square', 'filter.cutoff': 1000 })).session;
  // 途中でカットオフを大きく動かしてしまい、そのまま残りの手順（配線・深さ）を終えた
  const drifted = patchWith({
    'oscA.wave': 'square', 'filter.cutoff': 5000,
    'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.8,
  });
  const r = questSessionAdvance(GUIDE, s, drifted);
  assert.equal(r.session.finished, false);
  assert.equal(r.session.stepIdx, 1);
  assert.equal(r.regressedTo, 1);

  // ズレを直すと、残りは満たされたままなので一気にクリアまで進む
  const fixed = Object.assign({}, drifted, { 'filter.cutoff': 1000 });
  const r2 = questSessionAdvance(GUIDE, r.session, fixed);
  assert.equal(r2.session.finished, true);
  assert.equal(r2.regressedTo, null);
});

test('進行: 戻されたあと、すでに通過した「音を鳴らす」ステップは鳴らし直さなくてよい', () => {
  const quest = {
    kind: 'guide',
    steps: [
      { done: [{ id: 'oscA.wave', op: 'is', value: 'square' }] },
      { done: [{ ev: 'play' }] },
      { done: [{ id: 'filter.cutoff', op: 'near', value: 1000 }] },
    ],
  };
  let s = questSessionStart(quest);
  s = questSessionAdvance(quest, s, patchWith({ 'oscA.wave': 'square' })).session;
  s = questSessionAdvance(quest, questSessionEvent(s, 'play'), patchWith({ 'oscA.wave': 'square' })).session;
  assert.equal(s.stepIdx, 2);
  // 波形を元に戻してしまってから最後の手順を終える → 最初のステップへ戻される
  const r = questSessionAdvance(quest, s, patchWith({ 'oscA.wave': 'saw', 'filter.cutoff': 1000 }));
  assert.equal(r.session.stepIdx, 0);
  assert.equal(r.session.finished, false);
  // 波形を直せば、鳴らし直さなくてもクリアになる
  const r2 = questSessionAdvance(quest, r.session, patchWith({ 'oscA.wave': 'square', 'filter.cutoff': 1000 }));
  assert.equal(r2.session.finished, true);
});

test('進行: クリア後は、つまみを動かしても状態が変わらない', () => {
  const quest = { kind: 'learn', steps: [{ done: [{ id: 'oscA.wave', op: 'is', value: 'sine' }] }] };
  const done = questSessionAdvance(quest, questSessionStart(quest), patchWith({ 'oscA.wave': 'sine' })).session;
  assert.equal(done.finished, true);
  const again = questSessionAdvance(quest, done, patchWith({ 'oscA.wave': 'saw' }));
  assert.equal(again.session.finished, true);
  assert.deepEqual(plain(again.completed), []);
});

// ---- 「鳴らして確かめる」は、つまみを合わせたあとの音だけを数える ----

const TURN_AND_PLAY = {
  kind: 'learn', init: {},
  steps: [
    { done: [{ id: 'filter.cutoff', op: 'lte', value: 500 }, { ev: 'play' }] },
    { done: [{ ev: 'play' }] },
  ],
};

test('鳴らす: つまみを合わせる前に鳴らした音は、確かめたことに数えない', () => {
  const s0 = questSessionStart(TURN_AND_PLAY);
  // まだカットオフが高いまま鳴らした → 数えない
  const early = questSessionPlayed(TURN_AND_PLAY, s0, patchWith({ 'filter.cutoff': 2000 }));
  const r = questSessionAdvance(TURN_AND_PLAY, early, patchWith({ 'filter.cutoff': 400 }));
  assert.equal(r.session.stepIdx, 0, 'つまみを合わせたあとの音を聴いていないのに進んだ');
  // カットオフを下げてから鳴らした → 数える
  const after = questSessionPlayed(TURN_AND_PLAY, r.session, patchWith({ 'filter.cutoff': 400 }));
  const r2 = questSessionAdvance(TURN_AND_PLAY, after, patchWith({ 'filter.cutoff': 400 }));
  assert.equal(r2.session.stepIdx, 1);
});

test('鳴らす: 鳴らすだけのステップは、いつ鳴らしても数える', () => {
  let s = questSessionStart(TURN_AND_PLAY);
  s = questSessionPlayed(TURN_AND_PLAY, s, patchWith({ 'filter.cutoff': 400 }));
  s = questSessionAdvance(TURN_AND_PLAY, s, patchWith({ 'filter.cutoff': 400 })).session;
  assert.equal(s.stepIdx, 1);
  s = questSessionPlayed(TURN_AND_PLAY, s, patchWith({ 'filter.cutoff': 9000 }));
  assert.equal(questSessionAdvance(TURN_AND_PLAY, s, patchWith({ 'filter.cutoff': 9000 })).session.finished, true);
});

test('鳴らす: クリア後は記録しない', () => {
  const quest = { kind: 'learn', steps: [{ done: [{ ev: 'play' }] }] };
  const done = questSessionAdvance(quest, questSessionPlayed(quest, questSessionStart(quest), patchWith({})), patchWith({})).session;
  assert.equal(done.finished, true);
  assert.equal(questSessionPlayed(quest, done, patchWith({})), done);
});

test('鳴らす: アタック・ディケイ・リリースのステップは、押さえたままの音では確かめられない（弾き直しが要る）', () => {
  const need = (id) => questStepNeedsFreshNote({ done: [{ id, op: 'gte', value: 0.5 }, { ev: 'play' }] });
  assert.equal(need('ampEnv.attack'), true);
  assert.equal(need('ampEnv.decay'), true);
  assert.equal(need('ampEnv.release'), true);
  // サステインとそれ以外のつまみは、押さえたままでも変化が聴こえる
  assert.equal(need('ampEnv.sustain'), false);
  assert.equal(need('filter.cutoff'), false);
  assert.equal(questStepNeedsFreshNote({ done: [{ ev: 'play' }] }), false);
});

// ---- レシピ: 手順に出てこないつまみ（お手本と同じ音になっているか） ----
// レシピのゴールは「完成した音がお手本と同じ」こと。手順のつまみが合っていても、手順に出てこない
// つまみ（例: フィルターのタイプ）を動かしていれば、別の音になっている

test('レシピ: 手順に出てこないつまみが完成形からずれていたら、そのつまみを返す', () => {
  const final = plain(questFinalPatch(GUIDE));
  assert.deepEqual(plain(questStrayParams(GUIDE, final)), []);
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'filter.type': 'hp12' }))), ['filter.type']);
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'filter.type': 'hp12', 'lfo1.rateHz': 9 }))),
    ['filter.type', 'lfo1.rateHz']);
});

test('レシピ: 全体の音量は音色ではないので、動いていても数えない', () => {
  const final = plain(questFinalPatch(GUIDE));
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'master.gain': 0.9 }))), []);
});

test('旧レシピでは音が1声のままならユニゾン設定を戻す必要はなく、幅のある複数声は判定する', () => {
  const final = plain(questFinalPatch(GUIDE));
  for (const patch of [{ 'oscA.unison': 7 }, { 'oscA.detune': 30 }]) {
    assert.deepEqual(plain(questStrayParams(GUIDE, { ...final, ...patch })), []);
  }
  delete final['oscA.unison'];
  delete final['oscA.detune'];
  assert.deepEqual(plain(questStrayParams(GUIDE, final)), []);
  assert.deepEqual(plain(questStrayParams(GUIDE, { ...final, 'oscA.unison': 3, 'oscA.detune': 10 })), ['oscA.unison', 'oscA.detune']);
});

test('Bを使わないレシピでは、消音中の波形・半音を自由に変えられる。鳴らしたらレベルだけを戻す', () => {
  const final = plain(questFinalPatch(GUIDE));
  const muted = { ...final, 'oscB.wave': 'square', 'oscB.semi': 24 };
  assert.deepEqual(plain(questStrayParams(GUIDE, muted)), []);
  assert.deepEqual(plain(questStrayParams(GUIDE, { ...muted, 'oscB.level': 0.01 })), ['oscB.level']);
  for (const id of ctx.OSC_B_IDS) delete muted[id];
  assert.deepEqual(plain(questStrayParams(GUIDE, muted)), []);
});

test('レシピ: ほんの少しの動き（答え合わせの許容幅の内側）は数えない', () => {
  const final = plain(questFinalPatch(GUIDE));
  // レゾナンスは既定10%。回転量で6%以内（〜16%）は同じ音として扱う
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'filter.reso': 0.14 }))), []);
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'filter.reso': 0.4 }))), ['filter.reso']);
});

test('レシピ: 手順に出てくるつまみは、ここでは数えない（ステップの条件が判定する）', () => {
  const final = plain(questFinalPatch(GUIDE));
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'filter.cutoff': 5000 }))), []);
});

test('レシピ: 配線したあとに深さを動かすと、手順に深さが無くても別の音なので数える', () => {
  const quest = {
    kind: 'guide', init: {},
    steps: [{ done: [{ id: 'mod1.dst', op: 'is', value: 'oscA.level' }] }],
  };
  const final = plain(questFinalPatch(quest)); // 配線の副作用で深さ50%
  assert.deepEqual(plain(questStrayParams(quest, Object.assign({}, final, { 'mod1.amt': 0.95 }))), ['mod1.amt']);
});

test('進行: レシピは、手順のつまみが全部合っていても、手順に無いつまみがずれていればクリアにしない', () => {
  const final = plain(questFinalPatch(GUIDE));
  const drifted = Object.assign({}, final, { 'filter.type': 'hp12' });
  const r = questSessionAdvance(GUIDE, questSessionStart(GUIDE), drifted);
  assert.equal(r.session.finished, false);
  assert.deepEqual(plain(r.stray), ['filter.type']);
  // いまのステップは最後のステップのまま（画面が「いまやること」を見失わない）
  assert.equal(r.session.stepIdx, GUIDE.steps.length - 1);
  assert.equal(r.regressedTo, null);

  // 元に戻すとクリアになる
  const r2 = questSessionAdvance(GUIDE, r.session, final);
  assert.equal(r2.session.finished, true);
  assert.deepEqual(plain(r2.stray), []);
});

test('進行: 実験は、手順に無いつまみを動かしていてもクリアになる（お手本の音が無い）', () => {
  const quest = { kind: 'learn', init: {}, steps: [{ done: [{ id: 'oscA.wave', op: 'is', value: 'sine' }] }] };
  const r = questSessionAdvance(quest, questSessionStart(quest), patchWith({ 'oscA.wave': 'sine', 'filter.type': 'hp12' }));
  assert.equal(r.session.finished, true);
  assert.deepEqual(plain(r.stray), []);
});

// ---- 道のり（数・地図・つぎの一歩を、同じ材料から作る） ----

const CHAPTERS = [{ id: 'a', title: 'A章' }, { id: 'b', title: 'B章' }];
const QUESTS = [
  { id: 'a1', chapter: 'a', kind: 'learn' }, { id: 'a2', chapter: 'a', kind: 'guide' },
  { id: 'b1', chapter: 'b', kind: 'learn' }, { id: 'b2', chapter: 'b', kind: 'challenge' }, { id: 'b3', chapter: 'b', kind: 'challenge' },
];
function states(view) {
  return view.rows.map((row) => row.cells.map((c) => c.state));
}

// ---- 判定の予約（手が止まってから確かめる・鳴らしてから少し待つ） ----
// 予約は { at: 時刻(ms), byPlay: 音を鳴らしたことによる予約か }

test('判定の予約: 予約が無ければ、いまから待ち時間のあとに予約する', () => {
  assert.deepEqual(plain(questEvalDeadline(null, 1000, 350, false)), { at: 1350, byPlay: false });
  assert.deepEqual(plain(questEvalDeadline(null, 1000, 900, true)), { at: 1900, byPlay: true });
});

test('判定の予約: つまみを動かしている間は、手が止まるまで後ろへずらす', () => {
  assert.deepEqual(plain(questEvalDeadline({ at: 1350, byPlay: false }, 1200, 350, false)), { at: 1550, byPlay: false });
});

test('判定の予約: 音を鳴らしたときは、先に鳴らした音の予約を後ろへずらさない（1周が短いくり返しでも判定が走る）', () => {
  // 1周550msのくり返し。0msで鳴って900msに予約 → 550msでまた鳴っても、最初の予約が生きている
  let pending = plain(questEvalDeadline(null, 0, 900, true));
  assert.equal(pending.at, 900);
  pending = plain(questEvalDeadline(pending, 550, 900, true));
  assert.equal(pending.at, 900, 'くり返しの次の周で、予約が後ろへずれた');
});

test('判定の予約: つまみを合わせた直後に鳴らしても、つまみの予約は流用しない（鳴らしてから待ち時間が経つまで進めない）', () => {
  // 1000msにつまみを止めた（1350msに予約）→ 1300msに鍵盤を押した。1350msに判定すると、押して50msで手順が進み、
  // 変えた音を聴く前に説明が出てしまう
  const pending = plain(questEvalDeadline({ at: 1350, byPlay: false }, 1300, 900, true));
  assert.deepEqual(pending, { at: 2200, byPlay: true });
});

test('判定の予約: 音を鳴らしたとき、先の予約のほうが遅ければ、鳴らしてからの待ち時間に合わせる', () => {
  assert.deepEqual(plain(questEvalDeadline({ at: 5000, byPlay: true }, 1000, 900, true)), { at: 1900, byPlay: true });
});

test('判定の予約: 鳴らしたあとにつまみを動かしたら、手が止まるのを待つ予約に切り替える', () => {
  assert.deepEqual(plain(questEvalDeadline({ at: 1900, byPlay: true }, 1100, 350, false)), { at: 1450, byPlay: false });
});

// ---- クエストで使うつまみ（かんたん表示で隠れているノブを、クエストの間ずっと出しておく） ----

test('クエストで使うつまみ: 完了条件と、光らせる部品に出てくるつまみを、重複なく返す', () => {
  const quest = { steps: [
    { focus: ['oscA.octave', '@keys'], done: [{ id: 'oscA.octave', op: 'is', value: -1 }, { ev: 'play' }] },
    { focus: ['oscA.level'], done: [{ id: 'oscA.level', op: 'near', value: 0.6 }] },
    { focus: [], done: [{ id: 'oscA.octave', op: 'is', value: 0 }] },
  ] };
  assert.deepEqual(plain(questUsedParamIds(quest)).sort(), ['oscA.level', 'oscA.octave']);
});

test('クエストで使うつまみ: 配線のステップは、つなぎ先としてクリックするノブも含める（ピッチはファイン）', () => {
  const quest = { steps: [
    { focus: ['@assign'], done: [{ id: 'mod1.dst', op: 'is', value: 'oscA.pitch' }] },
  ] };
  assert.deepEqual(plain(questUsedParamIds(quest)).sort(), ['mod1.dst', 'oscA.fine']);
});

test('クエストで使うつまみ: 手順の無いクエスト（再現）は空', () => {
  assert.deepEqual(plain(questUsedParamIds({ kind: 'challenge', recipe: 'x' })), []);
});

test('道のり: 何も終えていなければ、最初のクエストが「つぎ」になる', () => {
  const view = questPathView(CHAPTERS, QUESTS, {});
  assert.equal(view.done, 0);
  assert.equal(view.total, 5);
  assert.equal(view.next.id, 'a1');
  assert.deepEqual(plain(states(view)), [['next', 'todo'], ['todo', 'todo', 'todo']]);
  assert.deepEqual(plain(view.rows.map((r) => r.cells.map((c) => c.label))), [['1-1', '1-2'], ['2-1', '2-2', '2-3']]);
  assert.deepEqual(plain(view.rows.map((r) => [r.done, r.total])), [[0, 2], [0, 3]]);
});

test('道のり: 順に進めている間は、終えたクエストの次が「つぎ」になる', () => {
  const view = questPathView(CHAPTERS, QUESTS, { a1: true });
  assert.equal(view.done, 1);
  assert.equal(view.next.id, 'a2');
  assert.deepEqual(plain(states(view)), [['done', 'next'], ['todo', 'todo', 'todo']]);
});

test('道のり: 飛ばしたクエストがあっても、「つぎ」はいちばん先まで進んだところの続きを指す', () => {
  // a2 を飛ばして b1 をクリアした。手前の a2 へ引き戻さず、b1 の次（b2）を指す。a2 は「まだ」のまま地図に残る
  const view = questPathView(CHAPTERS, QUESTS, { a1: true, b1: true });
  assert.equal(view.done, 2);
  assert.equal(view.next.id, 'b2');
  assert.deepEqual(plain(states(view)), [['done', 'todo'], ['done', 'next', 'todo']]);
  assert.deepEqual(plain(view.rows.map((r) => [r.done, r.total])), [[1, 2], [1, 3]]);
});

test('道のり: 先に残りが無くなったら、「つぎ」は手前で飛ばしたクエストへ戻る', () => {
  const view = questPathView(CHAPTERS, QUESTS, { a1: true, b1: true, b2: true, b3: true });
  assert.equal(view.next.id, 'a2');
  assert.deepEqual(plain(states(view)), [['done', 'next'], ['done', 'done', 'done']]);
});

test('道のり: すべて終えたら「つぎ」は無い', () => {
  const view = questPathView(CHAPTERS, QUESTS, { a1: true, a2: true, b1: true, b2: true, b3: true });
  assert.equal(view.done, 5);
  assert.equal(view.next, null);
  assert.deepEqual(plain(states(view)), [['done', 'done'], ['done', 'done', 'done']]);
});

test('道のり: 一覧に無いIDの完了記録は数えない', () => {
  const view = questPathView(CHAPTERS, QUESTS, { zzz: true, a1: true });
  assert.equal(view.done, 1);
});

test('道のり: どの章にも属さないクエストは、数にも地図にも入れない', () => {
  const view = questPathView(CHAPTERS, QUESTS.concat({ id: 'x1', chapter: 'nope', kind: 'learn' }), { x1: true });
  assert.equal(view.total, 5);
  assert.equal(view.done, 0);
});

test('道のり: 順番は配列の並びではなく章の並びで決まる', () => {
  const shuffled = [QUESTS[2], QUESTS[3], QUESTS[0], QUESTS[4], QUESTS[1]];
  const view = questPathView(CHAPTERS, shuffled, {});
  assert.equal(view.next.id, 'a1');
  assert.deepEqual(plain(view.rows.map((r) => r.cells.map((c) => c.quest.id))), [['a1', 'a2'], ['b1', 'b2', 'b3']]);
});

// ---- ランク（クエストの難しさと、プレイヤーの到達度） ----

const RANK_RECIPES = [
  { id: 'easy', title: 'やさしい', goal: '', difficulty: 1 },
  { id: 'mid', title: 'ふつう', goal: '', difficulty: 2 },
  { id: 'hard', title: 'むずかしい', goal: '', difficulty: 3 },
];
const RANK_QUESTS = [
  { id: 'l1', chapter: 'a', kind: 'learn' }, { id: 'l2', chapter: 'a', kind: 'learn' },
  { id: 'g1', chapter: 'a', kind: 'guide' },
  { id: 'easy', chapter: 'a', kind: 'challenge', recipe: 'easy' },
  { id: 'mid', chapter: 'a', kind: 'challenge', recipe: 'mid' },
  { id: 'hard', chapter: 'a', kind: 'challenge', recipe: 'hard' },
];

test('クエストのランク: 実験はD、レシピはC、再現は課題の難しさに応じて B / A / S', () => {
  assert.deepEqual(RANK_QUESTS.map((q) => questRank(q, RANK_RECIPES)), ['D', 'D', 'C', 'B', 'A', 'S']);
});

test('クエストのランク: 元の課題が見つからない再現は、再現のいちばん下（B）として扱う', () => {
  assert.equal(questRank({ id: 'gone', kind: 'challenge', recipe: 'gone' }, RANK_RECIPES), 'B');
});

test('プレイヤーのランク: クリアしたクエストの点（D=1, C=2, B=3, A=4, S=5）の合計で上がる', () => {
  // 合計16点。到達に必要な点は、D=最初の1点、C=15%（3点）、B=35%（6点）、A=60%（10点）、S=90%（15点）
  const rankOf = (ids) => plain(questPlayerRank(RANK_QUESTS, RANK_RECIPES, Object.fromEntries(ids.map((id) => [id, true]))));
  assert.deepEqual(rankOf([]), { rank: 'E', points: 0, total: 16, next: 'D', toNext: 1 });
  assert.deepEqual(rankOf(['l1']), { rank: 'D', points: 1, total: 16, next: 'C', toNext: 2 });
  assert.deepEqual(rankOf(['l1', 'l2', 'g1']), { rank: 'C', points: 4, total: 16, next: 'B', toNext: 2 });
  assert.deepEqual(rankOf(['l1', 'l2', 'g1', 'easy']), { rank: 'B', points: 7, total: 16, next: 'A', toNext: 3 });
  assert.deepEqual(rankOf(['l1', 'l2', 'g1', 'easy', 'mid']), { rank: 'A', points: 11, total: 16, next: 'S', toNext: 4 });
  assert.deepEqual(rankOf(['l1', 'l2', 'g1', 'easy', 'mid', 'hard']), { rank: 'S', points: 16, total: 16, next: null, toNext: 0 });
});

test('プレイヤーのランク: 難しいクエストだけを先に解いても、点が届けばそのランクになる', () => {
  // S（5点）+ A（4点）= 9点。B（6点）には届き、A（10点）には1点足りない
  assert.deepEqual(plain(questPlayerRank(RANK_QUESTS, RANK_RECIPES, { hard: true, mid: true })),
    { rank: 'B', points: 9, total: 16, next: 'A', toNext: 1 });
});

test('プレイヤーのランク: 一覧に無いIDの完了記録は点に入れない', () => {
  assert.equal(questPlayerRank(RANK_QUESTS, RANK_RECIPES, { zzz: true }).points, 0);
});

test('プレイヤーのランク: クエストが1つも無いときは、最高ランク扱いにしない', () => {
  assert.deepEqual(plain(questPlayerRank([], RANK_RECIPES, {})), { rank: 'E', points: 0, total: 0, next: null, toNext: 0 });
});

test('課題の追加前の最高ランクは、保存時期に応じたクエストの満点で引き継ぐ', () => {
  const quests = ['osc', 'motion', 'layers'].map((chapter) => ({ id: chapter, chapter, kind: 'learn' }));
  quests.push({ id: 'unison', chapter: 'layers', kind: 'challenge', catalog: 4 });
  const done = { osc: true };
  // 満点が1点、2点、3点の時期では、同じ1点でも獲得したランクが異なる。
  assert.equal(ctx.questCarryRank(quests, [], done), 'S');
  assert.equal(ctx.questCarryRank(quests, [], done, 'E'), 'B');
  assert.equal(ctx.questCarryRank(quests, [], done, 'A'), 'A');
  assert.equal(ctx.questCarryRank(quests, [], done, undefined, 3), 'C');
  assert.equal(ctx.questCarryRank(quests, [], done, 'B', 3), 'B');
  const oldDone = { osc: true, layers: true };
  assert.equal(questPlayerRank(quests, [], oldDone).rank, 'C');
  assert.equal(ctx.questCarryRank(quests, [], oldDone, 'E', 3), 'A');
  assert.equal(ctx.questCarryRank(quests, [], { ...oldDone, unison: true }, 'E', 3), 'A');
  assert.equal(ctx.questCarryRank(quests, [], {}), 'E');
});

// ---- 題名とねらいの解決 ----

test('再現クエストの題名とねらいは、元の課題（レシピ）から引く', () => {
  const recipes = [{ id: 'pluck', title: 'プラック', goal: 'ポロンと弾いて消える音' }];
  assert.deepEqual(plain(questInfo({ id: 'pluck', kind: 'challenge', recipe: 'pluck' }, recipes)),
    { title: 'プラック', goal: 'ポロンと弾いて消える音' });
});

test('実験・レシピの題名とねらいは、クエスト自身のものを使う', () => {
  assert.deepEqual(plain(questInfo({ id: 'q', kind: 'learn', title: '波形', goal: '倍音を見る' }, [])),
    { title: '波形', goal: '倍音を見る' });
});

test('元の課題が見つからない再現クエストは、IDを題名にして画面に undefined を出さない', () => {
  assert.deepEqual(plain(questInfo({ id: 'gone', kind: 'challenge', recipe: 'gone' }, [])), { title: 'gone', goal: '' });
});

test('ノブの印は回転量で示し、選択肢・つなぎ先・演奏を除く', () => {
  const id = 'filter.cutoff';
  const n = (v) => ctx.normParam(id, v);
  const targets = (done) => plain(ctx.questKnobTargets({ done }));
  const cond = (op, value, show) => ({ id, op, value, show });
  assert.deepEqual(targets([cond('near', 1000)])[id],
    { lo: n(1000) - ctx.RECIPE_DEFAULT_TOL, hi: n(1000) + ctx.RECIPE_DEFAULT_TOL, at: n(1000) });
  assert.deepEqual(targets([{ ...cond('near', 20), tol: 0.1 }])[id], { lo: 0, hi: 0.1, at: 0 });
  assert.deepEqual(targets([{ ...cond('near', 18000), tol: 0.1 }])[id], { lo: 0.9, hi: 1, at: 1 });
  assert.deepEqual(targets([cond('gte', 800)])[id], { lo: n(800), hi: 1, at: n(800) });
  assert.deepEqual(targets([cond('lte', 1500, 1200)])[id], { lo: 0, hi: n(1500), at: n(1200) });
  const bounds = [cond('lte', 1500, 1200), cond('gte', 800)];
  for (const pair of [bounds, bounds.slice().reverse()]) {
    assert.deepEqual(targets(pair)[id], { lo: n(800), hi: n(1500), at: n(1200) });
  }
  const at = ctx.normParam('oscA.octave', -1);
  assert.deepEqual(targets([{ id: 'oscA.octave', op: 'is', value: -1 },
    { id: 'oscA.wave', op: 'is', value: 'square' }, { id: 'mod1.dst', op: 'is', value: 'none' },
    { id: 'mod1.src', op: 'is', value: 'none' }, { ev: 'play' }]), { 'oscA.octave': { lo: at, hi: at, at } });
});

test('札は条件順に並び、同じノブの範囲とつなぐ操作をまとめる', () => {
  const step = { done: [
    { id: 'oscA.wave', op: 'is', value: 'sine' }, { id: 'filter.cutoff', op: 'gte', value: 800 },
    { ev: 'play' }, { id: 'filter.cutoff', op: 'lte', value: 1500, show: 1000 },
    { id: 'mod1.src', op: 'is', value: 'lfo1' }, { id: 'mod1.dst', op: 'is', value: 'oscA.pitch' },
  ] };
  const patch = patchWith({ 'oscA.wave': 'sine', 'filter.cutoff': 1800, 'mod1.dst': 'oscA.pitch' });
  assert.deepEqual(plain(ctx.questStepChips(step, patch, {})), [
    { type: 'param', id: 'oscA.wave', name: 'OSC A 波形', text: 'サイン', met: true },
    { type: 'param', id: 'filter.cutoff', name: 'カットオフ', text: '1kHz', met: false },
    { type: 'play', text: '弾く', met: false }, { type: 'wire', text: 'LFO1 → ファイン', met: false },
  ]);
  Object.assign(patch, { 'filter.cutoff': 900, 'mod1.src': 'lfo1' });
  assert.ok(ctx.questStepChips(step, patch, { play: true }).every((c) => c.met));
});

test('札は方向・整数・近似値をノブと同じ単位で示す', () => {
  const step = { done: [
    { id: 'lfo1.shape', op: 'is', value: 'tri' }, { id: 'oscA.octave', op: 'is', value: -1 },
    { id: 'ampEnv.attack', op: 'lte', value: 0.03, show: 0.01 }, { id: 'filter.cutoff', op: 'gte', value: 8000 },
    { id: 'mod1.amt', op: 'near', value: 0.5 }, { id: 'mod1.dst', op: 'is', value: 'none' },
  ] };
  const chips = plain(ctx.questStepChips(step, defaultPatch(), {}));
  assert.equal(chips[0].name, 'LFO1 波形');
  assert.deepEqual(chips.map((c) => c.text), ['三角', '-1oct', '↓ 10ms', '↑ 8kHz', '50%', 'LFO1 を外す']);
});

test('結果の1行は short を優先し、無ければ最初の句点の手前まで', () => {
  assert.equal(ctx.questStepHeadline({ learned: '一文目。二文目。' }), '一文目');
  assert.equal(ctx.questStepHeadline({ learned: '句点なし' }), '句点なし');
  assert.equal(ctx.questStepHeadline({ learned: '長い説明。', short: '説明' }), '説明');
});

// ---- 導線: 課題の1行・最初に鳴らすもの・再現の次の一手（2026-11-29） ----
// 本人の言葉:「どんな課題を出されていてどう近づければいいのか」「最初に見本の音が出てくれたりするとよりわかりやすい」
// 「説明から入って、それを再現するような形にしたくて」

test('課題の1行: 再現はお手本のねらい、実験・レシピは今の手順の指示', () => {
  const recipes = [{ id: 'pluck', title: 'プラック', goal: 'ポロンと弾いて消える音' }];
  assert.equal(ctx.questTaskLine({ id: 'pluck', kind: 'challenge', recipe: 'pluck' }, recipes, null), 'ポロンと弾いて消える音');
  const s0 = questSessionStart();
  assert.equal(ctx.questTaskLine(LEARN, recipes, s0), 's0');
  assert.equal(ctx.questTaskLine(LEARN, recipes, Object.assign({}, s0, { stepIdx: 2, reached: 2 })), 's2');
});

test('課題の1行: クリアしたあと・元の課題が無いときは空（undefined を画面に出さない）', () => {
  assert.equal(ctx.questTaskLine(LEARN, [], { stepIdx: 3, reached: 3, events: {}, finished: true }), '');
  assert.equal(ctx.questTaskLine({ id: 'gone', kind: 'challenge', recipe: 'gone' }, [], null), '');
});

test('見本で動かす設定: 手本どおりの操作のうち、今の値から実際に変わるものだけ', () => {
  const ids = (step, patch) => plain(ctx.questStepDemoIds(step, patch));
  assert.deepEqual(ids(LEARN.steps[0], patchWith({ 'filter.cutoff': 2000 })), ['filter.cutoff']);
  // もう合っている（あとは鳴らすだけ）・鳴らすだけのステップは、実演する動きが無い
  assert.deepEqual(ids(LEARN.steps[0], patchWith({ 'filter.cutoff': 400 })), []);
  assert.deepEqual(ids(LEARN.steps[2], patchWith({})), []);
  // つなぐ操作は、つなぐ元・深さ・つなぎ先がまとめて変わる
  assert.deepEqual(ids(GUIDE.steps[2], patchWith({})).sort(), ['mod1.amt', 'mod1.dst', 'mod1.src']);
});

test('最初に鳴らす: お手本を自動で鳴らすのは、お手本がある種類（再現・レシピ）で、決まりがオンのとき', () => {
  const rules = { learn: { target: false, demo: 'each' }, guide: { target: true, demo: 'off' }, challenge: { target: true, demo: 'off' } };
  assert.equal(ctx.questAutoTarget({ kind: 'challenge' }, rules), true);
  assert.equal(ctx.questAutoTarget({ kind: 'guide' }, rules), true);
  assert.equal(ctx.questAutoTarget({ kind: 'learn' }, rules), false);
  // 実験にはお手本が無い。決まりを書き間違えても、鳴らすことにしない
  assert.equal(ctx.questAutoTarget({ kind: 'learn' }, { learn: { target: true, demo: 'off' } }), false);
  assert.equal(ctx.questAutoTarget({ kind: 'guide' }, { guide: { target: false, demo: 'each' } }), false);
  // 既定の決まりは1か所（QUEST_AUTO）。再現は、開いたときにお手本を鳴らす
  assert.equal(ctx.questAutoTarget({ kind: 'challenge' }), true);
});

const AUTO_EACH = { learn: { target: false, demo: 'each' } };
const FRESH = { cleared: false, skipped: false, shown: [] };

test('見本を自動で出す: まだクリアしていない実験の、動かすものがあるステップの頭', () => {
  const s = questSessionStart();
  assert.equal(ctx.questAutoDemo(LEARN, s, FRESH, patchWith({ 'filter.cutoff': 2000 }), AUTO_EACH), true);
});

test('見本を自動で出さない: クリア済み・止めたあと・見せたステップ・戻されたステップ・クリア後', () => {
  const patch = patchWith({ 'filter.cutoff': 2000 });
  const s = questSessionStart();
  const off = (session, auto, p) => ctx.questAutoDemo(LEARN, session, auto, p || patch, AUTO_EACH);
  assert.equal(off(s, Object.assign({}, FRESH, { cleared: true })), false, 'クリア済みのやり直し');
  assert.equal(off(s, Object.assign({}, FRESH, { skipped: true })), false, '自動の見本を止めたあと');
  assert.equal(off(s, Object.assign({}, FRESH, { shown: [0] })), false, 'もう見せたステップ');
  assert.equal(off({ stepIdx: 0, reached: 2, events: {}, finished: false }, FRESH), false, '戻されたステップ');
  assert.equal(off({ stepIdx: 3, reached: 3, events: {}, finished: true }, FRESH), false, 'クリア後');
});

test('見本を自動で出さない: 実演する動きが無いステップ（鳴らすだけ・もう合っている）', () => {
  const play = { stepIdx: 2, reached: 2, events: {}, finished: false };
  assert.equal(ctx.questAutoDemo(LEARN, play, FRESH, patchWith({ 'filter.cutoff': 9000 }), AUTO_EACH), false);
  assert.equal(ctx.questAutoDemo(LEARN, questSessionStart(), FRESH, patchWith({ 'filter.cutoff': 300 }), AUTO_EACH), false);
});

test('見本を自動で出す範囲は、決まり（each / first / off）で変わる', () => {
  const patch = patchWith({ 'filter.cutoff': 300 }); // 2つめのステップ（8kHz以上へ上げる）は、まだ動かすものがある
  const second = { stepIdx: 1, reached: 1, events: {}, finished: false };
  const first = questSessionStart();
  const start = patchWith({ 'filter.cutoff': 2000 });
  assert.equal(ctx.questAutoDemo(LEARN, second, FRESH, patch, { learn: { demo: 'each' } }), true);
  assert.equal(ctx.questAutoDemo(LEARN, second, FRESH, patch, { learn: { demo: 'first' } }), false);
  assert.equal(ctx.questAutoDemo(LEARN, first, FRESH, start, { learn: { demo: 'first' } }), true);
  assert.equal(ctx.questAutoDemo(LEARN, first, FRESH, start, { learn: { demo: 'off' } }), false);
  assert.equal(ctx.questAutoDemo(LEARN, first, FRESH, start, {}), false, '決まりに無い種類は出さない');
  // レシピも、決まりを each にすれば出る
  assert.equal(ctx.questAutoDemo(GUIDE, first, FRESH, patchWith({}), { guide: { demo: 'each' } }), true);
  // 再現には手順が無い
  assert.equal(ctx.questAutoDemo({ id: 'c', kind: 'challenge', recipe: 'c' }, null, FRESH, patchWith({}), { challenge: { demo: 'each' } }), false);
});

test('最初に鳴らすものの既定の決まり（QUEST_AUTO）は、3つの種類すべてを持ち、値が正しい', () => {
  for (const kind of ['learn', 'guide', 'challenge']) {
    const rule = ctx.QUEST_AUTO[kind];
    assert.ok(rule, `${kind}: 決まりが無い`);
    assert.equal(typeof rule.target, 'boolean', `${kind}: target は真偽値`);
    assert.ok(['each', 'first', 'off'].includes(rule.demo), `${kind}: demo=${rule.demo}`);
  }
  assert.equal(ctx.QUEST_AUTO.learn.target, false, '実験にはお手本が無い');
  assert.equal(ctx.QUEST_AUTO.challenge.target, true, '再現は、開いたときにお手本を鳴らす（本人の要望）');
  assert.equal(ctx.QUEST_AUTO.challenge.demo, 'off', '再現には手順の見本が無い');
});

// 再現の次の一手: 手本 → 聴き比べ → （ノブ）→ 聴き比べ → 答え合わせ → ヒント →（ノブ）→ …
function flowAfter(...events) {
  return events.reduce((flow, ev) => ctx.questFlowOn(flow, ev), ctx.questFlowStart());
}

test('再現の次の一手: まだ聴いていなければ「手本」、聴いたら「聴き比べ」', () => {
  assert.equal(ctx.questFlowNext(flowAfter(), 3), 'target');
  assert.equal(ctx.questFlowNext(flowAfter('target'), 3), 'compare');
});

test('再現の次の一手: 聴き比べたあとは、ノブを触る番（押すボタンは無い）', () => {
  assert.equal(ctx.questFlowNext(flowAfter('target', 'compare'), 3), null);
});

test('再現の次の一手: ノブを動かしたら「聴き比べ」、聴き比べたら「答え合わせ」', () => {
  assert.equal(ctx.questFlowNext(flowAfter('target', 'compare', 'change'), 3), 'compare');
  assert.equal(ctx.questFlowNext(flowAfter('target', 'compare', 'change', 'compare'), 3), 'check');
  // 聴き比べは、手本を聴いたことにもなる（最初の手本を止めて、すぐ聴き比べた人）
  assert.equal(ctx.questFlowNext(flowAfter('change', 'compare'), 3), 'check');
});

test('再現の次の一手: 答え合わせでズレが残ったら「ヒント」。開いたら、またノブを触る番', () => {
  const checked = flowAfter('target', 'change', 'compare', 'check');
  assert.equal(ctx.questFlowNext(checked, 3), 'hint');
  assert.equal(ctx.questFlowNext(checked, 0), null, 'ヒントを使い切っていたら、押すボタンは無い');
  assert.equal(ctx.questFlowNext(ctx.questFlowOn(checked, 'hint'), 2), null);
  // ノブを動かすと、前の聴き比べ・答え合わせ・ヒントは古くなる
  assert.equal(ctx.questFlowNext(flowAfter('target', 'change', 'compare', 'check', 'hint', 'change'), 2), 'compare');
});

test('再現の次の一手: 記録は書き換えず、新しい記録を返す。知らない出来事は無視する', () => {
  const start = ctx.questFlowStart();
  const next = ctx.questFlowOn(start, 'target');
  assert.notEqual(next, start);
  assert.equal(start.heard, false);
  assert.deepEqual(plain(ctx.questFlowOn(next, 'unknown')), plain(next));
});

// ---- どこで使われている音か ----

test('使われている所: 実験・レシピはクエスト自身、再現は元の課題から引く', () => {
  const tag = { usedIn: 'ファミコンのメロディ', usedFact: 'パルス波の幅は3種類。', refs: ['https://a.example/', 'https://b.example/'] };
  assert.deepEqual(plain(ctx.questUsedIn(Object.assign({ id: 'q', kind: 'guide' }, tag), [])),
    { tag: 'ファミコンのメロディ', fact: 'パルス波の幅は3種類。' });
  const recipes = [Object.assign({ id: 'wobble', title: 'ウォブルベース' }, tag)];
  assert.deepEqual(plain(ctx.questUsedIn({ id: 'wobble', kind: 'challenge', recipe: 'wobble' }, recipes)),
    { tag: 'ファミコンのメロディ', fact: 'パルス波の幅は3種類。' });
});

test('使われている所: 書いていないクエストは null（空の札を出さない）', () => {
  assert.equal(ctx.questUsedIn({ id: 'q', kind: 'learn' }, []), null);
  assert.equal(ctx.questUsedIn({ id: 'gone', kind: 'challenge', recipe: 'gone' }, []), null);
  assert.equal(ctx.questUsedIn({ id: 'p', kind: 'challenge', recipe: 'p' }, [{ id: 'p' }]), null);
});

test('使われている所: 事実の文は、実験・レシピではいつでも、再現ではクリアしたあとだけ出す（答えの手がかりになる）', () => {
  assert.equal(ctx.questShowsFact({ kind: 'learn' }, false), true);
  assert.equal(ctx.questShowsFact({ kind: 'guide' }, false), true);
  assert.equal(ctx.questShowsFact({ kind: 'challenge' }, false), false);
  assert.equal(ctx.questShowsFact({ kind: 'challenge' }, true), true);
});

test('見本を自動で出さない: ノブがもう合格の範囲に入っているステップ（手本の値とぴったり同じでなくても）', () => {
  // 「1kHzくらい」の手順で、もう 1.05kHz に合っている。実演する動き（1kHz へ動かす）はあるが、
  // 合っているノブをロックして少しだけ動かして見せる意味は無い（Codex の監査の指摘）
  const second = { stepIdx: 1, reached: 1, events: {}, finished: false };
  const rules = { guide: { demo: 'each' } };
  const inRange = patchWith({ 'oscA.wave': 'square', 'filter.cutoff': 1050 });
  assert.ok(plain(ctx.questStepDemoIds(GUIDE.steps[1], inRange)).length > 0, '前提: 実演する動きはある');
  assert.equal(ctx.questAutoDemo(GUIDE, second, FRESH, inRange, rules), false);
  assert.equal(ctx.questAutoDemo(GUIDE, second, FRESH, patchWith({ 'oscA.wave': 'square', 'filter.cutoff': 4000 }), rules), true);
});

test('最初に鳴らすものの既定の決まり: 実験は各ステップの頭で見本、レシピは開いたときに完成形の音（本人が選んだ範囲）', () => {
  // 決まりを渡さずに判定する（既定の QUEST_AUTO がそのまま使われる経路）。値を変えたら、ここが落ちる
  const second = { stepIdx: 1, reached: 1, events: {}, finished: false };
  assert.equal(ctx.questAutoDemo(LEARN, second, FRESH, patchWith({ 'filter.cutoff': 300 })), true, '実験の2つめのステップで、見本が自動で出ない');
  assert.equal(ctx.questAutoDemo(GUIDE, questSessionStart(), FRESH, patchWith({})), false, 'レシピで、手順の見本が自動で出ている');
  assert.equal(ctx.questAutoTarget({ kind: 'guide' }), true, 'レシピを開いたときに、完成形の音が鳴らない');
  assert.equal(ctx.questAutoTarget({ kind: 'learn' }), false);
  assert.equal(ctx.QUEST_AUTO.learn.demo, 'each');
  assert.equal(ctx.QUEST_AUTO.guide.demo, 'off');
  assert.equal(ctx.QUEST_AUTO.guide.target, true);
});

test('レシピ: 手順に出てこない「半音」「オクターブ」は、1段ずれただけでも別の音として数える', () => {
  // 回転量で比べると、半音1つ（1/24）は許容幅の内側に入り、半音ずれた音のままクリアできていた
  const final = plain(questFinalPatch(GUIDE));
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'oscA.semi': 1 }))), ['oscA.semi']);
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'oscA.semi': -1 }))), ['oscA.semi']);
  assert.deepEqual(plain(questStrayParams(GUIDE, Object.assign({}, final, { 'oscA.octave': 1 }))), ['oscA.octave']);
  assert.deepEqual(plain(questStrayParams(GUIDE, final)), []);
});

// ---- 耳で合わせる手順（2回目以降のノブは、数値を伏せる） ----

const {
  questCondKey, questStepKeys, questSeenKeys, questStepMode, questClueStages, questClueShown,
  questStepDirections, questStepClues, questStepSample, questAutoSample, questProximityRule, questTaskLine: taskLine,
  questAutoDemo: autoDemo, questStepChips: stepChips,
} = ctx;

// カットオフを2回・波形を2種類・つなぎ先を2種類・音量・「変わらない」手順を含む実験
const EAR = {
  id: 't-ear', chapter: 'c1', kind: 'learn', init: {},
  steps: [
    { say: 'カットオフを1000Hzに', done: [{ id: 'filter.cutoff', op: 'near', value: 1000 }, { ev: 'play' }], learned: 'l' },
    { say: 'カットオフを200Hzまで下げる', done: [{ id: 'filter.cutoff', op: 'lte', value: 300, show: 200 }, { ev: 'play' }], learned: 'l' },
    { say: '波形を矩形に', done: [{ id: 'oscA.wave', op: 'is', value: 'square' }, { ev: 'play' }], learned: 'l' },
    { say: '波形をサインに', done: [{ id: 'oscA.wave', op: 'is', value: 'sine' }, { ev: 'play' }], learned: 'l' },
    { say: '波形を矩形に戻す', done: [{ id: 'oscA.wave', op: 'is', value: 'square' }, { ev: 'play' }], learned: 'l' },
    { say: '弾く', done: [{ ev: 'play' }], learned: 'l' },
    { say: '音量を40%に', done: [{ id: 'master.gain', op: 'near', value: 0.4 }, { ev: 'play' }], learned: 'l' },
    { say: 'カットオフを全開に', done: [{ id: 'filter.cutoff', op: 'gte', value: 15000 }, { ev: 'play' }], learned: 'l', noEffect: true },
    { say: 'LFO1をカットオフにつなぐ', done: [{ id: 'mod1.src', op: 'is', value: 'lfo1' }, { id: 'mod1.dst', op: 'is', value: 'filter.cutoff' }, { ev: 'play' }], learned: 'l' },
    { say: 'LFO1をピッチにつなぐ', done: [{ id: 'mod1.dst', op: 'is', value: 'oscA.pitch' }, { ev: 'play' }], learned: 'l' },
    { say: 'LFO1をカットオフにつなぐ', done: [{ id: 'mod1.dst', op: 'is', value: 'filter.cutoff' }, { ev: 'play' }], learned: 'l' },
  ],
};

test('questCondKey: ノブはIDごと、選択肢とつなぎ先は値ごとに数える', () => {
  assert.equal(questCondKey({ id: 'filter.cutoff', op: 'near', value: 1000 }), 'filter.cutoff');
  assert.equal(questCondKey({ id: 'oscA.octave', op: 'is', value: -1 }), 'oscA.octave');
  assert.equal(questCondKey({ id: 'oscA.wave', op: 'is', value: 'square' }), 'oscA.wave=square');
  assert.equal(questCondKey({ id: 'mod1.dst', op: 'is', value: 'filter.cutoff' }), 'mod1.dst=filter.cutoff');
  // 変調元（画面に部品が無い）と、音を鳴らす条件は数えない
  assert.deepEqual(plain(questStepKeys(EAR.steps[8])), ['mod1.dst=filter.cutoff']);
  assert.deepEqual(plain(questStepKeys(EAR.steps[5])), []);
});

test('questStepMode: 初めてのノブは見せ、2回目以降は耳で合わせる', () => {
  const modes = EAR.steps.map((_, i) => questStepMode(EAR, i, []));
  assert.deepEqual(modes, [
    'show', // カットオフは初めて
    'ear',  // カットオフは2回目
    'show', // 矩形は初めて
    'show', // サインは初めて（波形のノブは触ったが、選択肢は値ごと）
    'ear',  // 矩形は2回目
    'play', // 鳴らすだけ
    'show', // 音量（手本の音量は自分の設定に合わせるので、耳では合わせられない）
    'show', // 「変わらない」ことを確かめる手順
    'show', // カットオフへつなぐのは初めて
    'show', // ピッチへつなぐのは初めて
    'ear',  // カットオフへつなぐのは2回目
  ]);
});

test('questStepMode: クリア済みのクエストで触ったノブは、最初の手順から耳で合わせる', () => {
  const seen = plain(questSeenKeys([EAR], { 't-ear': true }));
  assert.ok(seen.includes('filter.cutoff') && seen.includes('oscA.wave=sine') && seen.includes('mod1.dst=oscA.pitch'));
  assert.deepEqual(plain(questSeenKeys([EAR], {})), []);
  assert.equal(questStepMode(EAR, 0, seen), 'ear');
  assert.equal(questStepMode(EAR, 3, seen), 'ear');
  // 音量と「変わらない」手順は、何度目でも見せる
  assert.equal(questStepMode(EAR, 6, seen), 'show');
  assert.equal(questStepMode(EAR, 7, seen), 'show');
});

test('questStepMode: clues が show のクエストと、決まりが show の種類は、全部の手順を見せる', () => {
  const seen = plain(questSeenKeys([EAR], { 't-ear': true }));
  const shown = Object.assign({}, EAR, { clues: 'show' });
  assert.equal(questStepMode(shown, 1, seen), 'show');
  assert.equal(questStepMode(shown, 5, seen), 'play');
  assert.equal(questStepMode(EAR, 1, seen, { learn: 'show', guide: 'ear' }), 'show');
  assert.equal(questStepMode(Object.assign({}, EAR, { kind: 'guide' }), 1, seen, { learn: 'show', guide: 'ear' }), 'ear');
  // 既定の決まり: 実験もレシピも、2回目以降のノブは耳で合わせる
  assert.deepEqual(plain(ctx.QUEST_CLUES), { learn: 'ear', guide: 'ear' });
});

test('questClueStages: ヒントは 向き → 範囲 → 実演。選択肢とつなぎ先には向きが無い', () => {
  assert.deepEqual(plain(questClueStages(EAR.steps[1])), ['dir', 'range', 'demo']);
  assert.deepEqual(plain(questClueStages(EAR.steps[4])), ['range', 'demo']);
  assert.deepEqual(plain(questClueStages(EAR.steps[10])), ['range', 'demo']);
  // 範囲まで開いたら、値を見せる
  assert.equal(questClueShown(EAR.steps[1], 0), false);
  assert.equal(questClueShown(EAR.steps[1], 1), false);
  assert.equal(questClueShown(EAR.steps[1], 2), true);
  assert.equal(questClueShown(EAR.steps[4], 0), false);
  assert.equal(questClueShown(EAR.steps[4], 1), true);
});

test('questStepDirections: 今の値から見て、上げるか下げるか。もう合っているノブは ok', () => {
  assert.deepEqual(plain(questStepDirections(EAR.steps[1], patchWith({ 'filter.cutoff': 1000 }))), { 'filter.cutoff': 'down' });
  assert.deepEqual(plain(questStepDirections(EAR.steps[1], patchWith({ 'filter.cutoff': 250 }))), { 'filter.cutoff': 'ok' });
  assert.deepEqual(plain(questStepDirections(EAR.steps[0], patchWith({ 'filter.cutoff': 200 }))), { 'filter.cutoff': 'up' });
  assert.deepEqual(plain(questStepDirections(EAR.steps[0], patchWith({ 'filter.cutoff': 9000 }))), { 'filter.cutoff': 'down' });
  // 範囲（以上と以下の組）は、範囲の外にいる側で決まる
  const range = { done: [{ id: 'filter.reso', op: 'gte', value: 0.4 }, { id: 'filter.reso', op: 'lte', value: 0.7, show: 0.5 }] };
  assert.equal(questStepDirections(range, patchWith({ 'filter.reso': 0.1 }))['filter.reso'], 'up');
  assert.equal(questStepDirections(range, patchWith({ 'filter.reso': 0.9 }))['filter.reso'], 'down');
  assert.equal(questStepDirections(range, patchWith({ 'filter.reso': 0.45 }))['filter.reso'], 'ok');
  // 選択肢とつなぎ先は返さない
  assert.deepEqual(plain(questStepDirections(EAR.steps[4], patchWith({}))), {});
});

// 伏せた札に、答えにつながる文字が1つも無いこと（数字・単位・選択肢の名前・つなぎ先の名前・達成の印）
function leaks(chips) {
  const text = chips.map((c) => c.text).join(' ').replaceAll('LFO1', ''); // 部品の名前の「1」は数えない
  return /[0-9０-９]|Hz|ms|秒|%|oct|矩形|サイン|三角|ノコギリ|カットオフ|ピッチ|外す/.test(text) || chips.some((c) => c.met);
}

test('questStepClues: 耳で合わせる手順は、値を「?」にして、達成の印も出さない', () => {
  // ノブが合格の範囲に入っていても、札には出さない（回しながら印を見れば、耳を使わずに合わせられてしまう）
  const inRange = patchWith({ 'filter.cutoff': 200 });
  const chips = plain(questStepClues(EAR.steps[1], inRange, {}, 0, null));
  assert.deepEqual(chips.map((c) => [c.type, c.name || '', c.text, c.met]), [
    ['param', 'カットオフ', '?', false],
    ['play', '', '弾く', false],
  ]);
  assert.equal(leaks(chips), false);
  // 選択肢とつなぎ先も同じ
  assert.equal(leaks(plain(questStepClues(EAR.steps[4], patchWith({ 'oscA.wave': 'square' }), {}, 0, null))), false);
  const wire = plain(questStepClues(EAR.steps[10], patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5 }), {}, 0, null));
  assert.deepEqual(wire.map((c) => c.text), ['LFO1 → ?', '弾く']);
  assert.equal(leaks(wire), false);
});

test('questStepClues: ヒントを開くたびに、出る情報が増えるだけ（向き → 値）', () => {
  const patch = patchWith({ 'filter.cutoff': 1000 });
  const dirs = questStepDirections(EAR.steps[1], patch);
  const dir = plain(questStepClues(EAR.steps[1], patch, {}, 1, dirs));
  assert.equal(dir[0].text, '↓');
  assert.equal(leaks(dir), false);
  // 向きは、開いた時点のものを出し続ける（今の値では決め直さない。矢印が反転する位置で、答えが分かってしまうため）
  const moved = plain(questStepClues(EAR.steps[1], patchWith({ 'filter.cutoff': 100 }), {}, 1, dirs));
  assert.equal(moved[0].text, '↓');
  assert.equal(moved[0].met, false);
  // 範囲まで開いたら、見せる手順と同じ札（値・達成の印）になる
  const shown = plain(questStepClues(EAR.steps[1], patchWith({ 'filter.cutoff': 100 }), {}, 2, dirs));
  assert.deepEqual(shown, plain(stepChips(EAR.steps[1], patchWith({ 'filter.cutoff': 100 }), {})));
  assert.equal(shown[0].met, true);
  // もう合っているノブは「そのまま」
  const ok = questStepDirections(EAR.steps[1], patchWith({ 'filter.cutoff': 250 }));
  assert.equal(plain(questStepClues(EAR.steps[1], patchWith({ 'filter.cutoff': 250 }), {}, 1, ok))[0].text, 'そのまま');
});

test('questTaskLine: 値を伏せている間は、指示文（数字が入っている）を出さない', () => {
  const session = { stepIdx: 1, reached: 1, events: {}, finished: false };
  assert.equal(taskLine(EAR, [], session), 'カットオフを200Hzまで下げる');
  assert.equal(taskLine(EAR, [], session, false), 'カットオフを200Hzまで下げる');
  const hidden = taskLine(EAR, [], session, true);
  assert.ok(hidden.length > 0 && hidden.length <= 20);
  assert.ok(!/[0-9０-９]|Hz|カットオフ/.test(hidden), hidden);
  assert.ok(hidden.includes('手本'));
  // レシピの手本は完成形なので、1つの手順では同じ音にならない。言い方を分ける
  const guideLine = taskLine(Object.assign({}, EAR, { kind: 'guide' }), [], session, true);
  assert.ok(guideLine.includes('手本') && guideLine !== hidden);
  assert.equal(taskLine(EAR, [], Object.assign({}, session, { finished: true }), true), '');
});

test('questStepSample: 手本の音は、今の音に、その手順の変更だけを重ねたもの', () => {
  const live = patchWith({ 'oscA.wave': 'square', 'filter.cutoff': 1000 });
  const changes = questStepChanges(EAR.steps[1], live);
  const sample = plain(questStepSample(changes, live));
  assert.equal(sample['filter.cutoff'], 200); // 指示文に書いた数字（show）で止まる
  assert.equal(sample['oscA.wave'], 'square'); // ほかのノブは今の音に従う
  // 入った時点で決めた変更を使う。あとでノブを動かしても、手本の音は動かない
  const later = plain(questStepSample(changes, patchWith({ 'oscA.wave': 'sine', 'filter.cutoff': 5000 })));
  assert.equal(later['filter.cutoff'], 200);
  assert.equal(later['oscA.wave'], 'sine');
  assert.equal(live['filter.cutoff'], 1000); // 引数を書き換えない
});

test('耳で合わせる手順では、自動の実演を出さず、実験だけ手本の音を自動で鳴らす', () => {
  const session = { stepIdx: 1, reached: 1, events: {}, finished: false };
  const auto = { cleared: false, skipped: false, shown: [] };
  const patch = patchWith({ 'filter.cutoff': 1000 });
  assert.equal(autoDemo(EAR, session, auto, patch), true);
  assert.equal(autoDemo(EAR, session, auto, patch, undefined, 'show'), true);
  assert.equal(autoDemo(EAR, session, auto, patch, undefined, 'ear'), false); // 実演は、ノブを答えの位置まで回して見せてしまう
  assert.equal(questAutoSample(EAR, session, auto, 'ear'), true);
  assert.equal(questAutoSample(EAR, session, auto, 'show'), false);
  assert.equal(questAutoSample(EAR, session, auto, 'play'), false);
  // クリア済みのやり直しでも鳴らす（手本の音が課題そのものなので）。止めた人・もう鳴らした手順では鳴らさない
  assert.equal(questAutoSample(EAR, session, Object.assign({}, auto, { cleared: true }), 'ear'), true);
  assert.equal(questAutoSample(EAR, session, Object.assign({}, auto, { skipped: true }), 'ear'), false);
  assert.equal(questAutoSample(EAR, session, Object.assign({}, auto, { shown: [1] }), 'ear'), false);
  assert.equal(questAutoSample(EAR, Object.assign({}, session, { finished: true }), auto, 'ear'), false);
  // レシピの手本は完成形のまま。開いたときに1回鳴らしているので、手順ごとには鳴らさない
  assert.equal(questAutoSample(Object.assign({}, EAR, { kind: 'guide' }), session, auto, 'ear'), false);
});

test('questProximityRule: 近さの枠は、ランクが上がるほど減らす（B 常に / A 答え合わせのときだけ / S 出さない）', () => {
  assert.equal(questProximityRule('B'), 'live');
  assert.equal(questProximityRule('A'), 'check');
  assert.equal(questProximityRule('S'), 'off');
  assert.equal(questProximityRule('D'), 'off');
  assert.equal(questProximityRule(undefined), 'off');
});

// ---- Codex の監査（2026-11-29）で見つかった経路 ----

const { questStepFixed, questFramesKept, questAnswerNamed } = ctx;

test('questStepFixed: 手本で固定するのは、手順の条件に出てくる設定の全部（もう合っているものは、入った時点の値）', () => {
  // WT位置はもう95%以上。波形だけを変える手順
  const step = { done: [{ id: 'oscA.wave', op: 'is', value: 'wt.harm' }, { id: 'oscA.wtPos', op: 'gte', value: 0.95 }, { ev: 'play' }] };
  const entry = patchWith({ 'oscA.wave': 'wt.pulse', 'oscA.wtPos': 1 });
  const fixed = plain(questStepFixed(step, entry));
  assert.deepEqual(fixed, { 'oscA.wave': 'wt.harm', 'oscA.wtPos': 1 });
  // あとでWT位置を0%にしても、手本は手順の条件を満たしたまま（手本どおりにしても進めない、を防ぐ）
  const sample = questStepSample(fixed, patchWith({ 'oscA.wave': 'wt.pulse', 'oscA.wtPos': 0, 'filter.cutoff': 500 }));
  assert.equal(step.done.filter((c) => !c.ev).every((c) => questCondMet(c, sample)), true);
  assert.equal(sample['filter.cutoff'], 500); // 手順に出てこないノブは、今の音に従う
});

test('questStepMode: 高さのノブを2つ以上使う手順は、何度目でも見せる（同じ高さを別の組み合わせで作れるため）', () => {
  const q = {
    id: 't-pitch', chapter: 'c1', kind: 'learn', init: {},
    steps: [
      { say: 's', done: [{ id: 'oscA.semi', op: 'is', value: 7 }, { ev: 'play' }], learned: 'l' },
      { say: 's', done: [{ id: 'oscA.fine', op: 'gte', value: 90 }, { ev: 'play' }], learned: 'l' },
      { say: 's', done: [{ id: 'oscA.semi', op: 'is', value: 0 }, { id: 'oscA.fine', op: 'gte', value: 90 }, { ev: 'play' }], learned: 'l' },
      { say: 's', done: [{ id: 'oscA.semi', op: 'is', value: 5 }, { ev: 'play' }], learned: 'l' },
    ],
  };
  assert.deepEqual(q.steps.map((_, i) => questStepMode(q, i, [])), ['show', 'show', 'show', 'ear']);
});

test('questStepMode: 答えが題名・札・事実・導入・直前の説明に書いてある手順は、伏せない', () => {
  const base = {
    id: 't-named', chapter: 'c1', kind: 'guide', init: {},
    steps: [
      { say: 's', done: [{ id: 'oscA.wave', op: 'is', value: 'tri' }, { ev: 'play' }], learned: '柔らかい音になりました。' },
      { say: 's', done: [{ id: 'filter.cutoff', op: 'near', value: 500 }, { ev: 'play' }], learned: 'こもりました。' },
    ],
  };
  const seen = ['oscA.wave=tri', 'filter.cutoff'];
  assert.deepEqual(base.steps.map((_, i) => questStepMode(base, i, seen)), ['ear', 'ear']);
  for (const key of ['title', 'usedIn', 'usedFact', 'intro']) {
    const named = Object.assign({}, base, { [key]: 'ファミコンの三角波のベース' });
    assert.equal(questAnswerNamed(named, 0), true, key);
    assert.deepEqual(named.steps.map((_, i) => questStepMode(named, i, seen)), ['show', 'ear'], key);
  }
  // 直前の手順の説明に、次の手順の値が書いてある
  const told = JSON.parse(JSON.stringify(base));
  told.steps[0].learned = '次は500Hzまで下げます。';
  assert.deepEqual(told.steps.map((_, i) => questStepMode(told, i, seen)), ['ear', 'show']);
  // 「1500Hz」の中の「500Hz」は、答えが書いてあることにしない
  told.steps[0].learned = '1500Hzより上が削れています。';
  assert.equal(questAnswerNamed(told, 1), false);
  // もう合っている設定（この手順では動かさない）の名前は、答えではない
  const kept = JSON.parse(JSON.stringify(base));
  kept.steps[1].done.unshift({ id: 'oscA.wave', op: 'is', value: 'tri' });
  kept.steps[0].learned = '三角の柔らかい音になりました。';
  assert.equal(questAnswerNamed(kept, 1), false);
});

test('questFramesKept: 答え合わせの時点の枠は、今の近さと変わっていないものだけ残す', () => {
  const frames = { 'block-oscA': 1, 'block-filter': 0.4, 'block-lfo1': 0 };
  // フィルターを動かした（近さが変わった）・LFO1 は音に効かなくなって枠の対象から外れた
  assert.deepEqual(plain(questFramesKept(frames, { 'block-oscA': 1, 'block-filter': 0.7 })), { 'block-oscA': 1 });
  // 値が変わっていなければ（初期値のノブをダブルクリックしただけ）、消さない
  assert.deepEqual(plain(questFramesKept(frames, frames)), frames);
  assert.deepEqual(plain(questFramesKept(null, frames)), {});
});

test('同じ元の枠を入れ替えても判定でき、深さの目印は実際の枠に付く', () => {
  const p = patchWith({ 'mod4.src': 'env2', 'mod4.dst': 'filter.cutoff', 'mod4.amt': 0.35,
    'mod3.src': 'env2', 'mod3.dst': 'oscA.level', 'mod3.amt': -0.2 });
  const step = { done: [{ id: 'mod3.dst', op: 'is', value: 'filter.cutoff' },
    { id: 'mod3.amt', op: 'near', value: 0.35 }] };
  assert.equal(questStepMet(step, p), true);
  assert.deepEqual(Object.keys(ctx.questKnobTargets(step, p)), ['mod4.amt']);
  const target = patchWith({ 'mod3.src': 'env2', 'mod3.dst': 'filter.cutoff', 'mod3.amt': 0.35,
    'mod4.src': 'env2', 'mod4.dst': 'oscA.level', 'mod4.amt': -0.2 });
  assert.deepEqual(plain(ctx.recipeJudgeAll(p, target)), []);
  assert.deepEqual(plain(ctx.recipeJudgeAll(target, p)), []);
  p['mod4.amt'] = -0.35;
  assert.deepEqual(plain(ctx.recipeJudgeAll(p, target)), ['env2Mod']);
});

test('手順・初期値・目標から使う枠を決める', () => {
  const q = { init: { 'mod2.amt': 0.2 }, steps: [{ done: [{ id: 'mod3.dst', value: 'oscA.pitch' }] }] };
  const ids = ctx.questUsedParamIds(q, { target: { 'mod4.dst': 'filter.cutoff' } });
  assert.deepEqual(plain(ids).sort(), ['filter.cutoff', 'mod2.amt', 'mod3.dst', 'mod4.dst', 'oscA.fine']);
});

test('手順の条件の枠も逆順で書ける', () => {
  const p = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.4,
    'mod2.src': 'lfo1', 'mod2.dst': 'oscA.pitch', 'mod2.amt': -0.2 });
  const step = { done: [{ id: 'mod1.dst', op: 'is', value: 'oscA.pitch' },
    { id: 'mod2.dst', op: 'is', value: 'filter.cutoff' }, { id: 'mod1.amt', op: 'near', value: -0.2 }] };
  assert.ok(questStepMet(step, p));
  assert.deepEqual(Object.keys(ctx.questKnobTargets(step, p)), ['mod2.amt']);
  assert.deepEqual(plain(ctx.questStepDemoIds(step, p)), []);
});

test('満点が増えても最高ランクを保ち、次のランクまでの点を新しい満点で数える', () => {
  const quests = Array.from({ length: 100 }, (_, i) => ({ id: String(i), kind: 'learn' }));
  const done = Object.fromEntries(quests.slice(0, 30).map((q) => [q.id, true]));
  assert.deepEqual(plain(questPlayerRank(quests, [], done, 'B')), { rank: 'B', points: 30, total: 100, next: 'A', toNext: 30 });
  assert.equal(questPlayerRank(quests, [], done, '壊れた値').rank, 'C');
  assert.equal(questPlayerRank(quests, [], done, 'S').next, null);
});

test('耳で合わせる手本は枠が入れ替わっても、同じ先の深さだけを変える', () => {
  const entry = patchWith({ 'mod3.src': 'env2', 'mod3.dst': 'filter.cutoff', 'mod3.amt': 0.5 });
  const step = { done: [{ id: 'mod3.amt', op: 'near', value: 0.8 }] };
  const fixed = ctx.questStepFixed(step, entry);
  const live = patchWith({ 'mod3.src': 'env2', 'mod3.dst': 'oscA.level', 'mod3.amt': -0.4,
    'mod4.src': 'env2', 'mod4.dst': 'filter.cutoff', 'mod4.amt': 0.2 });
  const sample = ctx.questStepSample(fixed, live, step);
  assert.equal(sample['mod4.amt'], 0.8);
  assert.equal(sample['mod3.amt'], -0.4);
  assert.equal(live['mod4.amt'], 0.2);
});

test('2本目を先につないでいても、つなぐ見本は空いた枠を使って元の線を残す', () => {
  const q = { steps: [{ keepDest: 'oscA.level', done: [
    { id: 'mod1.src', op: 'is', value: 'lfo1' }, { id: 'mod1.dst', op: 'is', value: 'filter.cutoff' }, { ev: 'play' },
  ] }] };
  const step = q.steps[0];
  const fixed = ctx.questStepFixed(step, defaultPatch());
  const live = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.level', 'mod1.amt': -0.4 });
  for (const sample of [
    ctx.questStepSample(fixed, live, step), { ...live, ...questStepChanges(step, live) },
  ]) {
    assert.equal(sample['mod1.amt'], -0.4);
    assert.equal(sample['mod1.dst'], 'oscA.level');
    assert.equal(sample['mod2.dst'], 'filter.cutoff');
    assert.equal(questStepMet(step, sample, { play: true }), true);
  }
});

test('課題がまだ無い場合も記録済みのランクを表示できる', () => {
  assert.deepEqual(plain(questPlayerRank([], [], {}, 'A')), { rank: 'A', points: 0, total: 0, next: null, toNext: 0 });
});
