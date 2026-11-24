export { formatDate, formatFullDate, formatRelativeDate } from '@faral/core/date';

/**
 * A positive span in milliseconds as an ISO 8601 duration of hours and minutes, as JSCalendar
 * stores it: 90 minutes is PT1H30M. A span shorter than a minute is PT0M, never the invalid "PT".
 */
export function isoDurationFromMs(ms: number): string {
	const hours = Math.floor(ms / 3_600_000);
	const mins = Math.floor((ms % 3_600_000) / 60_000);
	if (hours <= 0 && mins <= 0) return 'PT0M';
	return `PT${hours > 0 ? `${hours}H` : ''}${mins > 0 ? `${mins}M` : ''}`;
}
