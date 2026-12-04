import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import gateway from '../pages-gateway/_worker.js';

const base = 'https://synth-anatomy.pages.dev';
const preview = 'https://preview.synth-anatomy.pages.dev';
const env = { ANTHROPIC_API_KEY: 'dummy-test-key-for-routing-only' };
const service = { fetch(request) { return worker.fetch(request, env, { waitUntil() {} }); } };

test('従来の住所から稼働状況を確認でき、課金される中継を呼ばない', async () => {
  for (const host of [base, preview]) {
    const res = await gateway.fetch(new Request(host + '/api/ask'), { SYNTH_ANATOMY: service });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Synth-Anatomy-Runtime'), 'worker');
    assert.deepEqual(await res.json(), { ask: 1, ok: true });
  }
});

test('プレビュー経由の投稿は中継に届かない', async () => {
  const req = new Request(preview + '/api/ask', { method: 'POST', headers: { Origin: preview } });
  const res = await gateway.fetch(req, { SYNTH_ANATOMY: { fetch() { assert.fail('投稿は到達しない'); } } });
  assert.equal(res.status, 404);
});

test('本番の質問は元の住所と本文を保って既存の中継の検査を通る', async () => {
  const ask = origin => gateway.fetch(new Request(base + '/api/ask', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}',
  }), { SYNTH_ANATOMY: service });
  assert.equal((await ask(preview)).status, 403);
  assert.equal((await ask(base)).status, 400);
  const disabled = await worker.fetch(new Request(base + '/api/ask'), {}, {});
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).error, 'unconfigured');
});

test('画面はアセットから返し、存在しないAPIは404にする', async () => {
  const asset = base + '/sw.js';
  const res = await worker.fetch(new Request(asset), {
    ASSETS: { fetch(request) { assert.equal(request.url, asset); return new Response('sw'); } },
  });
  assert.equal(await res.text(), 'sw');
  assert.equal((await worker.fetch(new Request(base + '/api/unknown'), {})).status, 404);
});
