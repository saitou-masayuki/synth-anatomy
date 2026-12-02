import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_LIMITS } from '../functions/_lib/ask-relay.js';

// 「Claude に聞く」の画面側の純粋ロジック（ask-engine.js）の検査。
// 画面の状態を文章にする・中継の応答を読む・利用者に見せる短い文を決める、の3つ。

const ctx = createContext({ TextEncoder });
for (const file of [
  '../content-params.js', '../wavetables.js', '../mod-engine.js', '../describe-engine.js',
  '../recipe-engine.js', '../content-recipes.js', '../quest-engine.js', '../content-quests.js', '../ask-engine.js',
]) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
// const で宣言された一覧（QUEST_BLOCK_NAMES など）は vm の外から見えないので、関数と var だけを取り出す
const {
  ASK_Q_MAX, ASK_CTX_BYTES, ASK_MESSAGES,
  askByteLen, askCleanQuestion, askClip, askPatchLines, askContextText, askPlaceholder,
  askStatusOf, askIsStream, askPostFailure, askFeed, askApply, askFailed, askFinish, askIsLasting, askMessage,
  defaultPatch, QUESTS, RECIPES, questTaskLine, questStepChips,
} = ctx;

const plain = (x) => JSON.parse(JSON.stringify(x));
const patchWith = (overrides) => Object.assign(plain(defaultPatch()), overrides);
const quest = (id) => QUESTS.find((q) => q.id === id);

// ---------- 中継と決まりをそろえる ----------

test('質問の長さと画面の状態の大きさの上限は、中継と同じ値', () => {
  assert.equal(ASK_Q_MAX, ASK_LIMITS.questionChars);
  assert.equal(ASK_CTX_BYTES, ASK_LIMITS.contextBytes);
});

test('バイト数は UTF-8 で数える（日本語は1文字3バイト）', () => {
  assert.equal(askByteLen(''), 0);
  assert.equal(askByteLen('abc'), 3);
  assert.equal(askByteLen('あい'), 6);
  assert.equal(askByteLen('😀'), 4);
});

// ---------- 質問の整え ----------

test('質問は、前後の空白を落とし、続く空白や改行を1つにまとめる', () => {
  assert.equal(askCleanQuestion('  カットオフ\n って　何？  '), 'カットオフ って 何？');
  assert.equal(askCleanQuestion('   '), '');
  assert.equal(askCleanQuestion(null), '');
  assert.equal(askCleanQuestion(undefined), '');
});

test('長すぎる質問は、送る前に上限の文字数で切る（絵文字の途中で切らない）', () => {
  const long = 'あ'.repeat(ASK_Q_MAX + 50);
  assert.equal([...askCleanQuestion(long)].length, ASK_Q_MAX);
  const emoji = '😀'.repeat(ASK_Q_MAX + 5);
  const cleaned = askCleanQuestion(emoji);
  assert.ok(askByteLen(cleaned) <= ASK_LIMITS.questionBytes, 'バイト数の上限にも収める');
  assert.ok(!/[\uD800-\uDBFF]$/.test(cleaned), '絵文字の前半だけが残っていない');
});

test('大きさの上限で切るとき、文字の途中では切らない', () => {
  assert.equal(askClip('あいうえお', 100), 'あいうえお');
  const cut = askClip('あいうえお', 9);
  assert.ok(askByteLen(cut) <= 9);
  assert.ok(cut.endsWith('…'), '切ったことが分かる');
  assert.equal(cut, 'あい…');
  assert.equal(askClip('😀😀😀', 7), '😀…');
  assert.equal(askClip('abc', 0), '');
  assert.equal(askClip('', 10), '');
});

// ---------- ノブの状態 ----------

test('ノブの状態は、ブロックごとに、画面と同じ名前と値で書く', () => {
  const lines = plain(askPatchLines(patchWith({ 'filter.cutoff': 1000, 'oscA.wave': 'wt.vowel', 'oscA.wtPos': 0.5 })));
  assert.equal(lines.length, 5);
  assert.equal(lines[0], 'OSC A: 波形 WT母音、WT位置 50%、オクターブ 0oct、半音 0st、ファイン 0c、レベル 80%');
  assert.equal(lines[1], 'FILTER: タイプ ローパス、カットオフ 1kHz、レゾナンス 10%');
  assert.equal(lines[2], 'ENV1: アタック 5ms、ディケイ 300ms、サステイン 80%、リリース 300ms');
  assert.equal(lines[3], 'LFO1: 波形 サイン、速さ 2Hz、深さ 0%、つなぎ先 なし');
  assert.equal(lines[4], 'OUT: 音量 35%');
});

