import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// 「Claude に聞く」の欄の動きを、実物のコード（app.js の「Claude に聞く」の節）を動かして確かめる。
//
// 節のコードを切り出し、最小限の偽の画面部品（DOM）と偽の通信の上で実行する。
// ここで確かめるのは、状態の移り変わり（送る・止める・使えるかの確認・失敗の出し方・フォーカスの行き先）。
// 見た目・本物のブラウザのフォーカス・日本語入力そのものは確かめられないので、内蔵ブラウザで確かめる。
//
// 文字列の一致（正規表現）で「その行があること」を見るテストは、処理をコメントにしても、あとで打ち消しても通ってしまう。
// ここは必ず、操作した結果（送信の件数・入力欄の中身・表示）で確かめる。

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const ENGINE_SOURCES = [
  'content-params.js', 'wavetables.js', 'mod-engine.js', 'describe-engine.js',
  'recipe-engine.js', 'content-recipes.js', 'quest-engine.js', 'content-quests.js', 'ask-engine.js',
].map(read);
const APP = read('app.js');
const encoder = new TextEncoder();

// 「Claude に聞く」の節（見出しのコメントから、次の節の見出しまで）
function askSection() {
  const start = APP.indexOf('// ---------- Claude に聞く');
  assert.ok(start !== -1, 'app.js に「Claude に聞く」の節が無い');
  const next = APP.indexOf('\n// ---------- ', start + 10);
  return APP.slice(start, next === -1 ? undefined : next);
}

// 節が使う、app.js のほかの部分の代わり（クエストの状態・要素を作る補助・名前の一覧）
const PRELUDE = `
  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  const KIND_LABELS = { learn: '実験', guide: 'レシピ', challenge: '再現' };
  const BLOCK_LABELS = {};
  const lesson = {
    view: 'make', quest: QUESTS[0], recipe: null, session: { stepIdx: 0, events: {} },
    lastStep: null, regressedTo: null, hints: [], mismatch: null, stray: [], done: false,
  };
  const demo = { restore: null };
  // getPatch は「音源の今の値」（お手本の試聴中はお手本の値）。節がこれを読んでいたら、送る内容に出てくる
  const SynthEngine = { ownPatch: defaultPatch(), getPatch: () => Object.assign(defaultPatch(), { 'filter.cutoff': 9000 }) };
  const questCell = () => ({ label: '1-1' });
  const strayNames = () => [];
`;
const EXPORT = '\n;globalThis.__ask = { ask, toggleAsk, askSync, lesson, demo, SynthEngine };';

// 最小限の偽の画面部品。innerHTML は、読んでも書いても失敗させる（答えは文字として描く決まり）
function makeDom() {
  const doc = { listeners: {} };
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.listeners = {};
      this.attributes = {};
      this.id = '';
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.type = '';
      this.value = '';
      this.placeholder = '';
      this.scrollTop = 0;
      this.scrollHeight = 300;
      this.text = '';
    }
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.text; }
    set textContent(value) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      this.text = String(value);
    }
    get innerHTML() { throw new Error('innerHTML を読んでいる'); }
    set innerHTML(value) { throw new Error('innerHTML で書いている（答えは文字として描く決まり）'); }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type) {
      const event = { type, target: this, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; } };
      for (const fn of [...(this.listeners[type] || [])]) fn(event);
      return event;
    }
    isHidden() {
      for (let node = this; node; node = node.parentNode) if (node.hidden) return true;
      return false;
    }
    focus() {
      if (this.disabled || this.isHidden()) return; // 止まっている部品・隠れている部品は、フォーカスを受け取らない
      doc.activeElement = this;
      for (const fn of [...(doc.listeners.focusin || [])]) fn({ type: 'focusin', target: this });
    }
    find(id) {
      if (this.id === id) return this;
      for (const child of this.children) {
        const hit = child.find(id);
        if (hit) return hit;
      }
      return null;
    }
    get classList() {
      const names = () => this.className.split(/\s+/).filter(Boolean);
      return { contains: (name) => names().includes(name) };
    }
    // クラスでの検索だけ（'.a' と、子孫をたどる '.a .b'）
    querySelectorAll(selector) {
      const parts = selector.trim().split(/\s+/);
      for (const part of parts) if (!/^\.[\w-]+$/.test(part)) throw new Error('偽の画面部品が知らない選び方: ' + selector);
      const is = (node, part) => node.classList.contains(part.slice(1));
      const under = (node, rest) => {
        if (rest.length === 0) return true;
        for (let up = node.parentNode; up && up !== this.parentNode; up = up.parentNode) {
          if (is(up, rest[rest.length - 1]) && under(up, rest.slice(0, -1))) return true;
        }
        return false;
      };
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (is(child, parts[parts.length - 1]) && under(child, parts.slice(0, -1))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }
  const body = new Node('body');
  doc.body = body;
  doc.activeElement = body;
  doc.createElement = (tag) => new Node(tag);
  doc.getElementById = (id) => body.find(id);
  doc.addEventListener = (type, fn) => { (doc.listeners[type] ||= []).push(fn); };
  return doc;
}

