// 「Claude に聞く」の中継の入口（Cloudflare Worker から呼ぶ。住所は /api/ask）。
// 検査・回数制限・Claude API の呼び出しは、すべて functions/_lib/ask-relay.js にある。
// ここに別の受け口（onRequestPost など）を足さない。中継の検査を通らない道ができる（テストが見張る）。
import { handleAsk } from '../_lib/ask-relay.js';

export function onRequest(context) {
  return handleAsk(context.request, context.env, {
    // 応答を返したあとも続ける処理（古い記録の掃除）を、最後まで走らせる
    waitUntil: (promise) => context.waitUntil(promise),
  });
}
