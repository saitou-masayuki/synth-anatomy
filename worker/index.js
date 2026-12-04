import { onRequest } from '../functions/api/ask.js';

export default {
  fetch(request, env, context) {
    const path = new URL(request.url).pathname.replace(/\/$/, '');
    if (path === '/api/ask') {
      return onRequest({ request, env, waitUntil: promise => context.waitUntil(promise) });
    }
    if (path === '/api' || path.startsWith('/api/')) {
      return Response.json({ error: 'not_found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return env.ASSETS.fetch(request);
  },
};