test('LFO1 のつなぎ先は、クリックしたノブの名前で書く', () => {
  const wired = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.5 });
  assert.equal(plain(askPatchLines(wired))[3], 'LFO1: 波形 サイン、速さ 2Hz、深さ 50%、つなぎ先 ファイン（ピッチ）');
  const cutoff = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': -0.3 });
  assert.ok(plain(askPatchLines(cutoff))[3].endsWith('深さ -30%、つなぎ先 カットオフ'));
  // つなぐ元が「なし」なら、つなぎ先が残っていても「なし」
  const off = patchWith({ 'mod1.src': 'none', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5 });
  assert.ok(plain(askPatchLines(off))[3].endsWith('つなぎ先 なし'));
});

test('サブとノイズは課題の画面に出ているときだけ、自分の値をClaudeに渡す', () => {
  const state = { quest: { kind: 'experiment' }, patch: patchWith({ 'oscA.sub': 0.55, 'oscA.noise': 0.25 }) };
  assert.doesNotMatch(askContextText(state), /サブ|ノイズ/);
  assert.match(askContextText({ ...state, layersVisible: true }), /サブ 55%.*ノイズ 25%/);
});

test('値の欠けた設定があっても止まらない', () => {
  assert.doesNotThrow(() => askPatchLines({}));
  assert.doesNotThrow(() => askPatchLines(null));
  assert.equal(plain(askPatchLines({ 'filter.cutoff': 500 })).filter((line) => line.includes('カットオフ 500Hz')).length, 1);
});

test('ユニゾンの声数とずれは新課題でだけ送り、非表示のサブとノイズは伏せる', () => {
  const state = { quest: { kind: 'learn' }, patch: patchWith({ 'oscA.unison': 3, 'oscA.detune': 10 }) };
  const old = askContextText({ ...state, layersVisible: true });
  assert.doesNotMatch(old, /ユニゾン|デチューン/);
  const current = askContextText({ ...state, unisonVisible: true });
  assert.match(current, /ユニゾン 3声/);
  assert.match(current, /デチューン ±10セント/);
  assert.doesNotMatch(current, /サブ|ノイズ/);
});

test('OSC Bのある課題でだけBの現在値を伝える', () => {
  const state = { quest: { kind: 'learn' }, patch: patchWith({ 'oscB.wave': 'tri', 'oscB.semi': 7, 'oscB.level': 0.6 }) };
  assert.doesNotMatch(askContextText(state), /OSC B:/);
  assert.match(askContextText({ ...state, oscBVisible: true }), /OSC B: 波形 三角.*半音 \+7.*レベル 60%/);
});

// ---------- 画面の状態を文章にする（実験・レシピ） ----------

// 帯に出る「課題の1行」と札。画面（app.js）は、帯に出ている文字を読んで渡す。
// ここでは、今の帯と同じ作り方（課題の1行は questTaskLine、札は questStepChips と「達成／まだ」）で用意する
function barOf(q, session, patch) {
  const step = session && q.steps && q.steps[session.stepIdx];
  return {
    task: session ? questTaskLine(q, RECIPES, session) : '',
    chips: step ? plain(questStepChips(step, patch, session.events || {}))
      .map((chip) => (chip.name ? chip.name + ' ' : '') + chip.text + (chip.met ? '（達成）' : '（まだ）')) : [],
  };
}

function learnState(overrides = {}) {
  const q = quest('filter-cutoff');
  const state = Object.assign({
    label: '2-1', title: 'カットオフで削る', kindLabel: '実験',
    quest: q, recipe: null,
    session: { stepIdx: 1, reached: 1, finished: false, events: {} },
    lastStep: q.steps[0],
    hints: [], mismatch: null, done: false,
    patch: patchWith({ 'filter.cutoff': 1000 }),
  }, overrides);
  // task / chips を指定しなければ、帯と同じ作り方で用意する
  return Object.assign(barOf(state.quest, state.session, state.patch), state);
}

test('実験の途中: クエスト・今の手順・札・直前に分かったこと・ノブの状態を送る', () => {
  const text = askContextText(learnState());
  assert.ok(text.startsWith('クエスト: 2-1 カットオフで削る（実験）'));
  assert.ok(text.includes('今の手順: 「カットオフ」をさらに200Hz以下まで下げて、弾こう'));
  assert.ok(text.includes('カットオフ ↓ 200Hz（まだ）'));
  assert.ok(text.includes('弾く（まだ）'));
  assert.ok(text.includes('FILTER: タイプ ローパス、カットオフ 1kHz、レゾナンス 10%'));
  assert.ok(text.includes('直前に分かったこと: 音がこもりました。'));
});

test('札の達成は、今の自分の音で判定する', () => {
  const met = askContextText(learnState({ patch: patchWith({ 'filter.cutoff': 150 }) }));
  assert.ok(met.includes('カットオフ ↓ 200Hz（達成）'));
  assert.ok(met.includes('弾く（まだ）'));
});

