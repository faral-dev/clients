import { translate as faralTranslate } from '@faral/i18n';
/**
 * Whether a typed link may go into a message: http(s) or mailto only, so a `javascript:` or
 * `data:` link can't be planted in a chat message. Empty is allowed and means "remove the link".
 * Returns a message saying what is wrong, or null.
 */
export function validateLink(value: string): string | null {
	const v = value.trim();
	if (!v) return null;
	if (!/^(https?:\/\/\S+|mailto:\S+)$/i.test(v)) {
		return faralTranslate('helper.7f400774ee8f55ab');
	}
	return null;
}
