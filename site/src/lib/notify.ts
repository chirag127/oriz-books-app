// Own `notify` interface (okf/rules/adapters.md): app code calls `send`; drivers come from env, tried in order.
export type NotifyResult = 'sent' | 'skipped' | 'failed';

export interface NotifyDriver { name: string; send(text: string): Promise<void> }
export interface Notifier { send(text: string): Promise<NotifyResult> }

export interface NotifyEnv { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHAT_ID?: string }
export interface NotifyDeps { fetcher: typeof fetch; log: (msg: string) => void }

export const TELEGRAM_API = 'https://api.telegram.org';
/** sendMessage text is 1-4096 characters (core.telegram.org/bots/api#sendmessage). */
export const TELEGRAM_MAX = 4096;

/** Telegram Bot API driver. Errors never carry the token. */
export function telegramDriver(token: string, chatId: string, fetcher: typeof fetch): NotifyDriver {
  const hide = (s: string) => s.split(token).join('***');
  return {
    name: 'telegram',
    async send(text) {
      let res: Response;
      try {
        res = await fetcher(`${TELEGRAM_API}/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: text.slice(0, TELEGRAM_MAX) }),
        });
      } catch (e) {
        throw new Error(hide(`telegram request failed: ${(e as Error).message}`));
      }
      const j = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
      if (!res.ok || !j?.ok) throw new Error(hide(`telegram HTTP ${res.status}: ${j?.description ?? 'no description'}`));
    },
  };
}

/** Ordered fallback: the first driver that sends wins. No drivers means skip and log. */
export function createNotifier(drivers: NotifyDriver[], log: (msg: string) => void): Notifier {
  return {
    async send(text) {
      if (!drivers.length) { log('notify: skipped, no driver set (TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is unset)'); return 'skipped'; }
      for (const d of drivers) {
        try { await d.send(text); return 'sent'; } catch (e) { log(`notify: ${(e as Error).message}`); }
      }
      return 'failed';
    },
  };
}

export function notifierFromEnv(env: NotifyEnv, deps: NotifyDeps): Notifier {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chat = env.TELEGRAM_CHAT_ID?.trim();
  const drivers = token && chat ? [telegramDriver(token, chat, deps.fetcher)] : [];
  return createNotifier(drivers, deps.log);
}