// 偽の通信。呼び出しを記録し、テストが好きな順番・好きなときに応答を返せる
function makeNet() {
  const calls = [];
  const fetch = (url, init = {}) => {
    const call = { url, init, method: init.method || 'GET', stream: null };
    const promise = new Promise((resolve, reject) => {
      call.respond = resolve;
      call.fail = () => reject(new TypeError('Failed to fetch'));
      if (init.signal) {
        const onAbort = () => {
          call.aborted = true;
          reject(new DOMException('The user aborted a request.', 'AbortError'));
          if (call.stream) { try { call.stream.error(new DOMException('aborted', 'AbortError')); } catch { /* もう閉じている */ } }
        };
        if (init.signal.aborted) onAbort();
        else init.signal.addEventListener('abort', onAbort);
      }
    });
    // 中継の短い応答（JSON）
    call.json = (status, body) => call.respond(new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }));
    call.ok = () => call.json(200, { ask: 1, ok: true });
    call.error = (status, error) => call.json(status, { ask: 1, ok: false, error });
    // 答えの流れ。start のあと、line で1行ずつ送り、end で閉じる・cut で接続を切る
    call.start = () => {
      const body = new ReadableStream({ start(controller) { call.stream = controller; } });
      call.respond(new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } }));
    };
    call.line = (obj) => call.stream.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
    call.end = () => call.stream.close();
    call.cut = () => call.stream.error(new TypeError('network error'));
    calls.push(call);
    return promise;
  };
  return { fetch, calls };
}

// 待っている処理（Promise の続き・0秒のタイマー）を全部進める
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function mount() {
  const doc = makeDom();
  const coach = doc.createElement('div');
  coach.id = 'questCoach';
  doc.body.appendChild(coach);
  // 帯の中身（実物では renderCoach が描く）: 課題の1行・札・「聞く」のボタン
  const make = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const main = coach.appendChild(make('div', 'coach-main'));
  const task = main.appendChild(make('div', 'coach-task', 'FILTERの「カットオフ」を1kHzくらいまで下げて、弾こう'));
  const chipList = main.appendChild(make('div', 'coach-chips'));
  // 札: 名前・中身・読み上げ用の「達成／まだ」（実物と同じ並び）
  const addChip = (name, text, status, cls) => {
    const chip = chipList.appendChild(make('span', cls || 'step-chip'));
    if (name) chip.appendChild(make('span', 'chip-name', name));
    chip.appendChild(make('b', null, text));
    chip.appendChild(make('span', 'sr-only', status));
    return chip;
  };
  addChip('カットオフ', '1kHz', '（まだ）');
  addChip(null, '弾く', '（まだ）');
  const askBtn = doc.createElement('button'); // 帯の「聞く」（実物では renderCoach が作る）
  askBtn.id = 'coachAskBtn';
  coach.appendChild(askBtn);
  const other = doc.createElement('button');  // ほかの部品（利用者がフォーカスを動かす先）
  other.id = 'somethingElse';
  doc.body.appendChild(other);

  const win = {
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    dispatch(type) { for (const fn of [...(this.listeners[type] || [])]) fn({ type }); },
  };
  const nav = { onLine: true };
  const net = makeNet();
  const announced = [];
  const ctx = createContext({
    document: doc, window: win, navigator: nav, fetch: net.fetch,
    AbortController, TextDecoder, TextEncoder, DOMException, setTimeout, clearTimeout, console,
    announceStatus: (text) => announced.push(text),
    Viz: { updateGeometry() {} },
  });
  for (const source of ENGINE_SOURCES) runInContext(source, ctx);
  runInContext(PRELUDE, ctx);
  runInContext(askSection() + EXPORT, ctx);
  const api = ctx.__ask;
  const ask = api.ask;
  askBtn.addEventListener('click', () => api.toggleAsk());
  api.askSync(); // クエストを始めたとき（実物では syncTrainLayout が呼ぶ）。このクエストの欄として覚える

  const ui = {
    ctx, api, ask, doc, win, nav, net, announced, askBtn, other, task, chipList, addChip, make,
    gets: () => net.calls.filter((c) => c.method === 'GET'),
    posts: () => net.calls.filter((c) => c.method === 'POST'),
    lastPost: () => net.calls.filter((c) => c.method === 'POST').at(-1),
    // 「聞く」を押す（押したボタンにフォーカスが移る）
    clickAsk() { askBtn.focus(); askBtn.dispatch('click'); },
    // 「聞く」を開いて、使えるかの確認に「使える」と答える
    async openReady() {
      ui.clickAsk();
      ui.gets().at(-1).ok();
      await settle();
      assert.equal(ask.status, 'ready');
    },
    type(text) {
      assert.equal(ask.input.disabled, false, '入力欄が止まっている');
      ask.input.value = text;
    },
    // 入力欄で Enter を押す。送信ボタンが止まっているフォームは、Enter でも送信されない（ブラウザの決まり）
    pressEnter() {
      if (ask.input.disabled) return false;
      if (ask.send.type === 'submit' && ask.send.disabled) return false;
      return !ask.form.dispatch('submit').defaultPrevented || true;
    },
    // 「送る」「止める」のボタンを押す。押した時点で送信ボタン（type=submit）なら、フォームの送信が起きる
    pressSend() {
      if (ask.send.disabled) return false;
      const type = ask.send.type;
      ask.send.dispatch('click');
      if (type === 'submit') ask.form.dispatch('submit');
      return true;
    },
    // 質問を打って送る（答えは、まだ返さない）
    async send(text = 'カットオフとは？') {
      ui.type(text);
      ui.pressEnter();
      await settle();
      return ui.lastPost();
    },
    // 別のクエストへ替える（実物では syncTrainLayout が askSync を呼ぶ）
    switchQuest() {
      api.lesson.quest = ctx.QUESTS[1];
      api.askSync();
    },
    shown: () => ({ text: ask.text.textContent, note: ask.note.textContent }),
    blocked: () => ask.input.disabled && ask.send.disabled,
  };
  return ui;
}

