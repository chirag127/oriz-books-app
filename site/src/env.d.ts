/// <reference types="astro/client" />
// Build-time public values. Empty means the feature is off (no Firebase sign-in, no Turnstile script).
interface ImportMetaEnv {
  readonly PUBLIC_FIREBASE_API_KEY?: string;
  readonly PUBLIC_FIREBASE_AUTH_DOMAIN?: string;
  readonly PUBLIC_FIREBASE_PROJECT_ID?: string;
  readonly PUBLIC_FIREBASE_APP_ID?: string;
  readonly PUBLIC_TURNSTILE_SITE_KEY?: string;
}