test('実験の途中: まだ出ていないもの（先の手順・今の手順の種明かし・クリア後の一言）は送らない', () => {
  const text = askContextText(learnState());
  assert.ok(!text.includes('最大（18kHz）まで戻して'), '先の手順');
  assert.ok(!text.includes('サインにして'), '先の手順');
  assert.ok(!text.includes('毛布をかぶせた'), '今の手順を終えたあとに出る説明');
  assert.ok(!text.includes('どこから上を削るか'), 'クリア後の一言');
  assert.ok(!text.includes('カットオフ（削り始める高さ）を下げて、音がこもる仕組みを見る'), 'ねらいの文（挑戦中の帯には出ない）');
});

test('最初の手順では、導入の文を送る（「説明」に出ている文）', () => {
  const q = quest('filter-cutoff');
  const text = askContextText(learnState({ session: { stepIdx: 0, reached: 0, finished: false, events: {} }, lastStep: null, patch: patchWith({}) }));
  assert.ok(text.includes('今の手順: FILTERの「カットオフ」を1kHzくらいまで下げて、弾こう'));
  assert.ok(text.includes('導入: ' + q.intro.slice(0, 20)));
  assert.ok(!text.includes('直前に分かったこと'));
});

test('クリアしたあとは、クリアしたことと持ち帰る一言を送る', () => {
  const q = quest('filter-cutoff');
  const text = askContextText(learnState({ done: true, session: { stepIdx: 4, reached: 5, finished: true, events: {} }, lastStep: q.steps[4] }));
  assert.ok(text.includes('状態: クリア'));
  assert.ok(text.includes(q.insight));
  assert.ok(!text.includes('今の手順:'), '終わったクエストに、今の手順は無い');
});

test('手順に無い設定がずれているとき（レシピ）は、帯に出ているとおりに送る', () => {
  // 帯は、課題の1行を「手順に無い設定を元に戻す」に、札をずれている設定の名前に替え、説明の文は出さない
  const text = askContextText(learnState({
    kindLabel: 'レシピ', task: '手順に無い設定を元に戻す', chips: ['FILTERの「タイプ」'], hideNote: true,
  }));
  assert.ok(text.includes('今の手順: 手順に無い設定を元に戻す'), text);
  assert.ok(text.includes('札: FILTERの「タイプ」'), text);
  assert.ok(!text.includes('下げて、弾こう'), '元の手順の指示文（今は帯に出ていない）を送っている');
  assert.ok(!text.includes('直前に分かったこと'), '帯に出ていない説明の文を送っている');
});

test('今の手順の指示文と札は、帯に出ている文字だけを送る（数値を伏せて見せている手順の数値を、データから送らない）', () => {
  const q = quest('filter-cutoff');
  const step = q.steps[1];
  assert.ok(step.say.includes('200Hz'), 'このテストは、指示文に数値が入っている手順を使う');
  // 帯が、数値を伏せた1行と札を出している場合
  const hidden = askContextText(learnState({ task: '耳で合わせよう', chips: ['カットオフ ？', '弾く（まだ）'] }));
  assert.ok(hidden.includes('今の手順: 耳で合わせよう'));
  assert.ok(hidden.includes('札: カットオフ ？／弾く（まだ）'));
  assert.ok(!hidden.includes(step.say), '画面に出ていない指示文を送っている');
  assert.ok(!hidden.includes('200Hz'), '伏せてある数値を送っている: ' + hidden);
  // 帯に何も出ていなければ、その行を書かない（データから作り直さない）
  const none = askContextText(learnState({ task: '', chips: [] }));
  assert.ok(!none.includes('今の手順:') && !none.includes('札:'), none);
  assert.ok(!none.includes('200Hz'));
});

// ---------- 画面の状態を文章にする（再現: 答えを送らない） ----------

const SECRET_RECIPE = {
  id: 'secret', title: '秘密の音', goal: 'GOAL お手本がどんな音かの1行',
  usedIn: 'TAG 実在の音の札', usedFact: 'SENTINEL_FACT 2つの音を0.65秒ずつ',
  difficulty: 2, audition: { notes: [60], dur: 0.4 },
  init: { 'oscA.wave': 'square' },
  target: { 'filter.cutoff': 777, 'filter.reso': 0.63, 'ampEnv.release': 1.23, 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.41 },
  approach: 'SENTINEL_APPROACH まだ開いていない聴きどころ',
  blockHints: { filter: 'SENTINEL_BLOCK カットオフを777Hzへ', mod: 'SENTINEL_MOD WT位置へつなぐ' },
  insight: 'SENTINEL_INSIGHT クリア後の一言',
};

function challengeState(overrides = {}) {
  return Object.assign({
    label: '2-5', title: '秘密の音', kindLabel: '再現',
    quest: { id: 'secret', chapter: 'filter', kind: 'challenge', recipe: 'secret' },
    recipe: SECRET_RECIPE,
    session: null, lastStep: null,
    hints: [], mismatch: null, stray: [], done: false,
    patch: patchWith({ 'oscA.wave': 'square' }),
  }, overrides);
}

