import { copyFile, mkdir, readFile, rm } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const directory = new URL('worker/public/', root);
const sw = await readFile(new URL('sw.js', root), 'utf8');
const list = sw.match(/const PRECACHE = \[([\s\S]*?)\];/);
if (!list) throw new Error('sw.js の配信ファイル一覧を取得できません');

const names = new Set(['sw.js']);
for (const [, entry] of list[1].matchAll(/'([^']+)'/g)) {
  if (entry === './') continue;
  const match = entry.match(/^\.\/([\w-]+\.(?:js|css|html|webmanifest|png))(?:\?v=[\w-]+)?$/);
  if (!match) throw new Error('公開対象外のパスです: ' + entry);
  names.add(match[1]);
}
if (!names.has('index.html') || !names.has('app.js')) throw new Error('必須の画面ファイルが不足しています');
// Cloudflare に渡す専用フォルダーなので、前の版のファイルも除く。
await rm(directory, { recursive: true, force: true });
await mkdir(directory, { recursive: true });
await Promise.all([...names].map(name => copyFile(new URL(name, root), new URL(name, directory))));
