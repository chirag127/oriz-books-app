/** Verify a Firebase Auth ID token (RS256) with WebCrypto against Google's securetoken keys. No SDK, runs anywhere `fetch` runs. */
export const SECURETOKEN_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export interface FirebaseClaims {
  iss: string; aud: string; sub: string; iat: number; exp: number;
  auth_time?: number; email?: string; email_verified?: boolean;
}
type Jwk = JsonWebKey & { kid?: string };
const ALG = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
/** Clock skew allowed for iat and auth_time, in seconds. exp gets none. */
const SKEW = 60;

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
const b64urlJson = <T>(s: string): T => JSON.parse(new TextDecoder().decode(b64urlBytes(s))) as T;

let cache: { at: number; ttl: number; keys: Map<string, CryptoKey> } | null = null;
export function clearFirebaseKeyCache() { cache = null; }

/** Google's keys, cached for the max-age it sends (at most a day). An unknown kid refetches at most once a minute. */
async function googleKeys(force: boolean): Promise<Map<string, CryptoKey>> {
  const now = Date.now();
  if (cache && now - cache.at < (force ? 60_000 : cache.ttl)) return cache.keys;
  const res = await fetch(SECURETOKEN_JWKS_URL);
  if (!res.ok) throw new Error(`Google keys HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = new Map<string, CryptoKey>();
  for (const k of body.keys ?? []) {
    if (k.kty !== 'RSA' || !k.kid || !k.n || !k.e) continue;
    keys.set(k.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true }, ALG, false, ['verify']));
  }
  const age = /max-age=(\d+)/i.exec(res.headers.get('cache-control') ?? '');
  cache = { at: now, ttl: Math.min(age ? Number(age[1]) * 1000 : 3_600_000, 86_400_000), keys };
  return keys;
}

/** Returns the token claims or throws an Error whose message says why. */
export async function verifyFirebaseIdToken(token: string | null | undefined, projectId: string, nowSec = Math.floor(Date.now() / 1000)): Promise<FirebaseClaims> {
  if (!projectId) throw new Error('FIREBASE_PROJECT_ID is not set');
  if (!token) throw new Error('missing token');
  const parts = token.split('.');
  if (token.length > 4096 || parts.length !== 3) throw new Error('malformed token');
  const [h, p, s] = parts as [string, string, string];
  let header: { alg?: string; kid?: string };
  let claims: FirebaseClaims;
  let sig: Uint8Array<ArrayBuffer>;
  try { header = b64urlJson(h); claims = b64urlJson(p); sig = b64urlBytes(s); } catch { throw new Error('malformed token'); }
  if (!header || typeof header !== 'object' || !claims || typeof claims !== 'object') throw new Error('malformed token');
  if (header.alg !== 'RS256') throw new Error('bad alg');
  if (typeof header.kid !== 'string' || !header.kid) throw new Error('malformed token');
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('bad issuer');
  if (claims.aud !== projectId) throw new Error('bad audience');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128) throw new Error('bad subject');
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) throw new Error('expired');
  if (typeof claims.iat !== 'number' || claims.iat > nowSec + SKEW) throw new Error('issued in the future');
  if (typeof claims.auth_time === 'number' && claims.auth_time > nowSec + SKEW) throw new Error('issued in the future');
  let key = (await googleKeys(false)).get(header.kid);
  if (!key) key = (await googleKeys(true)).get(header.kid);
  if (!key) throw new Error('unknown key');
  if (!(await crypto.subtle.verify(ALG.name, key, sig, new TextEncoder().encode(`${h}.${p}`)))) throw new Error('bad signature');
  return claims;
}

/** True only for the configured owner. Email must be verified. Both set means both must match. Nothing set means nobody. */
export function isOwner(claims: Pick<FirebaseClaims, 'sub' | 'email' | 'email_verified'>, owner: { email?: string; uid?: string }): boolean {
  const email = owner.email?.trim().toLowerCase();
  const uid = owner.uid?.trim();
  if (!email && !uid) return false;
  if (uid && claims.sub !== uid) return false;
  if (email && !(claims.email_verified === true && claims.email?.toLowerCase() === email)) return false;
  return true;
}