const MSG = {
  offline: 'オフラインです',
  unavailable: '今は使えません',
  busy: '混み合っています。少し待ってください',
  limit: '今日の分は終わりました',
  refusal: 'その質問には答えられません',
  too_long: '質問が長すぎます',
  empty: '答えを作れませんでした。もう一度送ってください',
  broken: '途中で切れました。もう一度送ってください',
};

// ---------- 開く・確かめる ----------

test('「聞く」を押すと欄が開き、使えるかを1回だけ確かめる。使えると分かったら、開き直しても確かめない', async () => {
  const ui = mount();
  assert.equal(ui.ask.panel.hidden, true, '最初は閉じている');
  ui.clickAsk();
  assert.equal(ui.ask.panel.hidden, false);
  assert.equal(ui.askBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(ui.doc.activeElement, ui.ask.input, '開いたら、入力欄にフォーカスが入る');
  assert.equal(ui.gets().length, 1);
  assert.equal(ui.gets()[0].url, 'api/ask', '同じ場所の中継だけを呼ぶ');
  assert.equal(ui.posts().length, 0, '開いただけでは質問を送らない（費用がかからない）');
  ui.gets()[0].ok();
  await settle();
  assert.equal(ui.ask.status, 'ready');
  assert.deepEqual(ui.shown(), { text: '', note: '' });

  ui.clickAsk();
  assert.equal(ui.ask.panel.hidden, true);
  assert.equal(ui.askBtn.getAttribute('aria-expanded'), 'false');
  ui.clickAsk();
  await settle();
  assert.equal(ui.gets().length, 1, '使えると分かったあとは、開くたびには確かめない');
});

test('中継が無い・未設定のときは、「今は使えません」と出して入力を止める。開き直すと、もう一度確かめる', async () => {
  for (const reply of [
    (call) => call.error(503, 'unconfigured'),
    (call) => call.respond(new Response('<!doctype html><title>Synth Anatomy</title>', { status: 200, headers: { 'Content-Type': 'text/html' } })),
    (call) => call.respond(new Response('', { status: 404 })),
    (call) => call.fail(),
  ]) {
    const ui = mount();
    ui.clickAsk();
    reply(ui.gets()[0]);
    await settle();
    assert.deepEqual(ui.shown(), { text: '', note: MSG.unavailable });
    assert.equal(ui.blocked(), true);
    assert.deepEqual(ui.announced, [MSG.unavailable], '読み上げでも知らせる（黙って失敗しない）');
    assert.equal(ui.pressEnter(), false);
    assert.equal(ui.posts().length, 0);

    ui.clickAsk();
    ui.clickAsk();
    assert.equal(ui.gets().length, 2, '開き直しても確かめ直していない');
    ui.gets()[1].ok();
    await settle();
    assert.deepEqual(ui.shown(), { text: '', note: '' }, '使えるようになったら、知らせを消す');
    assert.equal(ui.blocked(), false);
  }
});

test('今日の分を使い切っているときは、送る前に分かる', async () => {
  const ui = mount();
  ui.clickAsk();
  ui.gets()[0].error(429, 'limit_person');
  await settle();
  assert.deepEqual(ui.shown(), { text: '', note: MSG.limit });
  assert.equal(ui.blocked(), true);
});

test('オフラインのときは、中継を呼ばずに「オフラインです」と出す。つながり直したら確かめ直す', async () => {
  const ui = mount();
  ui.nav.onLine = false;
  ui.clickAsk();
  assert.equal(ui.net.calls.length, 0, 'つながっていないのに呼んでいる');
  assert.deepEqual(ui.shown(), { text: '', note: MSG.offline });
  assert.equal(ui.blocked(), true);
  assert.equal(ui.doc.activeElement, ui.askBtn, '止まっている入力欄へは、フォーカスを移さない');

  ui.nav.onLine = true;
  ui.win.dispatch('online');
  assert.equal(ui.shown().note, '', 'つながり直したら、すぐに「オフラインです」を消す');
  assert.equal(ui.gets().length, 1);
  ui.gets()[0].ok();
  await settle();
  assert.equal(ui.blocked(), false);
});

test('古い確認の結果は使わない（クエストを替えた直後に、前の確認の失敗が、新しい確認の成功を打ち消さない）', async () => {
  const ui = mount();
  ui.clickAsk();           // 1つ目の確認が始まる
  ui.switchQuest();        // クエストを替える（欄は片付く）
  ui.clickAsk();           // 2つ目の確認が始まる
  assert.equal(ui.gets().length, 2);
  ui.gets()[1].ok();       // 新しいほうが先に「使える」と返る
  await settle();
  assert.equal(ui.ask.status, 'ready');
  ui.gets()[0].fail();     // 古いほうが、あとから失敗で返る
  await settle();
  assert.equal(ui.ask.status, 'ready', '古い確認の失敗で、使えない扱いになった');
  assert.deepEqual(ui.shown(), { text: '', note: '' });
  assert.equal(ui.blocked(), false);

  // 逆の順（古いほうの成功が、新しいほうの失敗を打ち消さない）
  const ui2 = mount();
  ui2.clickAsk();
  ui2.switchQuest();
  ui2.clickAsk();
  ui2.gets()[1].error(503, 'unconfigured');
  await settle();
  ui2.gets()[0].ok();
  await settle();
  assert.equal(ui2.ask.status, 'unavailable');
  assert.equal(ui2.blocked(), true);
});

// ---------- 送る ----------

test('質問は、同じ場所の中継へ、質問と今の画面の状態だけを送る', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send('  カットオフ\n って　何？  ');
  assert.equal(ui.posts().length, 1);
  assert.equal(post.url, 'api/ask');
  assert.equal(new Headers(post.init.headers).get('Content-Type'), 'application/json');
  const body = JSON.parse(post.init.body);
  assert.deepEqual(Object.keys(body).sort(), ['ctx', 'q']);
  assert.equal(body.q, 'カットオフ って 何？', '空白と改行は1つにまとめて送る');
  assert.ok(body.ctx.includes('クエスト: 1-1'), body.ctx);
  assert.ok(body.ctx.includes('カットオフ 18kHz'), '自分の音のノブの値が入っていない');
  assert.ok(body.ctx.includes('今の手順: FILTERの「カットオフ」を1kHzくらいまで下げて、弾こう'), '帯の課題の1行が入っていない: ' + body.ctx);
  assert.ok(body.ctx.includes('札: カットオフ 1kHz（まだ）／弾く（まだ）'), '帯の札が入っていない: ' + body.ctx);
  assert.deepEqual(ui.shown(), { text: '', note: '…' }, '待っている印を出す');
  assert.equal(ui.ask.send.textContent, '止める');
});