test('再現の途中: お手本の値・まだ開いていないヒント・その音の事実・クリア後の一言は送らない', () => {
  const text = askContextText(challengeState());
  assert.ok(text.startsWith('クエスト: 2-5 秘密の音（再現）'));
  assert.ok(text.includes('やること: お手本を耳で聴いて、同じ音を作る'));
  // 帯に出ている「お手本」の1行と、題名の横の札は、画面に出ているので送る
  assert.ok(text.includes('お手本: GOAL お手本がどんな音かの1行'), text);
  assert.ok(text.includes('実在の音: TAG 実在の音の札'), text);
  // 事実の1文は、答えの手がかりになるので、クリアするまで画面に出ない。送らない
  assert.ok(!text.includes('SENTINEL'), 'まだ画面に出ていない文が入っている: ' + text);
  for (const leaked of ['777', '63%', '1.23', '41%']) {
    assert.ok(!text.includes(leaked), `お手本の値（${leaked}）が入っている`);
  }
  assert.ok(!text.includes('つなぎ先 WT位置'), 'お手本のつなぎ先が入っている');
  assert.ok(text.includes('OSC A: 波形 矩形'), '自分の音は送る');
  assert.ok(text.includes('つなぎ先 なし'));
});

test('再現の途中: 画面に出ているもの（答え合わせの結果・開いたヒント）は送る', () => {
  const text = askContextText(challengeState({
    mismatch: ['FILTER', 'LFO1のつなぎ先と深さ'],
    hints: [{ label: '聴きどころ', text: SECRET_RECIPE.approach }],
  }));
  assert.ok(text.includes('答え合わせ: ズレ 2（FILTER・LFO1のつなぎ先と深さ）'));
  assert.ok(text.includes('開いたヒント: 聴きどころ SENTINEL_APPROACH'), '開いたヒントは画面に出ているので送る');
  assert.ok(!text.includes('SENTINEL_BLOCK') && !text.includes('SENTINEL_MOD'), 'まだ開いていないヒントは送らない');
  assert.ok(!text.includes('SENTINEL_INSIGHT') && !text.includes('SENTINEL_FACT'));
  const matched = askContextText(challengeState({ mismatch: [] }));
  assert.ok(!matched.includes('答え合わせ: ズレ'), 'ズレが無いときは書かない');
});

test('再現をクリアしたあとは、クリア後の一言と、その音の事実を送ってよい', () => {
  const text = askContextText(challengeState({ done: true }));
  assert.ok(text.includes('状態: クリア'));
  assert.ok(text.includes('SENTINEL_INSIGHT'));
  assert.ok(text.includes('その音が使われている所: SENTINEL_FACT'), 'クリアしたあとは、事実が画面に出ている');
  assert.ok(text.includes('実在の音: TAG'));
  assert.ok(!text.includes('SENTINEL_BLOCK') && !text.includes('SENTINEL_APPROACH'));
  assert.ok(!text.includes('お手本: GOAL'), 'クリアしたあとの帯には、課題の1行は出ていない');
});

test('実験・レシピでは、実在の音の札と事実を、クリアする前から送る（「説明」を開けば出ている）', () => {
  const q = quest('osc-chiptune');
  assert.ok(q && q.usedIn && q.usedFact, 'このテストは、実在の音の札が付いたレシピを使う');
  const session = { stepIdx: 0, reached: 0, finished: false, events: {} };
  const state = {
    label: '1-9', title: q.title, kindLabel: 'レシピ', quest: q, recipe: null,
    session, ...barOf(q, session, patchWith({})),
    lastStep: null, hints: [], mismatch: null, done: false, patch: patchWith({}),
  };
  const text = askContextText(state);
  assert.ok(text.includes('実在の音: ' + q.usedIn), text);
  assert.ok(text.includes('その音が使われている所: ' + q.usedFact), text);
  // 札の無いクエストでは、その行を書かない
  assert.ok(!askContextText(learnState()).includes('実在の音'));
});

test('本物の再現クエストでも、お手本だけが持つ文は入らない', () => {
  for (const q of QUESTS.filter((x) => x.kind === 'challenge')) {
    const recipe = RECIPES.find((r) => r.id === q.recipe);
    const text = askContextText({
      label: '0-0', title: recipe.title, kindLabel: '再現', quest: q, recipe,
      session: null, lastStep: null, hints: [], mismatch: null, stray: [], done: false,
      patch: Object.assign(plain(defaultPatch()), recipe.init),
    });
    assert.ok(!text.includes(recipe.approach), `${q.id}: 聴きどころ`);
    assert.ok(!text.includes(recipe.insight), `${q.id}: クリア後の一言`);
    if (recipe.usedFact) assert.ok(!text.includes(recipe.usedFact), `${q.id}: その音の事実（クリアするまで出ない）`);
    for (const hint of Object.values(recipe.blockHints)) assert.ok(!text.includes(hint), `${q.id}: ブロックのヒント`);
    // 画面に出ているもの（帯の「お手本」の1行・題名の横の札）は入る
    assert.ok(text.includes('お手本: ' + recipe.goal), `${q.id}: お手本の1行`);
    if (recipe.usedIn) assert.ok(text.includes('実在の音: ' + recipe.usedIn), `${q.id}: 札`);
  }
});

