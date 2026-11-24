/**
 * The plain-text form of a signature's HTML: the text a plain-text message carries below
 * the "-- " separator, and the text saved beside a signature made from a template.
 *
 * Tags are dropped and the two entities the signature templates write (`&middot;`, `&amp;`)
 * are decoded. Any other entity stays as written.
 */
export function signatureText(html: string): string {
	return html
		.replace(/<[^>]+>/g, '')
		.replace(/&middot;/g, '·')
		.replace(/&amp;/g, '&')
		.trim();
}