test('送る「画面の状態」は、自分の音から作る（お手本の試聴中・見本の最中の値を送らない）', async () => {
  const ui = mount();
  await ui.openReady();
  // 音源の今の値（getPatch）はカットオフ 9kHz。自分の音は 500Hz
  ui.api.SynthEngine.ownPatch = Object.assign(ui.ctx.defaultPatch(), { 'filter.cutoff': 500 });
  let ctx = JSON.parse((await ui.send()).init.body).ctx;
  assert.ok(ctx.includes('カットオフ 500Hz'), ctx);
  assert.ok(!ctx.includes('9kHz'), '音源の今の値（お手本の試聴中はお手本の値）を送っている');
  ui.lastPost().error(503, 'busy');
  await settle();

  // 見本の最中は、始める前に控えた自分の音（demo.restore）
  ui.api.demo.restore = Object.assign(ui.ctx.defaultPatch(), { 'filter.cutoff': 3000 });
  ctx = JSON.parse((await ui.send()).init.body).ctx;
  assert.ok(ctx.includes('カットオフ 3kHz'), ctx);
  assert.ok(!ctx.includes('500Hz') && !ctx.includes('9kHz'), '実演の途中の値を送っている');
});

test('課題の1行と札は、帯に出ている文字を送る。帯が数値を伏せていれば、手順のデータにある数値は送らない', async () => {
  const ui = mount();
  // 挑戦中のクエストの手順には、数値の入った指示文がある（「…を1kHzくらいまで下げて、弾こう」）
  ui.api.lesson.quest = ui.ctx.QUESTS.find((q) => q.id === 'filter-cutoff');
  ui.api.askSync();
  const say = ui.api.lesson.quest.steps[0].say;
  assert.ok(say.includes('1kHz'));
  // 帯は、数値を伏せた1行と札を出している（耳で合わせる手順）
  ui.task.textContent = '耳で合わせよう';
  ui.chipList.textContent = '';
  ui.addChip('カットオフ', '？', '', 'step-chip chip-hidden');
  const kept = ui.make('span', 'step-chip', '帯に出ていない前提の値');
  kept.hidden = true;
  ui.chipList.appendChild(kept);
  ui.addChip(null, '弾く', '（まだ）');
  await ui.openReady();
  let ctx = JSON.parse((await ui.send()).init.body).ctx;
  assert.ok(ctx.includes('今の手順: 耳で合わせよう'), ctx);
  assert.ok(ctx.includes('札: カットオフ ？／弾く（まだ）'), ctx);
  assert.ok(!ctx.includes('帯に出ていない前提の値'), ctx);
  assert.ok(!ctx.includes(say) && !ctx.includes('1kHzくらい'), '画面に出ていない指示文（数値入り）を送っている: ' + ctx);
  ui.lastPost().error(503, 'busy');
  await settle();

  // 手順に無い設定がずれているとき: 札は、ずれている設定の名前だけ（文字だけの札）
  ui.task.textContent = '手順に無い設定を元に戻す';
  ui.chipList.textContent = '';
  ui.chipList.appendChild(ui.make('span', 'step-chip', 'FILTERの「タイプ」'));
  ui.api.lesson.stray = ['filter.type'];
  ctx = JSON.parse((await ui.send()).init.body).ctx;
  assert.ok(ctx.includes('今の手順: 手順に無い設定を元に戻す'), ctx);
  assert.ok(ctx.includes('札: FILTERの「タイプ」'), ctx);
  assert.ok(!ctx.includes('導入:') && !ctx.includes('直前に分かったこと'), '帯に出ていない説明の文を送っている');
  ui.lastPost().error(503, 'busy');
  await settle();

  // 再現では、帯の「お手本」の行（ラベルつき）をそのまま読まず、お手本の1行として送る
  const challenge = ui.ctx.QUESTS.find((q) => q.kind === 'challenge');
  const recipe = ui.ctx.RECIPES.find((r) => r.id === challenge.recipe);
  Object.assign(ui.api.lesson, { quest: challenge, recipe, session: null, stray: [] });
  ui.api.askSync();
  ui.task.textContent = 'お手本' + recipe.goal;
  ui.chipList.textContent = '';
  ui.clickAsk();
  ctx = JSON.parse((await ui.send()).init.body).ctx;
  assert.ok(ctx.includes('お手本: ' + recipe.goal), ctx);
  assert.ok(!ctx.includes('今の手順:') && !ctx.includes('札:'), ctx);
});

