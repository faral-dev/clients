import { translate as faralTranslate } from '@faral/i18n';
/**
 * Display formatting for the message viewer and the compose panel: sender names, address
 * lists, attachment sizes and attachment download URLs.
 */

export type Address = { name: string; email: string };

/**
 * The sender's name for the message header: the name, or, when there is none (or it is just
 * the address), the address's local part with a capital. "Unknown" without a sender.
 */
export function displayName(from: Address[] | undefined): string {
	if (!from || from.length === 0) return faralTranslate('helper.ae9d96be8f1a2bbc');
	const sender = from[0];
	if (sender.name && sender.name !== sender.email) return sender.name;
	if (sender.email) {
		const local = sender.email.split('@')[0];
		return local.charAt(0).toUpperCase() + local.slice(1);
	}
	return faralTranslate('helper.ae9d96be8f1a2bbc');
}

/** The first sender's address, or ''. */
export function senderEmailStr(from: Address[] | undefined): string {
	if (!from || from.length === 0) return '';
	return from[0].email;
}

/** Every address in full: "Name <email>" or the bare address, comma-separated. */
export function formatAddresses(addresses: Address[] | undefined): string {
	if (!addresses || addresses.length === 0) return '';
	return addresses.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ');
}

/** Every address briefly: the name, or the address when there is no name. */
export function formatAddressShort(addresses: Address[] | undefined): string {
	if (!addresses || addresses.length === 0) return '';
	return addresses.map((a) => a.name || a.email).join(', ');
}

/**
 * An attachment's size in the message viewer: bytes, then KB and MB with one decimal.
 * A zero size shows nothing.
 */
export function formatFileSize(bytes: number): string {
	if (bytes === 0) return '';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * An attachment's size in the compose panel: bytes, then KB up to TB, with one decimal below
 * ten and none from ten up. A negative or non-finite size shows as "0 B".
 */
export function formatBytes(size: number): string {
	if (!Number.isFinite(size) || size < 0) return '0 B';
	if (size < 1024) return `${size} B`;
	const units = ['KB', 'MB', 'GB', 'TB'];
	let value = size / 1024;
	let unit = units[0];
	for (let i = 1; i < units.length && value >= 1024; i += 1) {
		value /= 1024;
		unit = units[i];
	}
	return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

/** The API path that serves an attachment by blob id under its file name. */
export function downloadUrl(blobId: string, name: string): string {
	return `/api/emails/attachments/download/${encodeURIComponent(blobId)}/${encodeURIComponent(name)}`;
}
