/** Verify a Cloudflare Access JWT (Cf-Access-Jwt-Assertion) with WebCrypto, RS256, against the team JWKS. */
export interface AccessConfig { teamDomain: string; aud: string }
export interface AccessClaims { aud: string | string[]; iss: string; exp: number; nbf?: number; email?: string; sub?: string }
type Jwk = JsonWebKey & { kid?: string };

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function b64urlJson<T>(s: string): T { return JSON.parse(new TextDecoder().decode(b64urlBytes(s))) as T; }

let cache: { url: string; at: number; keys: Jwk[] } | null = null;
export function clearJwksCache() { cache = null; }

async function getKeys(teamDomain: string, fetcher: typeof fetch): Promise<Jwk[]> {
  const url = `${teamDomain.replace(/\/$/, '')}/cdn-cgi/access/certs`;
  if (cache && cache.url === url && Date.now() - cache.at < 10 * 60_000) return cache.keys;
  const res = await fetcher(url);
  if (!res.ok) throw new Error(`JWKS HTTP ${res.status}`);
  const keys = ((await res.json()) as { keys: Jwk[] }).keys;
  cache = { url, at: Date.now(), keys };
  return keys;
}

export async function verifyAccessJwt(token: string | null, cfg: AccessConfig, fetcher: typeof fetch = fetch, nowSec = Math.floor(Date.now() / 1000)): Promise<AccessClaims> {
  if (!token) throw new Error('missing token');
  if (!cfg.aud || !cfg.teamDomain || cfg.teamDomain.includes('YOUR-TEAM')) throw new Error('Access is not configured');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const [h, p, sig] = parts as [string, string, string];
  const header = b64urlJson<{ alg: string; kid?: string }>(h);
  if (header.alg !== 'RS256') throw new Error('bad alg');
  const keys = await getKeys(cfg.teamDomain, fetcher);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('unknown key');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('bad signature');
  const claims = b64urlJson<AccessClaims>(p);
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(cfg.aud)) throw new Error('bad audience');
  if (claims.iss !== cfg.teamDomain.replace(/\/$/, '')) throw new Error('bad issuer');
  if (typeof claims.exp !== 'number' || claims.exp < nowSec) throw new Error('expired');
  if (claims.nbf && claims.nbf > nowSec + 60) throw new Error('not yet valid');
  return claims;
}