// ---------- 画面の状態の大きさ ----------

test('どのクエストのどの手順でも、画面の状態は上限の大きさに収まる', () => {
  for (const q of QUESTS) {
    const recipe = q.kind === 'challenge' ? RECIPES.find((r) => r.id === q.recipe) : null;
    const steps = q.steps || [null];
    steps.forEach((_, i) => {
      const session = recipe ? null : { stepIdx: i, reached: i, finished: false, events: {} };
      const patch = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': -1 });
      const text = askContextText({
        label: '5-10', title: (recipe || q).title, kindLabel: 'レシピ', quest: q, recipe,
        session, ...barOf(q, session, patch),
        lastStep: recipe || i === 0 ? null : q.steps[i - 1],
        hints: recipe ? [{ label: '聴きどころ', text: recipe.approach }, { label: '注目ブロック', text: 'FILTER・ENV1' }] : [],
        mismatch: recipe ? ['OSC A', 'FILTER', 'ENV1', 'LFO1', 'LFO1のつなぎ先と深さ'] : null,
        done: false,
        patch,
      });
      if (!recipe) assert.ok(text.includes('今の手順: ' + q.steps[i].say), `${q.id} 手順${i + 1}: 課題の1行が入っていない`);
      assert.ok(askByteLen(text) <= ASK_CTX_BYTES, `${q.id} 手順${i + 1}: ${askByteLen(text)} バイト`);
      assert.ok(text.includes('OUT: 音量'), `${q.id} 手順${i + 1}: ノブの状態が切れている`);
      assert.ok(!text.endsWith('…'), `${q.id} 手順${i + 1}: 上限を超えて、後ろが切れている`);
    });
    // クリアしたあと（クリア後の一言と、その音の事実が入る）
    const cleared = askContextText({
      label: '5-10', title: (recipe || q).title, kindLabel: 'レシピ', quest: q, recipe,
      session: recipe ? null : { stepIdx: steps.length, reached: steps.length, finished: true, events: {} },
      task: '', chips: [],
      lastStep: null, hints: [], mismatch: null, done: true, patch: patchWith({}),
    });
    assert.ok(askByteLen(cleared) <= ASK_CTX_BYTES && !cleared.endsWith('…'), `${q.id} クリア後: ${askByteLen(cleared)} バイト`);
  }
});

test('文が長すぎるときは、ノブの状態を残して、長い説明のほうを切る', () => {
  const q = plain(quest('filter-cutoff'));
  q.steps[0].learned = 'とても長い説明。'.repeat(400);
  const text = askContextText(learnState({ quest: q, lastStep: q.steps[0] }));
  assert.ok(askByteLen(text) <= ASK_CTX_BYTES);
  assert.ok(text.includes('OUT: 音量 35%'));
  assert.ok(text.includes('今の手順:'));
  assert.ok(text.endsWith('…'));
});

test('状態が欠けていても止まらない（クエストに挑戦していないとき）', () => {
  assert.equal(askContextText(null), '');
  assert.equal(askContextText({}), '');
  assert.doesNotThrow(() => askContextText({ label: '1-1', title: 'x', kindLabel: '実験', quest: { kind: 'learn', steps: [] }, session: { stepIdx: 0, events: {} }, patch: null }));
});

// ---------- 入力欄の例 ----------

test('入力欄の例は、Claude に送ることが分かり、今の手順のノブの名前を使う', () => {
  assert.equal(askPlaceholder(learnState()), 'Claude に質問（例: カットオフとは？）');
  assert.equal(askPlaceholder(challengeState()), 'Claude に質問（例: LFOとは？）');
  assert.equal(askPlaceholder(null), 'Claude に質問（例: LFOとは？）');
});

// ---------- 使えるかどうかの確認（GET の応答） ----------

test('「使える」と判断するのは、中継の目印が付いた JSON が「使える」と言ったときだけ', () => {
  assert.equal(askStatusOf(200, 'application/json; charset=utf-8', '{"ask":1,"ok":true}'), 'ready');
});

