import { derived, get, writable } from 'svelte/store';
import { IntlMessageFormat } from 'intl-messageformat';
import en from './catalogs/en.json';
import nl from './catalogs/nl-NL.json';
import de from './catalogs/de-DE.json';
import fr from './catalogs/fr-FR.json';
import es from './catalogs/es-ES.json';
import pt from './catalogs/pt-PT.json';

export const languages = [
  { value: 'en', label: 'English' },
  { value: 'nl-NL', label: 'Nederlands' },
  { value: 'de-DE', label: 'Deutsch' },
  { value: 'fr-FR', label: 'Français' },
  { value: 'es-ES', label: 'Español' },
  { value: 'pt-PT', label: 'Português (Portugal)' }
] as const;
export type Locale = (typeof languages)[number]['value'];
export type MessageId = keyof typeof en;
export type Values = Record<string, string | number | boolean | Date>;
export const storageKey = 'faral-language';
const catalogs: Record<Locale, Record<string, string>> = { en, 'nl-NL': nl, 'de-DE': de, 'fr-FR': fr, 'es-ES': es, 'pt-PT': pt };
const current = writable<Locale>('en');
export const locale = { subscribe: current.subscribe };
export const persistenceFailed = writable(false);
export function supported(value: unknown): value is Locale {
  return languages.some((language) => language.value === value);
}
export function resolveLocale(value: unknown): Locale { return supported(value) ? value : 'en'; }
export function getLocale(): Locale { return get(current); }
const formats = new Map<string, IntlMessageFormat>();
export function formatMessage(language: Locale, id: MessageId, values?: Values): string {
  const text = catalogs[language]?.[id] ?? en[id];
  if (!values) return text;
  const key = `${language}:${id}`;
  let formatter = formats.get(key);
  if (!formatter) {
    formatter = new IntlMessageFormat(text, language, undefined, { ignoreTag: true });
    formats.set(key, formatter);
  }
  return String(formatter.format(values));
}
export const t = derived(current, (language) => (id: MessageId, values?: Values) => formatMessage(language, id, values));
export function translate(id: MessageId, values?: Values): string { return get(t)(id, values); }
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}
/** HTML structure belongs to reviewed catalogs; every runtime parameter is escaped. */
export function translateHtml(id: Extract<MessageId, `html.${string}`>, values: Record<string, string | number>): string {
  return translate(id, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, escapeHtml(String(value))])));
}
export function setLocale(value: unknown): void {
  const language = resolveLocale(value);
  current.set(language);
  persistenceFailed.set(false);
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(storageKey, language); }
  catch { persistenceFailed.set(true); }
}
/** Called by each app root. No browser/OS negotiation: new installs always use English. */
export function startLanguage(): () => void {
  if (typeof window === 'undefined') return () => {};
  try { current.set(resolveLocale(window.localStorage.getItem(storageKey))); }
  catch { current.set('en'); }
  const unsubscribe = current.subscribe((value) => {
    document.documentElement.lang = value;
    document.documentElement.dir = 'ltr';
  });
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea === window.localStorage && (event.key === storageKey || event.key === null)) {
      current.set(resolveLocale(event.newValue));
    }
  };
  window.addEventListener('storage', onStorage);
  return () => { unsubscribe(); window.removeEventListener('storage', onStorage); };
}
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(getLocale(), options).format(value);
}

/** Display only: never replace server names/IDs or infer a role from a user's folder name. */
export function formatMailboxName(language: Locale, mailbox: { name: string; role?: string | null }): string {
  const role = mailbox.role?.trim().toLowerCase();
  const keys: Record<string, MessageId> = {
    inbox: 'mailbox.inbox', drafts: 'mailbox.drafts', sent: 'mailbox.sent',
    junk: 'mailbox.junk', trash: 'mailbox.trash', archive: 'mailbox.archive'
  };
  return role && Object.hasOwn(keys, role) ? formatMessage(language, keys[role]) : mailbox.name;
}
export const mailboxLabel = derived(current, language => (mailbox: { name: string; role?: string | null }) => formatMailboxName(language, mailbox));
