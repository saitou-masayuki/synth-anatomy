import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// 「Claude に聞く」を、既存の仕組み（Service Worker・index.html・画面のコード）へつなぐ部分の検査。
// ここでは、壊すと気づきにくい決まりのうち、ファイルを読めば分かるものを固定する。
// 欄の動きは test/ask-ui.test.mjs（実物のコードを動かす）、見た目と本物のブラウザでの操作は内蔵ブラウザで確かめる。

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const sw = read('sw.js');
const html = read('index.html');
const app = read('app.js');

// ---------- Service Worker: 中継の呼び出しは、保存もしないし、代わりの応答も返さない ----------

// base は、アプリを置いた場所（公開先では、オリジンの直下）
function loadWorker(base = 'https://synth-anatomy.pages.dev/') {
  const listeners = {};
  const fetched = [];
  const stored = [];
  const cache = {
    addAll: async () => {},
    put: async (request) => { stored.push(request.url); },
  };
  const sandbox = {
    self: {
      location: { origin: new URL(base).origin, href: new URL('sw.js', base).href },
      addEventListener: (name, fn) => { listeners[name] = fn; },
      skipWaiting() {},
      clients: { claim: async () => {} },
    },
    caches: { open: async () => cache, keys: async () => [], delete: async () => true, match: async () => undefined },
    fetch: async (request) => {
      fetched.push(request.url);
      const response = new Response('ok', { status: 200 });
      Object.defineProperty(response, 'type', { value: 'basic' });
      return response;
    },
    URL, Response, Promise,
  };
  runInContext(sw, createContext(sandbox));
  async function dispatch(url, method = 'GET') {
    let responded = null;
    const waits = [];
    listeners.fetch({
      request: { url, method, mode: 'cors' },
      respondWith(promise) { responded = promise; },
      waitUntil(promise) { waits.push(promise); },
    });
    if (responded) await responded;
    await Promise.all(waits);
    return responded !== null;
  }
  return { dispatch, fetched, stored };
}

test('ふつうのファイルは、これまでどおり Service Worker が受けて保存する', async () => {
  const worker = loadWorker();
  assert.equal(await worker.dispatch('https://synth-anatomy.pages.dev/app.js'), true);
  assert.deepEqual(worker.fetched, ['https://synth-anatomy.pages.dev/app.js']);
  assert.deepEqual(worker.stored, ['https://synth-anatomy.pages.dev/app.js']);
});

test('中継（/api/）への呼び出しは、Service Worker が受けない。保存もしない', async () => {
  const worker = loadWorker();
  for (const [url, method] of [
    ['https://synth-anatomy.pages.dev/api/ask', 'GET'],
    ['https://synth-anatomy.pages.dev/api/ask', 'POST'],
    ['https://synth-anatomy.pages.dev/api/ask?x=1', 'GET'],
    ['https://synth-anatomy.pages.dev/api/other/deep', 'GET'],
  ]) {
    assert.equal(await worker.dispatch(url, method), false, `${method} ${url} を受けている`);
  }
  assert.deepEqual(worker.fetched, [], '中継の呼び出しを、Service Worker から取りに行っている');
  assert.deepEqual(worker.stored, [], '中継の応答を保存している（オフラインで古い答えや「使える」が出てしまう）');
});

test('/api で始まるだけの別のファイルは、ふつうのファイルとして扱う', async () => {
  const worker = loadWorker();
  assert.equal(await worker.dispatch('https://synth-anatomy.pages.dev/apiary.js'), true);
  assert.equal(await worker.dispatch('https://synth-anatomy.pages.dev/sub/api/ask'), true);
});

test('アプリを下の階層に置いても、画面が呼ぶ中継（同じ場所の api/）は受けない', async () => {
  // 画面は「api/ask」を、ページのある場所からの相対で呼ぶ（app.js の ASK_ENDPOINT）。Service Worker も同じ決め方にする
  const worker = loadWorker('https://example.test/apps/synth/');
  assert.equal(await worker.dispatch('https://example.test/apps/synth/api/ask'), false);
  assert.equal(await worker.dispatch('https://example.test/apps/synth/app.js'), true);
  assert.equal(await worker.dispatch('https://example.test/api/ask'), true, 'ほかの場所の /api/ は、このアプリの中継ではない');
});

test('保存の版は、v9 より後（新しいファイルを足したので、古い保存を捨てさせる）', () => {
  // v8 は「導線と実在の音」（4番）が使った。v9 は、同じ時期に出ている「数値を伏せる」（6番）が使っている。
  // 同じ番号を2つの変更が使うと、あとからマージしたほうは、版が上がらないまま出てしまう
  const version = sw.match(/const CACHE = 'synth-anatomy-v(\d+)'/);
  assert.ok(version, 'sw.js に保存の版が見つからない');
  assert.ok(Number(version[1]) >= 10, `保存の版が v${version[1]} のまま`);
});

// ---------- index.html ----------

