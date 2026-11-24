/** Generate a unique map key like "e1", "e2", ... */
export function nextMapKey(prefix: string, existing: Record<string, unknown>): string {
	const keys = Object.keys(existing);
	let i = keys.length + 1;
	while (`${prefix}${i}` in existing) i++;
	return `${prefix}${i}`;
}

/** Resize an image file to fit within maxW x maxH, returning a JPEG Blob. */
export function resizeImage(file: File, maxW: number, maxH: number): Promise<Blob> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		const src = URL.createObjectURL(file);
		img.onload = () => {
			URL.revokeObjectURL(src);
			let { width, height } = img;
			if (width > maxW || height > maxH) {
				const ratio = Math.min(maxW / width, maxH / height);
				width = Math.round(width * ratio);
				height = Math.round(height * ratio);
			}
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			const ctx = canvas.getContext('2d')!;
			ctx.drawImage(img, 0, 0, width, height);
			canvas.toBlob(
				(blob) => {
					if (blob) resolve(blob);
					else reject(new Error('Failed to create blob'));
				},
				'image/jpeg',
				0.85
			);
		};
		img.onerror = () => {
			URL.revokeObjectURL(src);
			reject(new Error('Failed to load image'));
		};
		img.src = src;
	});
}

// Context/kind constants for JSContact fields
export const EMAIL_CONTEXTS = ['work', 'private'] as const;
export const PHONE_CONTEXTS = ['work', 'private'] as const;
export const ADDRESS_CONTEXTS = ['work', 'private', 'billing'] as const;

export const RELATION_TYPES = [
	'friend',
	'colleague',
	'parent',
	'child',
	'sibling',
	'spouse',
	'assistant',
	'manager',
	'agent',
	'emergency'
] as const;

export const ANNIVERSARY_KINDS = ['birth', 'death', 'wedding'] as const;

export const ONLINE_SERVICES = [
	'Discord',
	'GitHub',
	'LinkedIn',
	'Mastodon',
	'Matrix',
	'Signal',
	'Skype',
	'Slack',
	'Telegram',
	'WhatsApp',
	'X'
] as const;

// The values above are what is stored in a contact (JSContact). The page shows a translated
// name for them. ONLINE_SERVICES are product names and are shown as they are.
const CHOICE_VALUES = {
	context: ADDRESS_CONTEXTS,
	relation: RELATION_TYPES,
	anniversary: ANNIVERSARY_KINDS
} as const;

export type ContactChoiceKind = keyof typeof CHOICE_VALUES;

/**
 * The name to show for a stored context, relation type or anniversary kind. `translate` gets the
 * catalog key `contacts.<kind>.<value>`. A value that is not one of ours (an imported contact can
 * hold any text) is shown as it is stored.
 */
export function contactChoiceLabel<Key extends string>(
	kind: ContactChoiceKind,
	value: string,
	translate: (key: Key) => string
): string {
	if (!(CHOICE_VALUES[kind] as readonly string[]).includes(value)) return value;
	return translate(`contacts.${kind}.${value}` as Key);
}