test('中継が無い・未設定・別物が返ってきたときは、すべて「使えない」', () => {
  const html = '<!DOCTYPE html><html lang="ja">';
  const cases = [
    [200, 'text/html; charset=utf-8', html],                         // 公開版（関数なし）は、どの住所でもトップページを返す
    [404, 'text/html', '<h1>404</h1>'],                              // 手元の確認用サーバー
    [405, '', ''],
    [501, 'text/html', 'Unsupported method'],
    [200, 'application/json', '{"ok":true}'],                        // 目印が無い
    [200, 'application/json', '{"ask":2,"ok":true}'],
    [200, 'application/json', '{"ask":1,"ok":"yes"}'],
    [200, 'application/json', '{"ask":1}'],
    [200, 'application/json', 'not json'],
    [200, 'application/json', '[]'],
    [200, 'application/json', 'null'],
    [200, 'text/plain', '{"ask":1,"ok":true}'],                      // JSON として返っていない
    [500, 'application/json', '{"ask":1,"ok":true}'],                // 失敗の状態コードなのに ok
    [503, 'application/json', '{"ask":1,"ok":false,"error":"unconfigured"}'],
    [503, 'application/json', '{"ask":1,"ok":false,"error":"unavailable"}'],
    [200, null, null],
  ];
  for (const [status, type, body] of cases) {
    assert.equal(askStatusOf(status, type, body), 'unavailable', `${status} ${type} ${String(body).slice(0, 30)}`);
  }
});

test('今日の分を使い切っているときは、質問する前に分かる', () => {
  assert.equal(askStatusOf(429, 'application/json', '{"ask":1,"ok":false,"error":"limit_day"}'), 'limit');
  assert.equal(askStatusOf(429, 'application/json', '{"ask":1,"ok":false,"error":"limit_person"}'), 'limit');
});

// ---------- 質問の応答（POST） ----------

test('答えの流れとして読むのは、200 で、1行ずつの JSON の種類のときだけ', () => {
  assert.equal(askIsStream(200, 'application/x-ndjson; charset=utf-8'), true);
  assert.equal(askIsStream(200, 'text/html; charset=utf-8'), false);
  assert.equal(askIsStream(200, 'application/json'), false);
  assert.equal(askIsStream(503, 'application/x-ndjson'), false);
  assert.equal(askIsStream(200, null), false);
});

test('流れにならなかった応答は、種類ごとに短い理由へ直す', () => {
  const json = (error) => JSON.stringify({ ask: 1, ok: false, error });
  assert.equal(askPostFailure(429, 'application/json', json('limit_person')), 'limit');
  assert.equal(askPostFailure(429, 'application/json', json('limit_day')), 'limit');
  assert.equal(askPostFailure(503, 'application/json', json('busy')), 'busy');
  assert.equal(askPostFailure(504, 'application/json', json('busy')), 'busy');
  assert.equal(askPostFailure(400, 'application/json', json('too_long')), 'too_long');
  assert.equal(askPostFailure(413, 'application/json', json('too_long')), 'too_long');
  for (const error of ['unconfigured', 'unavailable', 'upstream', 'origin', 'bad_request', 'method', 'something_new']) {
    assert.equal(askPostFailure(500, 'application/json', json(error)), 'unavailable', error);
  }
  // 中継ではないもの（関数なしの公開版は 405、確認用サーバーは 501）
  assert.equal(askPostFailure(405, '', ''), 'unavailable');
  assert.equal(askPostFailure(501, 'text/html', '<html>'), 'unavailable');
  assert.equal(askPostFailure(200, 'text/html', '<html>'), 'unavailable');
  assert.equal(askPostFailure(429, 'application/json', '{"error":"limit_day"}'), 'unavailable', '目印の無い JSON は信用しない');
});

// ---------- 流れてくる答えを読む ----------

function runStream(chunks) {
  let carry = '';
  let state = askApply(null, null);
  for (const chunk of chunks) {
    const fed = askFeed(carry, chunk);
    carry = fed.carry;
    for (const event of plain(fed.events)) state = askApply(state, event);
  }
  return plain(askFinish(state));
}

test('1行ずつの JSON を読んで、答えをつなげる', () => {
  const state = runStream(['{"t":"カットオフは、"}\n', '{"t":"削り始める高さです。"}\n{"done":true}\n']);
  assert.deepEqual(state, { text: 'カットオフは、削り始める高さです。', done: true, cut: false, error: null });
});

test('行の途中で切れて届いても読める', () => {
  const all = '{"t":"カットオフは、"}\n{"t":"削り始める高さです。"}\n{"done":true}\n';
  for (const size of [1, 2, 3, 5, 8, 13]) {
    const chunks = [];
    for (let i = 0; i < all.length; i += size) chunks.push(all.slice(i, i + size));
    assert.equal(runStream(chunks).text, 'カットオフは、削り始める高さです。', `${size} 文字ずつ`);
  }
});