test('画面側のロジック（ask-engine.js）は、使う部品のあと・app.js の前に読み込む', () => {
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  const at = (name) => {
    const index = scripts.indexOf(name);
    assert.ok(index !== -1, `index.html が ${name} を読み込んでいない`);
    return index;
  };
  // ask-engine.js が呼ぶ関数の持ち主（PARAMS・fmtValue / modWiredDest / describeDestName / questStepChips）
  for (const needed of ['content-params.js', 'mod-engine.js', 'describe-engine.js', 'quest-engine.js']) {
    assert.ok(at(needed) < at('ask-engine.js'), `${needed} より前に読み込んでいる`);
  }
  assert.ok(at('ask-engine.js') < at('app.js'));
});

test('鍵や中継の設定は、画面側のファイルに書かれていない', () => {
  for (const file of ['index.html', 'app.js', 'ask-engine.js', 'sw.js']) {
    const text = read(file);
    assert.ok(!/sk-ant-/.test(text), `${file}: 鍵らしい文字列がある`);
    assert.ok(!/x-api-key|anthropic-version|api\.anthropic\.com/i.test(text), `${file}: 画面から Claude API を直接呼んでいる`);
  }
});

// ---------- 画面のコード（app.js）で守る決まり ----------

// 「Claude に聞く」の節だけを取り出す（見出しのコメントから、次の節の見出しまで）
function askSection() {
  const start = app.indexOf('// ---------- Claude に聞く');
  assert.ok(start !== -1, 'app.js に「Claude に聞く」の節が無い');
  const next = app.indexOf('\n// ---------- ', start + 10);
  return app.slice(start, next === -1 ? undefined : next);
}

test('送る「画面の状態」は、自分の音から作る（お手本の試聴中・見本の最中の値を送らない）', () => {
  const section = askSection();
  assert.match(section, /demo\.restore \|\| SynthEngine\.ownPatch/, '自分の音（ownPatch / demo.restore）を使っていない');
  assert.doesNotMatch(section, /getPatch\(/, '音源の今の値（お手本の試聴中は答えの値）を読んでいる');
  assert.doesNotMatch(section, /\.target\b|questFinalPatch|blockHints|\.approach\b/, 'お手本の値やまだ開いていないヒントに触っている');
});

test('答えは文字として描く（HTML として解釈させない）', () => {
  const section = askSection();
  assert.doesNotMatch(section, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  assert.match(section, /textContent/);
});

test('中継は同じ場所の /api/ask だけを呼ぶ（ほかの住所へ質問を送らない）', () => {
  const section = askSection();
  const urls = [...section.matchAll(/fetch\(\s*([^,)]+)/g)].map((m) => m[1].trim());
  assert.ok(urls.length >= 2, '確認（GET）と質問（POST）の2つの呼び出しがあるはず');
  for (const url of urls) assert.equal(url, 'ASK_ENDPOINT', `fetch の行き先が ${url}`);
  assert.match(section, /const ASK_ENDPOINT = 'api\/ask';/);
});

test('帯を描き直しても、「聞く」の欄は作り直さない（入力中の文字と、流れている答えを残す）', () => {
  const start = app.indexOf('function renderCoach()');
  const body = app.slice(start, app.indexOf('\nfunction ', start + 10));
  assert.doesNotMatch(body, /box\.innerHTML\s*=/, '帯を丸ごと消している（「聞く」の欄も消える）');
  assert.match(body, /ask\.panel/);
  assert.match(body, /'聞く'/, '帯に「聞く」のボタンが無い');
});

test('「聞く」が帯から読む部品（課題の1行・札）の名前が、帯の描き方と合っている', () => {
  // 課題の1行と札は、帯に出ている文字を読んで Claude へ渡す（test/ask-ui.test.mjs が、偽の帯で動きを確かめる）。
  // 帯の部品の名前を変えると、何も読めなくなる（送る内容が減るだけで、壊れはしない）。ここは、名前の食い違いに気づくための見張り
  const start = app.indexOf('function renderCoach()');
  const body = app.slice(start, app.indexOf('\nfunction ', start + 10));
  for (const name of ['coach-task', 'coach-chips', 'step-chip', 'sr-only']) {
    assert.ok(new RegExp(`'${name}[ ']`).test(body), `帯が ${name} の部品を作っていない`);
  }
  const section = askSection();
  assert.match(section, /querySelector\('\.coach-task'\)/);
  assert.match(section, /querySelectorAll\('\.coach-chips \.step-chip'\)/);
  assert.match(section, /classList\.contains\('sr-only'\)/);
});

// 欄の動き（変換中は送らない・書きかけの次の質問を消さない・古い確認の結果を使わない・失敗の出し方・フォーカス）は、
// 実物のコードを動かす test/ask-ui.test.mjs で確かめる。ここに「その行があること」を見るテストを置くと、
// 処理をコメントにしても、あとで打ち消しても通ってしまう（Codex の再監査の指摘）
