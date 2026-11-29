import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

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
    const file = path.slice(2).split('?')[0];   // 「?」より後ろは参照の目印で、ファイル名ではない
    assert.doesNotThrow(() => readFileSync(new URL('../' + file, import.meta.url)), `${path}: ファイルが無い（保存に失敗して Service Worker が入らない）`);
  }
});

// ---- 名前とアイコン（2026-11-29: 名前を Synth Anatomy にそろえ、アイコンを作り直した） ----
// 名前は、画面の題名・見出し・マニフェストの3か所に書いてある。1か所だけ直し忘れると、
// タブとホーム画面で名前が食い違う。アイコンは、マニフェスト・index.html・sw.js の3か所から指している

// 注釈を除いた index.html（注釈に残した古い書き方を、実物と取り違えない）
const liveHtml = html.replace(/<!--[\s\S]*?-->/g, '');

// rel にその言葉を持つ <link> の href（属性を書く順番や、引用符の種類には頼らない）
function linkHrefs(rel) {
  const found = [];
  for (const tag of liveHtml.matchAll(/<link\b([^>]*)>/g)) {
    const attrs = {};
    for (const a of tag[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3];
    if ((attrs.rel || '').split(/\s+/).includes(rel) && attrs.href) found.push(attrs.href);
  }
  return found;
}

// index.html が実際に指しているマニフェストを読む（リンクを外したら、ここで気づける）
function loadManifest() {
  const [href] = linkHrefs('manifest');
  assert.ok(href, 'index.html にマニフェストへのリンクが無い');
  return { href, manifest: JSON.parse(readFileSync(new URL('../' + href, import.meta.url), 'utf8')) };
}

// PNG を最後まで読めることを確かめて、先頭の情報を返す（先頭だけ正しくて、途中で切れたファイルを見逃さない）
function readPng(buf, label) {
  assert.equal(buf.subarray(0, 8).toString('latin1'), '\x89PNG\r\n\x1a\n', `${label}: PNG ではない`);
  let pos = 8, head = null, ended = false;
  const data = [];
  while (pos < buf.length && !ended) {
    assert.ok(pos + 12 <= buf.length, `${label}: 途中で切れている`);
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('latin1');
    assert.ok(pos + 12 + len <= buf.length, `${label}: ${type} が途中で切れている`);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    // 検査用の値（CRC）。zlib.crc32 が無い古い Node.js では、この確かめだけ飛ばす
    if (typeof zlib.crc32 === 'function') {
      assert.equal(zlib.crc32(buf.subarray(pos + 4, pos + 8 + len)), buf.readUInt32BE(pos + 8 + len), `${label}: ${type} の検査用の値が合わない`);
    }
    if (type === 'IHDR') head = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] };
    if (type === 'IDAT') data.push(body);
    if (type === 'IEND') ended = true;
    pos += 12 + len;
  }
  assert.ok(head && ended, `${label}: 先頭（IHDR）か終わり（IEND）が無い`);
  let raw = null;
  assert.doesNotThrow(() => { raw = zlib.inflateSync(Buffer.concat(data)); }, `${label}: 画像のデータを展開できない`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[head.color];
  assert.ok(channels, `${label}: 色の持ち方が PNG の決まりに無い`);
  if (head.interlace === 0) {
    assert.equal(raw.length, head.height * (1 + Math.ceil(head.width * channels * head.depth / 8)), `${label}: 画像のデータの長さが大きさと合わない`);
  }
  return head;
}

test('アプリの名前は、題名・見出し・マニフェストで同じ', () => {
  const { manifest } = loadManifest();
  const title = liveHtml.match(/<title>([^<]*)<\/title>/);
  const brand = liveHtml.match(/<h1\b[^>]*\bclass=["']brand["'][^>]*>([^<]*)<\/h1>/);
  assert.ok(title && brand, 'index.html の題名か見出しを読み取れていない');
  assert.equal(brand[1].trim(), 'Synth Anatomy');
  assert.equal(manifest.name, 'Synth Anatomy');
  assert.equal(manifest.short_name, 'Synth Anatomy');
  assert.ok(title[1].startsWith('Synth Anatomy — '), title[1]);
});

test('アイコンは3枚そろい、マニフェスト・index.html・オフライン用の保存対象が同じものを指し、どれも読める PNG になっている', () => {
  const { href, manifest } = loadManifest();
  const saved = precached();
  assert.ok(saved.includes('./' + href), `${href}: sw.js の PRECACHE に無い（オフラインで読めない）`);

  // purpose は空白で区切って複数書ける。書かなければ any
  const has = (sizes, purpose) => manifest.icons.some((i) => i.sizes === sizes && (i.purpose || 'any').split(/\s+/).includes(purpose));
  assert.ok(has('192x192', 'any'), '192x192 のアイコンが無い');
  assert.ok(has('512x512', 'any'), '512x512 のアイコンが無い');
  assert.ok(has('512x512', 'maskable'), '512x512 の maskable（丸や角丸に切り抜かれる用）のアイコンが無い');

  for (const icon of manifest.icons) {
    const [file, mark] = icon.src.split('?');
    const png = readFileSync(new URL('../' + file, import.meta.url));
    const head = readPng(png, file);
    assert.equal(`${head.width}x${head.height}`, icon.sizes, file);
    // 「?v=」のあとは、ファイルの中身から作る目印。Chrome は、マニフェストのアイコンの URL が前と同じだと、
    // 入れてあるアプリのアイコンを取り直さない。絵を変えたのに目印が同じ、という書き忘れをここで検出する
    assert.equal(mark, 'v=' + createHash('sha256').update(png).digest('hex').slice(0, 8),
      `${file}: 参照の ?v= が中身と合わない（node tools/make-icons.mjs が表示する名前に直す）`);
    assert.ok(saved.includes('./' + icon.src), `${icon.src}: sw.js の PRECACHE に無い（オフラインで出ない）`);
  }

  // ホーム画面用（apple-touch-icon）とタブ用（icon）のリンクがあり、マニフェストと同じアイコンを指している
  for (const rel of ['apple-touch-icon', 'icon']) {
    const hrefs = linkHrefs(rel);
    assert.ok(hrefs.length > 0, `index.html に rel="${rel}" のリンクが無い`);
    for (const h of hrefs) assert.ok(manifest.icons.some((i) => i.src === h), `${h}: マニフェストのアイコンに無い`);
  }
});
