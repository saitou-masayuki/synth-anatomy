import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, 'worker');
const cf = join(directory, 'node_modules/.bin/cf');
const name = 'synth-anatomy';
const quotas = {};
const keys = ['ASK_DAILY_LIMIT', 'ASK_PER_PERSON_LIMIT'];
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--from-pages')) throw new Error('初回だけ --from-pages を指定できます');

function readCf(...args) {
  return JSON.parse(execFileSync(cf, args, { cwd: directory, encoding: 'utf8' }));
}

let databaseId;
if (args.length) {
  const pages = readCf('pages', 'get', name);
  if (pages.subdomain !== name + '.pages.dev' || pages.production_branch !== 'main') throw new Error('本番 Pages が一致しません');
  const { d1_databases, env_vars } = pages.deployment_configs.production;
  if (env_vars.ANTHROPIC_API_KEY?.type !== 'secret_text') throw new Error('Pages の専用鍵を確認できません');
  databaseId = d1_databases.ASK_DB.id;
  for (const key of keys) {
    if (!Object.hasOwn(env_vars, key)) continue;
    if (env_vars[key].type !== 'plain_text' || typeof env_vars[key].value !== 'string') throw new Error('Pages の回数制限を読めません');
    quotas[key] = env_vars[key].value;
  }
} else {
  // 最新アップロード版とは限らないので、現在100%の利用者に配られている版から設定を引き継ぐ。
  const current = readCf('workers', 'deployments', 'list', '--worker', name).deployments[0]?.versions;
  if (current?.length !== 1 || current[0].percentage !== 100) throw new Error('稼働中の版を特定できません');
  const version = readCf('workers', 'versions', 'get', current[0].version_id, '--worker', name);
  const bindings = version.bindings;
  if (!Array.isArray(bindings) || !bindings.some(b => b.name === 'ANTHROPIC_API_KEY' && b.type === 'secret_text')) {
    throw new Error('稼働版の専用鍵を確認できません');
  }
  databaseId = bindings.find(b => b.name === 'ASK_DB' && b.type === 'd1')?.id;
  for (const key of keys) {
    const binding = bindings.find(b => b.name === key);
    if (!binding) continue;
    if (binding.type !== 'plain_text' || typeof binding.text !== 'string') throw new Error('Worker の回数制限を読めません');
    quotas[key] = binding.text;
  }
}
if (!databaseId) throw new Error('既存のデータベースを確認できません');
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
await import('./build-worker-assets.mjs');
execFileSync(cf, ['deploy', '--no-provision', '--tag', sha.slice(0, 12), '--message', sha], {
  cwd: directory, stdio: 'inherit',
  env: { ...process.env, SYNTH_ANATOMY_D1_ID: databaseId, SYNTH_ANATOMY_QUOTAS: JSON.stringify(quotas) },
});
