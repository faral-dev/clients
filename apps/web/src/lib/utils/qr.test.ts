import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import decodeQR from '@paulmillr/qr/decode.js';
import { qrToMatrix, qrToSVG } from './qr.js';

// The TOTP enrolment QR used to be fetched from api.qrserver.com with the otpauth URI — which
// carries the shared secret — in the query string. These tests cover both halves of the fix:
// that the code we draw locally is the code a phone will actually scan, and that nothing in the
// app asks a third party to draw one again.

const OTPAUTH_URI = 'otpauth://totp/Faral:alice@faral.io?secret=JBSWY3DPEHPK3PXP&issuer=Faral';

/** Blow the matrix up into an RGB image the decoder can read. */
function toImage(matrix: boolean[][], scale = 4) {
	const width = matrix[0].length * scale;
	const height = matrix.length * scale;
	const data = new Uint8Array(width * height * 3);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const value = matrix[Math.floor(y / scale)][Math.floor(x / scale)] ? 0 : 255;
			const i = (y * width + x) * 3;
			data[i] = data[i + 1] = data[i + 2] = value;
		}
	}
	return { width, height, data };
}

describe('qr', () => {
	it('encodes an otpauth URI that decodes back to exactly the same string', () => {
		// The point of the whole exercise: what the user's phone reads is the secret we issued.
		const decoded = decodeQR(toImage(qrToMatrix(OTPAUTH_URI)));
		expect(decoded).toBe(OTPAUTH_URI);
	});

	it('survives a secret with URI-escaped characters in the label', () => {
		const uri =
			'otpauth://totp/Faral%20Mail:bob%2Btest@faral.io?secret=KRSXG5CTMVRXEZLU&issuer=Faral%20Mail';
		expect(decodeQR(toImage(qrToMatrix(uri)))).toBe(uri);
	});

	it('renders standalone SVG with no width or height, so CSS sizes it', () => {
		const svg = qrToSVG(OTPAUTH_URI);
		expect(svg.startsWith('<svg')).toBe(true);
		expect(svg).toContain('viewBox');
		expect(svg).not.toMatch(/<svg[^>]*\swidth=/);
		expect(svg).not.toMatch(/<svg[^>]*\sheight=/);
	});

	it('fetches nothing: the SVG references no external resource', () => {
		const svg = qrToSVG(OTPAUTH_URI);
		// `xmlns="http://www.w3.org/2000/svg"` is a namespace name, not a request, so the check
		// is for things a renderer would actually load.
		expect(svg).not.toContain('<image');
		expect(svg).not.toContain('xlink:href');
		expect(svg).not.toContain('src=');
		expect(svg).not.toContain('qrserver');
	});

	it('leaves the standard four-module quiet zone, and lets it be changed', () => {
		const withBorder = qrToMatrix(OTPAUTH_URI);
		const withoutBorder = qrToMatrix(OTPAUTH_URI, { border: 0 });
		// Scanners rely on the quiet zone; dropping it is a deliberate act, not a default.
		expect(withBorder.length).toBe(withoutBorder.length + 8);
	});

	it('is deterministic', () => {
		expect(qrToSVG(OTPAUTH_URI)).toBe(qrToSVG(OTPAUTH_URI));
	});

	it('refuses to encode nothing', () => {
		expect(() => qrToSVG('')).toThrow();
		expect(() => qrToMatrix('')).toThrow();
	});
});

describe('qr — no third-party QR rendering anywhere in the app', () => {
	// The unit tests above prove the local renderer works; this one stops the remote one coming
	// back. A QR code built from a URL sends whatever it encodes to whoever serves that URL.
	function sourceFiles(dir: string, out: string[] = []): string[] {
		for (const entry of readdirSync(dir)) {
			if (entry === 'node_modules' || entry === '.svelte-kit') continue;
			const path = join(dir, entry);
			if (statSync(path).isDirectory()) sourceFiles(path, out);
			else if (/\.(ts|js|svelte)$/.test(entry)) out.push(path);
		}
		return out;
	}

	it('never builds a QR code from a remote URL', () => {
		const offenders: string[] = [];
		for (const file of sourceFiles(new URL('../..', import.meta.url).pathname)) {
			if (file.endsWith('qr.test.ts')) continue;
			const source = readFileSync(file, 'utf8');
			if (/qrserver|create-qr-code|chart\.googleapis\.com/i.test(source)) {
				offenders.push(file);
			}
		}
		expect(offenders).toEqual([]);
	});
});
