// Browser side of the owner sign-in. Firebase loads only when a page calls into it (sign-in, and shelf pages after a past sign-in).
import { firebaseConfigFromEnv, getIdToken, initAuth } from '@chirag127/auth';

const env = import.meta.env;

/** Null when the build has no PUBLIC_FIREBASE_* values: sign-in is then shown as not set up. */
export const firebaseConfig = firebaseConfigFromEnv({
  PUBLIC_FIREBASE_API_KEY: env.PUBLIC_FIREBASE_API_KEY,
  PUBLIC_FIREBASE_AUTH_DOMAIN: env.PUBLIC_FIREBASE_AUTH_DOMAIN,
  PUBLIC_FIREBASE_PROJECT_ID: env.PUBLIC_FIREBASE_PROJECT_ID,
  PUBLIC_FIREBASE_APP_ID: env.PUBLIC_FIREBASE_APP_ID,
});
if (firebaseConfig) initAuth(firebaseConfig);

/** `Authorization: Bearer <Firebase ID token>` for the private API, or nothing when signed out. */
export async function authHeaders(): Promise<Record<string, string>> {
  const token = await getIdToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}