test('途中で切れた答え・断られた答え・エラーを見分ける', () => {
  assert.deepEqual(runStream(['{"t":"長い答えの途中"}\n{"done":true,"cut":true}\n']),
    { text: '長い答えの途中', done: true, cut: true, error: null });
  assert.equal(runStream(['{"t":"それは"}\n{"error":"refusal"}\n']).error, 'refusal');
  assert.equal(runStream(['{"error":"busy"}\n']).error, 'busy');
  assert.equal(runStream(['{"error":"empty"}\n']).error, 'empty');
  // 流れが始まったあとの失敗（時間切れ・接続が切れた）は、文字が届く前でも「途中で切れた」。
  // 「今は使えません」（入力欄を止める種類）にはしない。送り直せば直ることが多い
  assert.equal(runStream(['{"error":"upstream"}\n']).error, 'broken');
  assert.equal(runStream(['{"error":"what"}\n']).error, 'broken');
  assert.deepEqual(runStream(['{"t":"途中まで"}\n{"error":"upstream"}\n']), { text: '途中まで', done: false, cut: false, error: 'broken' });
  assert.equal(runStream(['{"t":"途中まで"}\n{"error":"busy"}\n']).error, 'busy', '混雑は、途中でも混雑と伝える');
  // 流れの中からは、入力欄を止める種類（今日の分は終わり・オフライン・今は使えない）を作れない
  for (const kind of ['limit', 'limit_day', 'offline', 'unavailable', 'unconfigured', 'too_long']) {
    const error = runStream([`{"error":"${kind}"}\n`]).error;
    assert.equal(error, 'broken', kind);
    assert.equal(askIsLasting(error), false, kind);
  }
});

test('入力欄を止めるのは、続けて送っても直らない理由のときだけ', () => {
  for (const kind of ['limit', 'offline', 'unavailable']) assert.equal(askIsLasting(kind), true, kind);
  for (const kind of ['busy', 'broken', 'empty', 'refusal', 'too_long', null, undefined]) assert.equal(askIsLasting(kind), false, String(kind));
});

test('流れにならなかった応答の理由は、そのまま答えの状態に入る（鍵の誤りなどは「今は使えません」のまま）', () => {
  const json = (error) => JSON.stringify({ ask: 1, ok: false, error });
  const failed = (status, error) => plain(askFailed(null, askPostFailure(status, 'application/json', json(error))));
  // 本人が直すまで続く失敗: 入力欄を止める
  for (const [status, error] of [[502, 'upstream'], [503, 'unconfigured'], [503, 'unavailable']]) {
    assert.deepEqual(failed(status, error), { text: '', done: false, cut: false, error: 'unavailable' }, error);
    assert.equal(askIsLasting(failed(status, error).error), true, error);
  }
  assert.equal(askIsLasting(failed(429, 'limit_person').error), true);
  // 少し待てば直る失敗: 止めない（本文の受け取りが遅かった 408 も、混雑として届く）
  for (const status of [408, 503, 504]) {
    assert.equal(failed(status, 'busy').error, 'busy');
    assert.equal(askIsLasting(failed(status, 'busy').error), false);
  }
  // 届いていた文字は残す
  assert.deepEqual(plain(askFailed({ text: '途中', done: false, cut: false, error: null }, 'offline')),
    { text: '途中', done: false, cut: false, error: 'offline' });
  assert.equal(plain(askFailed(null, '知らない種類')).error, 'unavailable');
});

test('終わりの合図が無いまま流れが終わったら、「途中で切れた」とする', () => {
  assert.deepEqual(runStream(['{"t":"途中"}\n']), { text: '途中', done: false, cut: false, error: 'broken' });
  assert.equal(runStream([]).error, 'broken');
  assert.equal(runStream(['{"t":"途中"}\n{"t":"改行の無い最後の行"}']).error, 'broken');
});

test('終わったあと・エラーのあとに届いた行は無視する。壊れた行や関係ない行でも止まらない', () => {
  assert.equal(runStream(['{"t":"答え"}\n{"done":true}\n{"t":"余分"}\n']).text, '答え');
  assert.equal(runStream(['{"error":"busy"}\n{"t":"余分"}\n{"done":true}\n']).text, '');
  const state = runStream(['壊れた行\n', '\n', '[1,2]\n', 'null\n', '{"t":123}\n', '{"x":1}\n', '{"t":"答え"}\n', '{"done":true}\n']);
  assert.deepEqual(state, { text: '答え', done: true, cut: false, error: null });
});

test('答えが異常に長いときは、画面に出す分を打ち切る', () => {
  const chunk = JSON.stringify({ t: 'あ'.repeat(1000) }) + '\n';
  const state = runStream([chunk, chunk, chunk, chunk, chunk, chunk, '{"done":true}\n']);
  assert.ok([...state.text].length <= 4000);
});

// ---------- 利用者に見せる短い文 ----------