test('日本語入力の変換を確定する Enter では送らない。確定したあとの Enter で、1回だけ送る', async () => {
  const ui = mount();
  await ui.openReady();
  ui.type('かっとおふ');
  ui.ask.input.dispatch('compositionstart');
  ui.pressEnter();                              // 変換中の Enter
  await settle();
  assert.equal(ui.posts().length, 0, '変換中に送っている');

  ui.type('カットオフとは？');
  ui.ask.input.dispatch('compositionend');
  ui.pressEnter();                              // Safari は、確定の Enter より先に「変換が終わった」を知らせる
  assert.equal(ui.posts().length, 0, '変換を確定する Enter で送っている');
  await settle();
  ui.pressEnter();                              // 確定したあとの Enter
  await settle();
  assert.equal(ui.posts().length, 1);
  assert.equal(JSON.parse(ui.lastPost().init.body).q, 'カットオフとは？');

  ui.pressEnter();                              // 答えを待っている間の Enter
  await settle();
  assert.equal(ui.posts().length, 1, '答えを待っている間に、もう1回送っている');
});

test('空の質問は送らない', async () => {
  const ui = mount();
  await ui.openReady();
  for (const text of ['', '   ', '\n']) {
    ui.type(text);
    ui.pressEnter();
    ui.pressSend();
  }
  await settle();
  assert.equal(ui.posts().length, 0);
});

// ---------- 答えを出す ----------

test('答えは、届いた順に文字として出す。終わったら、送った質問を消して「送る」に戻す', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send();
  post.start();
  post.line({ t: 'カットオフは、' });
  await settle();
  assert.deepEqual(ui.shown(), { text: 'カットオフは、', note: '' }, '届いた分を、すぐに出す');
  post.line({ t: '<b>削り</b>始める高さです。<img src=x onerror=alert(1)>' });
  post.line({ done: true });
  post.end();
  await settle();
  // HTML として解釈していれば、偽の部品が innerHTML で失敗する。ここでは、文字のまま入っていることを見る
  assert.equal(ui.shown().text, 'カットオフは、<b>削り</b>始める高さです。<img src=x onerror=alert(1)>');
  assert.equal(ui.shown().note, '');
  assert.equal(ui.ask.input.value, '', '送った質問が残っている');
  assert.equal(ui.ask.send.textContent, '送る');
  assert.equal(ui.ask.busy, false);
  assert.equal(ui.blocked(), false);
  assert.equal(ui.announced.at(-1), ui.shown().text, '答えを読み上げる');
});

