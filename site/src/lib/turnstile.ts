/** Server-side Cloudflare Turnstile check (developers.cloudflare.com/turnstile/get-started/server-side-validation/). */
export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** True when siteverify accepts the token. A missing or over-long token is rejected without a network call. */
export async function verifyTurnstile(token: unknown, secret: string | undefined, opts: { remoteip?: string } = {}): Promise<boolean> {
  if (!secret) throw new Error('TURNSTILE_SECRET is not set');
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const form = new URLSearchParams({ secret, response: token });
  if (opts.remoteip) form.set('remoteip', opts.remoteip);
  const res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body: form });
  if (!res.ok) return false;
  return ((await res.json()) as { success?: boolean }).success === true;
}
