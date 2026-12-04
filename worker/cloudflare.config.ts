import { bindings, defineConfig } from 'cf/config';

const databaseId = process.env.SYNTH_ANATOMY_D1_ID;
if (!databaseId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(databaseId)) {
  throw new Error('本番の ASK_DB と同じ D1 の ID を SYNTH_ANATOMY_D1_ID に指定してください');
}

// 本番の回数制限を無視して、更新のたびに無制限に戻さない。
const quotas = JSON.parse(process.env.SYNTH_ANATOMY_QUOTAS || 'null');
if (!quotas || typeof quotas !== 'object' || Array.isArray(quotas)) {
  throw new Error('本番の回数制限を tools/deploy-worker.mjs で確認してください');
}
const quotaBindings: Record<string, ReturnType<typeof bindings.text>> = {};
for (const key of ['ASK_DAILY_LIMIT', 'ASK_PER_PERSON_LIMIT']) {
  if (Object.hasOwn(quotas, key)) quotaBindings[key] = bindings.text(quotas[key]);
}

export default defineConfig({
  worker: {
    name: 'synth-anatomy',
    entrypoint: './index.js',
    compatibilityDate: '2026-11-26',
    workersDev: false,
    previewUrls: false,
    assets: { runWorkerFirst: ['/api', '/api/*'], notFoundHandling: 'none' },
    env: {
      ASSETS: bindings.assets(),
      ASK_DB: bindings.d1({ name: 'synth-anatomy-ask', id: databaseId }),
      ...quotaBindings,
    },
  },
});
