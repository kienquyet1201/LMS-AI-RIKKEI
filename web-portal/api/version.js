/**
 * Vercel Serverless Function: /api/version
 * Caches the latest GitHub Release metadata at the Vercel CDN edge (60s)
 * so hundreds of desktop clients checking automatically never hit GitHub's 60 req/hr IP limit.
 */

const REPO_OWNER = 'kienquyet1201';
const REPO_NAME = 'LMS-AI-RIKKEI';
const GITHUB_API_LATEST = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const GITHUB_HTML_LATEST = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;

let warmCache = {
  etag: '',
  payload: null,
  fetchedAt: 0
};

function jsonResponse(body, status = 200, cacheControl = 'public, max-age=30, s-maxage=60, stale-while-revalidate=180') {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS'
    }
  });
}

function buildFallbackReleasePayload(tag) {
  const cleanTag = String(tag || '').trim();
  const baseDownload = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/${encodeURIComponent(cleanTag)}`;
  return {
    tag_name: cleanTag,
    published_at: '',
    mandatory: true,
    body: 'Cải thiện hiệu năng, độ ổn định và trải nghiệm sử dụng.',
    assets: [
      {
        name: 'Rikkei-LMS-AI-Setup.msi',
        browser_download_url: `${baseDownload}/Rikkei-LMS-AI-Setup.msi`
      },
      {
        name: 'Rikkei-LMS-AI-Portable.exe',
        browser_download_url: `${baseDownload}/Rikkei-LMS-AI-Portable.exe`
      }
    ]
  };
}

async function fetchReleaseFromGitHub() {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Rikkei-LMS-AI-Portal/1.0'
  };
  if (warmCache.etag) {
    headers['If-None-Match'] = warmCache.etag;
  }

  try {
    const res = await fetch(GITHUB_API_LATEST, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000)
    });

    if (res.status === 304 && warmCache.payload) {
      warmCache.fetchedAt = Date.now();
      return warmCache.payload;
    }

    if (res.ok) {
      const data = await res.json();
      if (data?.tag_name && Array.isArray(data?.assets)) {
        const slimPayload = {
          tag_name: data.tag_name,
          published_at: data.published_at || '',
          mandatory: true,
          body: data.body || '',
          assets: data.assets.map((a) => ({
            name: a.name || '',
            browser_download_url: a.browser_download_url || '',
            size: a.size || 0
          }))
        };
        warmCache = {
          etag: res.headers.get('etag') || warmCache.etag,
          payload: slimPayload,
          fetchedAt: Date.now()
        };
        return slimPayload;
      }
    }
  } catch (_) {}

  // Fallback when GitHub REST API is rate-limited: follow redirect on /releases/latest HTML URL
  try {
    const htmlRes = await fetch(GITHUB_HTML_LATEST, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'Rikkei-LMS-AI-Portal/1.0' },
      signal: AbortSignal.timeout(8000)
    });
    const finalUrl = String(htmlRes.url || '');
    const m = finalUrl.match(/\/releases\/tag\/([^/?#]+)/i);
    if (m && m[1]) {
      const tag = decodeURIComponent(m[1]);
      if (warmCache.payload && warmCache.payload.tag_name === tag) {
        warmCache.fetchedAt = Date.now();
        return warmCache.payload;
      }
      const fallback = buildFallbackReleasePayload(tag);
      warmCache = {
        etag: '',
        payload: fallback,
        fetchedAt: Date.now()
      };
      return fallback;
    }
  } catch (_) {}

  if (warmCache.payload) {
    return warmCache.payload;
  }

  return null;
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS'
    }
  });
}

export async function GET(request) {
  const url = new URL(request.url);
  const now = Date.now();
  if (warmCache.payload && now - warmCache.fetchedAt < 30_000 && url.searchParams.get('fresh') !== '1') {
    return jsonResponse(warmCache.payload, 200);
  }

  const payload = await fetchReleaseFromGitHub();
  if (!payload) {
    return jsonResponse({ ok: false, error: 'Không thể lấy thông tin phiên bản mới nhất.' }, 502, 'no-store');
  }

  return jsonResponse(payload, 200);
}