test('出力の上限で切れた答えには、続きがあった印を付ける', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send();
  post.start();
  post.line({ t: '長い答えの途中' });
  post.line({ done: true, cut: true });
  post.end();
  await settle();
  assert.deepEqual(ui.shown(), { text: '長い答えの途中…', note: '' });
});

test('答えを待つ間に次の質問を書き始めていたら、答えが届いても消さない', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send('カットオフとは？');
  post.start();
  post.line({ t: '答えです。' });
  await settle();
  ui.type('レゾナンスとは？');           // 答えを読みながら、次の質問を書き始める
  post.line({ done: true });
  post.end();
  await settle();
  assert.equal(ui.ask.input.value, 'レゾナンスとは？', '書きかけの次の質問が消えた');
});

test('「止める」を押すと、通信を止めて、届いた分と質問を残す', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send('カットオフとは？');
  post.start();
  post.line({ t: '途中まで' });
  await settle();
  assert.equal(ui.ask.send.type, 'button', '答えを待つ間は送信ボタンにしない（Enter で止まらないように）');
  ui.pressSend();                       // 「止める」
  await settle();
  assert.equal(post.aborted, true, '通信が続いている');
  assert.deepEqual(ui.shown(), { text: '途中まで', note: '' }, '止めただけなので、うまくいかなかった知らせは出さない');
  assert.equal(ui.ask.input.value, 'カットオフとは？', '送り直せるよう、質問は残す');
  assert.equal(ui.ask.send.textContent, '送る');
  assert.equal(ui.blocked(), false);
  assert.equal(ui.posts().length, 1, '止めただけで送り直している');
});

// ---------- うまくいかなかったとき ----------

test('少し待てば直る失敗では、理由を出すだけで、入力欄は止めない（送り直せる）', async () => {
  const cases = [
    ['混雑', (post) => post.error(503, 'busy'), '', MSG.busy],
    ['Claude API の時間切れ', (post) => post.error(504, 'busy'), '', MSG.busy],
    ['質問の本文の受け取りが遅かった', (post) => post.error(408, 'busy'), '', MSG.busy],
    ['質問が長い', (post) => post.error(413, 'too_long'), '', MSG.too_long],
    ['文字が届く前に、流れが時間切れ・切断', (post) => { post.start(); post.line({ error: 'upstream' }); post.end(); }, '', MSG.broken],
    ['途中まで届いてから、流れが時間切れ・切断', (post) => { post.start(); post.line({ t: '途中まで' }); post.line({ error: 'upstream' }); post.end(); }, '途中まで', MSG.broken],
    ['流れの途中の混雑', (post) => { post.start(); post.line({ t: '途中まで' }); post.line({ error: 'busy' }); post.end(); }, '途中まで', MSG.busy],
    ['答えの文字が無い', (post) => { post.start(); post.line({ error: 'empty' }); post.end(); }, '', MSG.empty],
    ['断られた（途中まで届いた文字は消す）', (post) => { post.start(); post.line({ t: 'それは' }); post.line({ error: 'refusal' }); post.end(); }, '', MSG.refusal],
    ['終わりの合図が無いまま閉じた', (post) => { post.start(); post.line({ t: '途中まで' }); post.end(); }, '途中まで', MSG.broken],
    ['流れの途中で接続が切れた', async (post) => { post.start(); post.line({ t: '途中まで' }); await settle(); post.cut(); }, '途中まで', MSG.broken],
    ['つながっているのに届かない', (post) => post.fail(), '', MSG.broken],
  ];
  for (const [label, reply, text, note] of cases) {
    const ui = mount();
    await ui.openReady();
    const post = await ui.send('カットオフとは？');
    await reply(post);
    await settle();
    assert.deepEqual(ui.shown(), { text, note }, label);
    assert.equal(ui.blocked(), false, `${label}: 入力欄が止まった`);
    assert.equal(ui.ask.input.disabled, false, label);
    assert.equal(ui.ask.send.textContent, '送る', label);
    assert.equal(ui.ask.input.value, 'カットオフとは？', `${label}: 送り直せるよう、質問は残す`);
    assert.ok(ui.announced.at(-1).includes(note), `${label}: 読み上げで知らせていない`);
    // そのまま送り直せる
    ui.pressEnter();
    await settle();
    assert.equal(ui.posts().length, 2, `${label}: 送り直せない`);
  }
});

