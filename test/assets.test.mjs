import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

// 画面（index.html）が読み込むファイルと、Service Worker がオフライン用に先に保存するファイルの突き合わせ。
// 新しいスクリプトを index.html に足して sw.js へ足し忘れると、オフラインで開いたときだけ画面が壊れる
// （通信がある間は気づけない）ので、ここで検出する
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

function precached() {
  const list = sw.match(/const PRECACHE = \[([\s\S]*?)\];/);
  assert.ok(list, 'sw.js に PRECACHE の一覧が見つからない');
  return [...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

test('index.html が読み込むスクリプトとスタイルシートは、すべてオフライン用の保存対象に入っている', () => {
  const saved = precached();
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 9, 'index.html のスクリプトを読み取れていない');
  for (const file of [...scripts, ...styles]) {
    assert.ok(saved.includes('./' + file), `${file}: sw.js の PRECACHE に無い（オフラインで読み込めない）`);
  }
});

test('オフライン用の保存対象に書いたファイルは、実際に存在する', () => {
  for (const path of precached()) {
    if (path === './') continue;
    assert.doesNotThrow(() => readFileSync(new URL('../' + path.slice(2), import.meta.url)), `${path}: ファイルが無い（保存に失敗して Service Worker が入らない）`);
  }
});
