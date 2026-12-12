// Minimal CalDAV pass-through. Browsers can't call iCloud's CalDAV server directly (CORS),
// so the app sends each request here and this forwards it. Nothing is stored or logged.
//
// Only iCloud hosts are allowed, so this can't be used as an open proxy.
// For local testing, extra hosts can be allowed via CALDAV_EXTRA_HOSTS="localhost:5232".

const ALLOWED = [/^caldav\.icloud\.com$/, /^p\d+-caldav\.icloud\.com$/];
const METHODS = new Set(['PROPFIND', 'REPORT', 'GET', 'PUT', 'DELETE']);

function allowed(url) {
  const extra = (process.env.CALDAV_EXTRA_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (extra.includes(url.host)) return true;
  return url.protocol === 'https:' && ALLOWED.some((re) => re.test(url.hostname));
}

/**
 * @param {{ method: string, url: string, depth?: string, body?: string, contentType?: string,
 *           ifMatch?: string, ifNoneMatch?: string, user: string, password: string }} req
 */
export async function caldavProxy(req) {
  if (!METHODS.has(req.method)) return { status: 400, body: 'Method not allowed' };
  if (!req.user || !req.password) return { status: 400, body: 'Missing credentials' };
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return { status: 400, body: 'Bad URL' };
  }
  const headers = {
    Authorization: 'Basic ' + Buffer.from(`${req.user}:${req.password}`).toString('base64'),
    'User-Agent': 'LifeDashboard/1.0',
  };
  if (req.depth !== undefined) headers.Depth = req.depth;
  if (req.body) headers['Content-Type'] = req.contentType || 'application/xml; charset=utf-8';
  if (req.ifMatch) headers['If-Match'] = req.ifMatch;
  if (req.ifNoneMatch) headers['If-None-Match'] = req.ifNoneMatch;

  // Follow redirects ourselves so every hop is checked against the allowlist.
  for (let hop = 0; hop < 5; hop++) {
    if (!allowed(url)) return { status: 403, body: `Host not allowed: ${url.host}` };
    const res = await fetch(url, { method: req.method, headers, body: req.body || undefined, redirect: 'manual' });
    const loc = res.headers.get('location');
    if ([301, 302, 307, 308].includes(res.status) && loc) {
      url = new URL(loc, url);
      continue;
    }
    return { status: res.status, body: await res.text(), url: url.href, etag: res.headers.get('etag') || undefined };
  }
  return { status: 508, body: 'Too many redirects' };
}