test('続けて送っても直らない失敗では、入力欄と「送る」を止める（送り直すたびに今日の回数だけが減らないように）', async () => {
  const cases = [
    ['鍵の誤り・月の上限など', (post) => post.error(502, 'upstream'), MSG.unavailable, 'unavailable'],
    ['未設定', (post) => post.error(503, 'unconfigured'), MSG.unavailable, 'unavailable'],
    ['回数を数えられない', (post) => post.error(503, 'unavailable'), MSG.unavailable, 'unavailable'],
    ['中継ではないものが返った', (post) => post.respond(new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } })), MSG.unavailable, 'unavailable'],
    ['今日の分が終わった（1人）', (post) => post.error(429, 'limit_person'), MSG.limit, 'limit'],
    ['今日の分が終わった（全体）', (post) => post.error(429, 'limit_day'), MSG.limit, 'limit'],
  ];
  for (const [label, reply, note, status] of cases) {
    const ui = mount();
    await ui.openReady();
    const post = await ui.send('カットオフとは？');
    reply(post);
    await settle();
    assert.deepEqual(ui.shown(), { text: '', note }, label);
    assert.equal(ui.ask.status, status, label);
    assert.equal(ui.blocked(), true, `${label}: 入力欄が止まっていない`);
    assert.equal(ui.pressEnter(), false, label);
    assert.equal(ui.pressSend(), false, label);
    await settle();
    assert.equal(ui.posts().length, 1, `${label}: 送り直せてしまう`);
    assert.equal(ui.doc.activeElement, ui.askBtn, `${label}: フォーカスが、止まった入力欄に残っている`);

    // 「聞く」を閉じて開き直すと、もう一度確かめる。使えるようになっていれば、また送れる
    ui.clickAsk();
    ui.clickAsk();
    ui.gets().at(-1).ok();
    await settle();
    assert.equal(ui.blocked(), false, `${label}: 開き直しても使えない`);
    assert.equal(ui.shown().note, '', label);
  }
});

test('答えの途中でオフラインになったら、届いた分を残して知らせる。つながり直したら、知らせだけを消す', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send('カットオフとは？');
  post.start();
  post.line({ t: 'カットオフは、' });
  await settle();
  ui.nav.onLine = false;
  post.cut();
  await settle();
  assert.deepEqual(ui.shown(), { text: 'カットオフは、', note: MSG.offline });
  assert.equal(ui.blocked(), true);

  ui.nav.onLine = true;
  ui.win.dispatch('online');
  assert.deepEqual(ui.shown(), { text: 'カットオフは、', note: '' }, '「オフラインです」が残っている・届いていた答えまで消えた');
  ui.gets().at(-1).ok();
  await settle();
  assert.deepEqual(ui.shown(), { text: 'カットオフは、', note: '' });
  assert.equal(ui.blocked(), false);
  assert.equal(ui.ask.input.value, 'カットオフとは？', '送り直せるよう、質問は残す');
});

test('開いている間にオフラインになったら、すぐ知らせる。前の答えは消さない', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send();
  post.start();
  post.line({ t: '前の答え' });
  post.line({ done: true });
  post.end();
  await settle();
  ui.nav.onLine = false;
  ui.win.dispatch('offline');
  assert.deepEqual(ui.shown(), { text: '前の答え', note: MSG.offline });
  assert.equal(ui.blocked(), true);
});

// ---------- 確認（GET）と質問（POST）の行き違い ----------

test('確認を待っている間に送った質問に答えが出たら、あとから届いた確認の失敗で入力欄を止めない', async () => {
  const ui = mount();
  ui.clickAsk();                       // 確認が始まる（まだ返らない）
  assert.equal(ui.ask.status, 'checking');
  const post = await ui.send();        // 確認を待たずに送る
  post.start();
  post.line({ t: '答えです。' });
  post.line({ done: true });
  post.end();
  await settle();
  assert.equal(ui.ask.status, 'ready', '答えが出たのに、使えると分かっていない');
  ui.gets()[0].fail();                 // 確認が、あとから失敗で返る
  await settle();
  assert.deepEqual(ui.shown(), { text: '答えです。', note: '' }, '答えが出たのに「今は使えません」と出た');
  assert.equal(ui.blocked(), false, '答えが出たのに、入力欄が止まった');
  assert.equal(ui.ask.status, 'ready');
});

test('確認を待っている間に送った質問が一時的に失敗しても、確かめ直せる（「確認中」のまま取り残されない）', async () => {
  const ui = mount();
  ui.clickAsk();
  const post = await ui.send();
  post.error(503, 'busy');
  await settle();
  ui.gets()[0].error(503, 'unconfigured'); // 古い確認の結果は使わない
  await settle();
  assert.deepEqual(ui.shown(), { text: '', note: MSG.busy });
  assert.equal(ui.blocked(), false);
  assert.notEqual(ui.ask.status, 'checking', '「確認中」のまま取り残されている（二度と確かめなくなる）');

  ui.clickAsk();
  ui.clickAsk();                       // 開き直す
  assert.equal(ui.gets().length, 2, '開き直しても確かめ直していない');
  ui.gets()[1].ok();
  await settle();
  assert.equal(ui.ask.status, 'ready');
});

