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

// ---- 名前とアイコン（2026-11-29: 名前を Synth Anatomy にそろえ、アイコンを作り直した） ----
// 名前は、画面の題名・見出し・マニフェストの3か所に書いてある。1か所だけ直し忘れると、
// タブとホーム画面で名前が食い違う

const manifest = JSON.parse(readFileSync(new URL('../manifest.webmanifest', import.meta.url), 'utf8'));

test('アプリの名前は、題名・見出し・マニフェストで同じ', () => {
  const title = html.match(/<title>([^<]*)<\/title>/)[1];
  const brand = html.match(/<h1 class="brand">([^<]*)<\/h1>/)[1];
  assert.equal(brand, 'Synth Anatomy');
  assert.equal(manifest.name, brand);
  assert.equal(manifest.short_name, brand);
  assert.ok(title.startsWith(brand + ' — '), title);
});

test('マニフェストと index.html が指すアイコンは実在し、書いてある大きさの PNG になっている', () => {
  const linked = [...html.matchAll(/<link rel="(?:apple-touch-icon|icon)"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(linked.length >= 2, 'index.html のアイコンの指定を読み取れていない');
  const saved = precached();
  for (const icon of manifest.icons) {
    const png = readFileSync(new URL('../' + icon.src, import.meta.url));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', icon.src);
    // PNG の先頭（IHDR）にある横幅と高さ
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes, icon.src);
    assert.ok(saved.includes('./' + icon.src), `${icon.src}: sw.js の PRECACHE に無い（オフラインで出ない）`);
  }
  for (const file of linked) assert.ok(manifest.icons.some((i) => i.src === file), `${file}: マニフェストに無い`);
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'), 'maskable のアイコンが無い');
});
