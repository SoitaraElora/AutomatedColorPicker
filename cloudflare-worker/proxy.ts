/**
 * Optional ¥0 Cloudflare Worker Passcode Proxy for Friends (100,000 free req/day).
 *
 * Deploy with:
 *   cd cloudflare-worker
 *   npx wrangler secret put UPSTREAM_API_KEY
 *   npx wrangler secret put FRIEND_PASSCODE
 *   npx wrangler deploy
 *
 * Then your friend simply selects "自建 Cloudflare 代理" in ChromaMap AI Settings
 * and types the shared passcode — no API key management required on their iPad!
 */

interface Env {
  UPSTREAM_BASE_URL: string; // e.g. "https://dashscope.aliyuncs.com/compatible-mode/v1" or "https://openrouter.ai/api/v1"
  UPSTREAM_API_KEY: string;
  FRIEND_PASSCODE: string;
  ALLOWED_ORIGIN?: string;
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Proxy-Passcode',
    'Access-Control-Max-Age': '86400',
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const allowedOrigin = env.ALLOWED_ORIGIN || '*';
    const headers = corsHeaders(allowedOrigin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405, headers });
    }

    const passcode = request.headers.get('X-Proxy-Passcode') || '';
    if (!env.FRIEND_PASSCODE || passcode !== env.FRIEND_PASSCODE) {
      return new Response(JSON.stringify({ error: '代理访问口令不正确' }), {
        status: 401,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    }

    const upstreamBase = (env.UPSTREAM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    const upstreamUrl = `${upstreamBase}/chat/completions`;
    const body = await request.text();

    const upstreamResp = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.UPSTREAM_API_KEY}`,
      },
      body,
    });

    const respBody = await upstreamResp.text();
    return new Response(respBody, {
      status: upstreamResp.status,
      headers: {
        ...headers,
        'Content-Type': upstreamResp.headers.get('Content-Type') || 'application/json',
      },
    });
  },
};
