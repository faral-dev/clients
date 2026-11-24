import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMessage, languages, type MessageId } from '@faral/i18n';
import {
	ADDRESS_CONTEXTS,
	ANNIVERSARY_KINDS,
	EMAIL_CONTEXTS,
	PHONE_CONTEXTS,
	RELATION_TYPES,
	contactChoiceLabel,
	nextMapKey,
	resizeImage
} from './contact-helpers.js';
import { COUNTRIES } from './countries.js';

describe('nextMapKey', () => {
	it('numbers keys from 1', () => {
		expect(nextMapKey('e', {})).toBe('e1');
		expect(nextMapKey('e', { e1: {} })).toBe('e2');
	});

	// A form that removed e1 and still holds e2 must not hand out e2 again and overwrite it.
	it('never reuses a key that is still present', () => {
		expect(nextMapKey('e', { e2: {} })).toBe('e3');
		expect(nextMapKey('p', { p1: {}, p3: {} })).toBe('p4');
	});

	it('keeps prefixes apart', () => {
		expect(nextMapKey('an', { a1: {}, a2: {} })).toBe('an3');
	});
});

// The image pipeline is the browser's; these fakes stand in for it so the sizing rules can be
// checked: a contact photo is scaled down to fit, never up, and keeps its proportions.
describe('resizeImage', () => {
	let drawn: { w: number; h: number } | null;
	let canvas: {
		width: number;
		height: number;
		getContext: () => unknown;
		toBlob: (cb: (b: Blob | null) => void, type: string, q: number) => void;
	};
	let toBlobArgs: { type: string; quality: number } | null;
	let blobOut: Blob | null;
	let natural: { width: number; height: number };
	let loadFails: boolean;
	const revoked: string[] = [];

	class FakeImage {
		width = 0;
		height = 0;
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		set src(_: string) {
			queueMicrotask(() => {
				if (loadFails) return this.onerror?.();
				this.width = natural.width;
				this.height = natural.height;
				this.onload?.();
			});
		}
	}

	beforeEach(() => {
		drawn = null;
		toBlobArgs = null;
		blobOut = new Blob(['jpeg'], { type: 'image/jpeg' });
		loadFails = false;
		revoked.length = 0;
		canvas = {
			width: 0,
			height: 0,
			getContext: () => ({
				drawImage: (_img: unknown, _x: number, _y: number, w: number, h: number) => {
					drawn = { w, h };
				}
			}),
			toBlob: (cb, type, quality) => {
				toBlobArgs = { type, quality };
				cb(blobOut);
			}
		};
		vi.stubGlobal('Image', FakeImage);
		vi.stubGlobal('document', {
			createElement: (tag: string) => (tag === 'canvas' ? canvas : null)
		});
		vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
		vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => void revoked.push(u));
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const file = new File([new Uint8Array([1])], 'me.png', { type: 'image/png' });

	it('scales a large photo down to fit, keeping its proportions', async () => {
		natural = { width: 2000, height: 1000 };

		const blob = await resizeImage(file, 500, 500);

		expect(blob).toBe(blobOut);
		expect([canvas.width, canvas.height]).toEqual([500, 250]);
		expect(drawn).toEqual({ w: 500, h: 250 });
		expect(toBlobArgs).toEqual({ type: 'image/jpeg', quality: 0.85 });
	});

	it('fits a tall photo by its height', async () => {
		natural = { width: 600, height: 1200 };
		await resizeImage(file, 500, 500);
		expect([canvas.width, canvas.height]).toEqual([250, 500]);
	});

	it('never scales a small photo up', async () => {
		natural = { width: 120, height: 80 };
		await resizeImage(file, 500, 500);
		expect([canvas.width, canvas.height]).toEqual([120, 80]);
	});

	it('releases the temporary object URL once the image has loaded', async () => {
		natural = { width: 10, height: 10 };
		await resizeImage(file, 500, 500);
		expect(revoked).toEqual(['blob:photo']);
	});

	it('rejects a file the browser cannot read as an image, and releases its URL', async () => {
		loadFails = true;
		await expect(resizeImage(file, 500, 500)).rejects.toThrow('Failed to load image');
		expect(revoked).toEqual(['blob:photo']);
	});

	it('rejects when the browser cannot encode the result', async () => {
		natural = { width: 10, height: 10 };
		blobOut = null;
		await expect(resizeImage(file, 500, 500)).rejects.toThrow('Failed to create blob');
	});
});

// The address form offers these in a dropdown whose value is the country name.
describe('country list', () => {
	it('has one entry per code and per name', () => {
		expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(COUNTRIES.length);
		expect(new Set(COUNTRIES.map((c) => c.name)).size).toBe(COUNTRIES.length);
	});

	it('uses ISO alpha-2 codes, international dial codes, and the flag for the code', () => {
		for (const c of COUNTRIES) {
			expect(c.code).toMatch(/^[A-Z]{2}$/);
			expect(c.dialCode).toMatch(/^\+\d{1,3}$/);
			const flag = [...c.code]
				.map((ch) => String.fromCodePoint(0x1f1e6 + ch.charCodeAt(0) - 65))
				.join('');
			expect(c.flag, c.code).toBe(flag);
		}
	});
});

// A contact stores "work", "birth", "sibling". The page shows a name in the chosen language.
describe('contactChoiceLabel', () => {
	const kinds = {
		context: [...EMAIL_CONTEXTS, ...PHONE_CONTEXTS, ...ADDRESS_CONTEXTS],
		relation: RELATION_TYPES,
		anniversary: ANNIVERSARY_KINDS
	} as const;
	const inLanguage = (locale: (typeof languages)[number]['value']) => (key: MessageId) =>
		formatMessage(locale, key);

	it('asks for the catalog key of the kind and the value', () => {
		const asked: string[] = [];
		const label = contactChoiceLabel(
			'relation',
			'sibling',
			(key: string) => (asked.push(key), 'Broer of zus')
		);
		expect(asked).toEqual(['contacts.relation.sibling']);
		expect(label).toBe('Broer of zus');
	});

	it('has a name for every value the form offers, in every language', () => {
		for (const { value: locale } of languages) {
			for (const [kind, values] of Object.entries(kinds)) {
				for (const value of values) {
					const label = contactChoiceLabel(kind as keyof typeof kinds, value, inLanguage(locale));
					expect(label, `${locale} ${kind} ${value}`).not.toBe('');
					// A missing key comes back as the key itself.
					expect(label, `${locale} ${kind} ${value}`).not.toContain('contacts.');
				}
			}
		}
	});

	it('shows the name in the chosen language, not the stored value', () => {
		expect(contactChoiceLabel('context', 'work', inLanguage('en'))).toBe('Work');
		expect(contactChoiceLabel('context', 'work', inLanguage('nl-NL'))).toBe('Werk');
		expect(contactChoiceLabel('anniversary', 'birth', inLanguage('de-DE'))).toBe('Geburtstag');
		expect(contactChoiceLabel('relation', 'emergency', inLanguage('fr-FR'))).toBe(
			'Contact d’urgence'
		);
		expect(contactChoiceLabel('context', 'billing', inLanguage('es-ES'))).toBe('Facturación');
		expect(contactChoiceLabel('anniversary', 'wedding', inLanguage('pt-PT'))).toBe(
			'Aniversário de casamento'
		);
	});

	it('shows a value that is not one of ours as it is stored', () => {
		const translate = vi.fn((key: string) => key);
		// An imported contact can hold any text. A value of another kind is not ours here either.
		expect(contactChoiceLabel('context', 'Holiday home', translate)).toBe('Holiday home');
		expect(contactChoiceLabel('context', 'birth', translate)).toBe('birth');
		expect(contactChoiceLabel('relation', '', translate)).toBe('');
		expect(translate).not.toHaveBeenCalled();
	});
});