test('使えない理由は、短い文で知らせる（黙って失敗しない）', () => {
  for (const code of ['offline', 'unavailable', 'busy', 'limit', 'refusal', 'too_long', 'empty', 'broken']) {
    const text = askMessage(code);
    assert.ok(typeof text === 'string' && text.length > 0, code);
    assert.ok([...text].length <= 24, `${code}: 「${text}」が長い`);
  }
  assert.equal(askMessage('offline'), 'オフラインです');
  assert.equal(askMessage('unavailable'), '今は使えません');
  assert.equal(askMessage('limit'), '今日の分は終わりました');
  assert.equal(askMessage('知らない種類'), '今は使えません');
  assert.equal(askMessage(null), '今は使えません');
});

test('知らせる文は、画面の言葉の決まりに合っている', () => {
  for (const text of Object.values(plain(ASK_MESSAGES))) {
    assert.ok(!/割当|割り当て|配線|変調|つまみ|エラー|失敗/.test(text), text);
    assert.ok(!/[!！]/.test(text), text);
  }
});

import { createHash } from 'node:crypto';

const legacyQuests = QUESTS.filter((q) => !['motion', 'layers'].includes(q.chapter));

// 段階1で採った結果。手順を動かす前後、再現の開始音と完成音を全件比較する。
test('既存47本の判定・レシピの比較・Claudeに渡す文を保つ', () => {
  assert.equal(legacyQuests.length, 47);
  const results = { quest: [], recipe: [], context: [] };
  for (const q of legacyQuests) {
    const r = RECIPES.find((item) => item.id === q.recipe);
    const state = { quest: q, recipe: r, title: (r || q).title };
    if (r) {
      const target = ctx.recipeFullTarget(r);
      for (const patch of [patchWith(r.init), patchWith(target)]) {
        results.recipe.push([q.id, ctx.recipeJudgeAll(patch, target, r.tol),
          ctx.recipeTotalDistance(patch, r.target, r.tol, target)]);
        results.context.push(askContextText({ ...state, patch }));
      }
    } else {
      ctx.questWalk(q).forEach(({ before, after }, i) => {
        const step = q.steps[i];
        for (const patch of [before, after]) {
          results.quest.push([q.id, i, ctx.questStepMet(step, patch, { play: true }),
            ctx.questFirstUnmetStep(q, patch), ctx.questStrayParams(q, patch)]);
          const chips = questStepChips(step, patch, {}).map((c) => [c.name, c.text].filter(Boolean).join(' '));
          results.context.push(askContextText({ ...state, patch, chips, task: step.say }));
        }
      });
    }
  }
  const digest = Object.fromEntries(Object.entries(results).map(([name, data]) =>
    [name, createHash('sha256').update(JSON.stringify(data)).digest('hex')]));
  assert.deepEqual(digest, {
    quest: 'bb0f3436de0526ab489bb4dba73668bc9941683be4cb57d4143f30ce64e9357c',
    recipe: '85a36a583aabf11c77a4fb1f445a3ae1f411c59cdb1bfb12057ffe2c20ed1db1',
    context: '8960209a8c2eed639a52eeac76da50e21af14162a95e8f69406d930cc3369c92',
  });
});

test('ENV2と2本目のつなぎ先・深さを、使った枠だけClaudeに渡す', () => {
  const p = patchWith({ 'mod2.src': 'lfo1', 'mod2.dst': 'oscA.pitch', 'mod2.amt': -0.4,
    'mod4.src': 'env2', 'mod4.dst': 'filter.cutoff', 'mod4.amt': 0 });
  const lines = askPatchLines(p);
  assert.match(lines.find((s) => s.startsWith('ENV2:')), /アタック.*カットオフ.*0%/);
  assert.match(lines.find((s) => s.startsWith('LFO1:')), /ファイン.*-40%/);
  assert.ok(askByteLen(lines.join('\n')) < 2400);
});

test('従来の47本はすべて、ENV2を隠してLFO1の1本目を使う', () => {
  for (const q of legacyQuests) {
    const recipe = RECIPES.find((r) => r.id === q.recipe);
    assert.deepEqual(plain(ctx.modPanelLayout(ctx.questUsedParamIds(q, recipe))),
      { slots: ['mod1'], env2: false, layers: false, unison: false, oscB: false }, q.id);
  }
});

test('ENV2だけをつないだときはLFO1の空き枠をClaudeに渡さない', () => {
  const p = patchWith({ 'mod4.src': 'env2', 'mod4.dst': 'oscA.level', 'mod4.amt': 0.2 });
  const line = askPatchLines(p).find((s) => s.startsWith('LFO1:'));
  assert.doesNotMatch(line, /深さ|つなぎ先/);
});

test('画面にENV2があれば、未接続の状態も伝え、つなぐ手順の質問例はENV2になる', () => {
  const q = quest('env2-connect');
  const state = { quest: q, session: { stepIdx: 0 }, env2Visible: true, patch: defaultPatch() };
  assert.match(askContextText(state), /ENV2: [^\n]*つなぎ先 なし/);
  assert.match(askPlaceholder(state), /ENV2とは/);
});
