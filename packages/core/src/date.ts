import { getLocale, formatMessage, type Locale } from '@faral/i18n';
export function formatDate(dateStr: string, language: Locale = getLocale()): string {
	const date = new Date(dateStr);
	const now = new Date();
	const diff = now.getTime() - date.getTime();
	const days = Math.floor(diff / (1000 * 60 * 60 * 24));

	if (days === 0) {
		return date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
	}
	if (days === 1) {
		return formatMessage(language, 'date.yesterday');
	}
	if (days < 7) {
		return date.toLocaleDateString(language, { weekday: 'short' });
	}
	if (date.getFullYear() === now.getFullYear()) {
		return date.toLocaleDateString(language, { month: 'short', day: 'numeric' });
	}
	return date.toLocaleDateString(language, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatFullDate(dateStr: string, language: Locale = getLocale()): string {
	const date = new Date(dateStr);
	return date.toLocaleDateString(language, {
		weekday: 'long',
		year: 'numeric',
		month: 'long',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});
}

export function formatRelativeDate(dateStr: string, language: Locale = getLocale()): string {
	const date = new Date(dateStr);
	const now = new Date();
	const diffMs = now.getTime() - date.getTime();
	const diffSec = Math.floor(diffMs / 1000);
	const diffMin = Math.floor(diffSec / 60);
	const diffHr = Math.floor(diffMin / 60);
	const diffDays = Math.floor(diffHr / 24);

	if (diffSec < 60) return formatMessage(language, 'date.justNow');
	if (diffMin < 60) return formatMessage(language, 'date.minutesAgo', { count: diffMin });
	if (diffHr < 24) return formatMessage(language, 'date.hoursAgo', { count: diffHr });
	if (diffDays === 1) {
		return formatMessage(language, 'date.yesterdayAt', {
			time: date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
		});
	}
	if (diffDays < 7) {
		return formatMessage(language, 'date.weekdayAt', {
			day: date.toLocaleDateString(language, { weekday: 'long' }),
			time: date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
		});
	}
	return formatFullDate(dateStr, language);
}
