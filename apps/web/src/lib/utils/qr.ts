import encodeQR from '@paulmillr/qr';

/**
 * QR codes, rendered on the device.
 *
 * This exists because the TOTP enrolment QR used to be fetched from a third-party QR service,
 * with the otpauth URI — which contains the shared secret — in the query string. That handed a
 * second factor to someone else, and to anyone who could read their logs, on every enrolment.
 *
 * Nothing here touches the network: the matrix is computed locally and drawn as inline SVG.
 * Keep it that way. A QR code of a secret must never be built from a URL.
 */

/** Error correction level. 'M' survives the usual phone-camera-at-an-angle. */
type ErrorCorrection = 'low' | 'medium' | 'quartile' | 'high';

export interface QrOptions {
	/** Quiet-zone width in modules. The spec asks for 4; scanners rely on it. */
	border?: number;
	ecc?: ErrorCorrection;
}

/**
 * Render `text` as a standalone SVG document.
 *
 * The SVG carries no width or height, only a viewBox, so the caller sizes it with CSS and it
 * stays crisp at any scale. Colours are literal black on white rather than theme tokens: a
 * scanner needs the contrast, and an inverted QR code in dark mode does not reliably scan.
 */
export function qrToSVG(text: string, options: QrOptions = {}): string {
	if (!text) throw new Error('qrToSVG: nothing to encode');
	return encodeQR(text, 'svg', {
		border: options.border ?? 4,
		ecc: options.ecc ?? 'medium'
	});
}

/**
 * The QR matrix itself: `true` is a dark module.
 *
 * Exposed for tests and for any caller that wants to draw it some other way.
 */
export function qrToMatrix(text: string, options: QrOptions = {}): boolean[][] {
	if (!text) throw new Error('qrToMatrix: nothing to encode');
	return encodeQR(text, 'raw', {
		border: options.border ?? 4,
		ecc: options.ecc ?? 'medium'
	});
}