test('答えを待っている間に開き直しても、確認は始めない（その送信の結果で分かる）', async () => {
  const ui = mount();
  ui.clickAsk();                       // 確認が始まる（まだ返らない）
  const post = await ui.send();        // 確認を待たずに送る。使えるかどうかは、まだ分かっていない
  assert.notEqual(ui.ask.status, 'ready');
  ui.clickAsk();
  ui.clickAsk();                       // 答えを待っている間に開き直す
  assert.equal(ui.gets().length, 1, '答えを待っている間に確認を始めている');
  post.start();
  post.line({ t: '答え' });
  post.line({ done: true });
  post.end();
  await settle();
  assert.deepEqual(ui.shown(), { text: '答え', note: '' });
  assert.equal(ui.blocked(), false);
});

// ---------- フォーカス ----------

test('入力欄を止めたときに「聞く」へ移したフォーカスは、使えるようになったら入力欄へ戻す', async () => {
  const ui = mount();
  await ui.openReady();
  assert.equal(ui.doc.activeElement, ui.ask.input);
  ui.nav.onLine = false;
  ui.win.dispatch('offline');
  assert.equal(ui.doc.activeElement, ui.askBtn, '止まった入力欄に、フォーカスが残っている');
  ui.nav.onLine = true;
  ui.win.dispatch('online');
  ui.gets().at(-1).ok();
  await settle();
  assert.equal(ui.doc.activeElement, ui.ask.input, '入力欄へ戻っていない');
});

test('利用者が自分でフォーカスを動かしていたら、使えるようになっても勝手に入力欄へ移さない', async () => {
  // 1. 確認を待っている間に、利用者がキーボードで「聞く」のボタンへ戻った
  const ui = mount();
  ui.clickAsk();
  assert.equal(ui.doc.activeElement, ui.ask.input);
  ui.askBtn.focus();
  ui.gets()[0].ok();
  await settle();
  assert.equal(ui.ask.status, 'ready');
  assert.equal(ui.doc.activeElement, ui.askBtn, '利用者が選んだ場所から、フォーカスを奪った');

  // 2. こちらで「聞く」へ移したあと、利用者がほかへ動かして、また「聞く」へ戻ってきた
  const ui2 = mount();
  await ui2.openReady();
  ui2.nav.onLine = false;
  ui2.win.dispatch('offline');
  assert.equal(ui2.doc.activeElement, ui2.askBtn);
  ui2.other.focus();
  ui2.askBtn.focus();
  ui2.nav.onLine = true;
  ui2.win.dispatch('online');
  ui2.gets().at(-1).ok();
  await settle();
  assert.equal(ui2.doc.activeElement, ui2.askBtn);

  // 3. ほかの部品にフォーカスがあるときも、奪わない
  const ui3 = mount();
  await ui3.openReady();
  ui3.nav.onLine = false;
  ui3.win.dispatch('offline');
  ui3.other.focus();
  ui3.nav.onLine = true;
  ui3.win.dispatch('online');
  ui3.gets().at(-1).ok();
  await settle();
  assert.equal(ui3.doc.activeElement, ui3.other);
});

// ---------- クエストが替わったとき ----------

test('クエストが替わったら、通信を止めて欄を片付ける。前のクエストの答えは、あとから出さない', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send('カットオフとは？');
  post.start();
  post.line({ t: '前のクエストの答え' });
  await settle();
  ui.switchQuest();
  assert.equal(post.aborted, true, '前のクエストの通信が続いている');
  assert.equal(ui.ask.panel.hidden, true);
  assert.equal(ui.ask.input.value, '');
  assert.deepEqual(ui.shown(), { text: '', note: '' });
  await settle();
  assert.deepEqual(ui.shown(), { text: '', note: '' }, '片付けたあとで、前の答えや知らせが出た');
  assert.equal(ui.ask.busy, false);
  assert.equal(ui.ask.send.textContent, '送る');

  // 新しいクエストで、ふつうに使える（使えると分かっているので、確かめ直さない）
  ui.clickAsk();
  assert.equal(ui.gets().length, 1);
  const next = await ui.send('レゾナンスとは？');
  next.start();
  next.line({ t: '新しい答え' });
  next.line({ done: true });
  next.end();
  await settle();
  assert.deepEqual(ui.shown(), { text: '新しい答え', note: '' });
});

test('同じクエストのまま帯が描き直されても（askSync が呼ばれても）、欄の中身は消えない', async () => {
  const ui = mount();
  await ui.openReady();
  const post = await ui.send('カットオフとは？');
  post.start();
  post.line({ t: '途中まで' });
  await settle();
  ui.type('次の質問');
  ui.api.askSync();
  assert.equal(ui.ask.panel.hidden, false);
  assert.equal(ui.ask.input.value, '次の質問');
  assert.equal(ui.shown().text, '途中まで');
  assert.equal(post.aborted, undefined, '描き直しで通信を止めている');
});
