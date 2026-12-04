const publicHost = 'synth-anatomy.pages.dev';

export default {
  async fetch(request, env) {
    if (new URL(request.url).hostname !== publicHost) {
      // プレビューでは疎通だけを試す。Claude に課金される投稿は通さない。
      if (!['GET', 'HEAD'].includes(request.method)) {
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }
      const headers = new Headers(request.headers);
      headers.delete('Cookie');
      headers.delete('Authorization');
      request = new Request(request, { headers });
    }
    // 元の住所を保つと、ブラウザのクエスト記録も同一オリジンの検査もそのまま使える。
    const upstream = await env.SYNTH_ANATOMY.fetch(request);
    const response = new Response(upstream.body, upstream);
    response.headers.set('X-Synth-Anatomy-Runtime', 'worker');
    return response;
  },
};
