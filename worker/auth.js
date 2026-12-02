// Who is calling? Cloudflare Access signs people in (emailed one-time code) and attaches a signed
// token to every request it lets through. We verify that token ourselves, so a request that
// somehow reaches the Worker without going through Access gets nothing.

export class HttpError extends Error {
  constructor(status, message, code = String(status)) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const parse = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

let keys = { at: 0, byId: new Map() };

async function signingKey(team, kid) {
  if (!keys.byId.has(kid) || Date.now() - keys.at > 6 * 3600_000) {
    const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
    if (!res.ok) throw new HttpError(503, 'Could not check the sign-in. Try again in a moment.');
    const byId = new Map();
    for (const jwk of (await res.json()).keys ?? []) {
      byId.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    keys = { at: Date.now(), byId };
  }
  return keys.byId.get(kid);
}

/** The signed-in person's email (lowercase), or a 401. */
export async function identify(request, env) {
  // Local development only (`wrangler dev` with DEV_USER in .dev.vars). Never set this in production.
  if (env.DEV_USER) return (request.headers.get('x-dev-user') ?? env.DEV_USER).toLowerCase();

  const unauthorized = () => new HttpError(401, 'Please sign in.', 'signed_out');
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) throw new HttpError(503, "Sign-in isn't set up yet.", 'no_access');
  const token = request.headers.get('cf-access-jwt-assertion')
    ?? /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1];
  if (!token) throw unauthorized();

  let header, claims;
  const [h, p, s] = token.split('.');
  try { header = parse(h); claims = parse(p); } catch { throw unauthorized(); }
  if (header.alg !== 'RS256') throw unauthorized();
  const key = await signingKey(env.ACCESS_TEAM_DOMAIN, header.kid);
  if (!key) throw unauthorized();
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
  const aud = [claims.aud].flat();
  if (!valid || !aud.includes(env.ACCESS_AUD) || claims.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`
    || !(claims.exp > Date.now() / 1000) || typeof claims.email !== 'string') throw unauthorized();
  return claims.email.toLowerCase();
}
