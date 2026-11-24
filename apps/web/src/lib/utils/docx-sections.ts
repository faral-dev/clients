/** Word section geometry stays in twips (1/1440 inch), including through JSON saves. */
export interface SectionLayout {
	width: number;
	height: number;
	orientation: 'portrait' | 'landscape';
	margins: {
		top: number;
		bottom: number;
		left: number;
		right: number;
		header: number;
		footer: number;
		gutter: number;
	};
	columns: { count: number; space: number; equalWidth: boolean };
	breakType: string;
	/** Retain properties not yet exposed by the editor for DOCX export. */
	sectPr: string;
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const twipsToPx = (n: number) => n / 15;
export const defaultSection = (): SectionLayout => ({
	width: 12240,
	height: 15840,
	orientation: 'portrait',
	margins: {
		top: 1440,
		bottom: 1440,
		left: 1440,
		right: 1440,
		header: 720,
		footer: 720,
		gutter: 0
	},
	columns: { count: 1, space: 720, equalWidth: true },
	breakType: 'nextPage',
	sectPr: ''
});
export function parseSectionProperties(el: Element | null): SectionLayout {
	const result = defaultSection();
	if (!el) return result;
	const get = (tag: string) => Array.from(el.children).find((c) => c.localName === tag);
	const val = (e: Element | undefined, key: string) =>
		e?.getAttributeNS(W, key) ?? e?.getAttribute(`w:${key}`);
	const num = (e: Element | undefined, key: string, fallback: number) => {
		const raw = val(e, key);
		const n = raw == null ? NaN : Number(raw);
		return Number.isFinite(n) && n >= 0 ? n : fallback;
	};
	const size = get('pgSz');
	result.width = num(size, 'w', result.width) || result.width;
	result.height = num(size, 'h', result.height) || result.height;
	result.orientation = val(size, 'orient') === 'landscape' ? 'landscape' : 'portrait';
	const margins = get('pgMar');
	for (const key of Object.keys(result.margins) as (keyof SectionLayout['margins'])[]) {
		result.margins[key] = num(margins, key, result.margins[key]);
	}
	const cols = get('cols');
	result.columns = {
		count: Math.max(1, Math.floor(num(cols, 'num', 1))),
		space: num(cols, 'space', 720),
		equalWidth: !['0', 'false', 'off'].includes(val(cols, 'equalWidth') ?? '')
	};
	result.breakType = val(get('type'), 'val') ?? 'nextPage';
	result.sectPr = new XMLSerializer().serializeToString(el);
	return result;
}

/** sectPr on a paragraph closes the preceding section, including that paragraph. */
export function splitDocxSections(xml: string): { xml: string; layout: SectionLayout }[] {
	const doc = new DOMParser().parseFromString(xml, 'application/xml');
	const body = doc.getElementsByTagNameNS(W, 'body')[0];
	if (!body) return [];
	const result: { xml: string; layout: SectionLayout }[] = [];
	let blocks: Element[] = [];
	function finish(properties: Element | null) {
		const copy = doc.cloneNode(true) as Document;
		const target = copy.getElementsByTagNameNS(W, 'body')[0];
		target.replaceChildren(...blocks.map((b) => copy.importNode(b, true)));
		if (properties) target.appendChild(copy.importNode(properties, true));
		result.push({
			xml: new XMLSerializer().serializeToString(copy),
			layout: parseSectionProperties(properties)
		});
		blocks = [];
	}
	for (const block of Array.from(body.children)) {
		if (block.localName === 'sectPr') {
			finish(block);
			continue;
		}
		const cloned = block.cloneNode(true) as Element;
		blocks.push(cloned);
		const pPr =
			block.localName === 'p'
				? Array.from(cloned.children).find((c) => c.localName === 'pPr')
				: null;
		const section = pPr && Array.from(pPr.children).find((c) => c.localName === 'sectPr');
		if (section) {
			section.remove();
			finish(section);
		}
	}
	if (blocks.length || result.length === 0) finish(null);
	return result;
}

/** Exact OOXML properties, including unsupported ones; references require their package parts. */
export async function restoreSectionProperties(
	blob: Blob,
	layouts: SectionLayout[]
): Promise<Blob> {
	const { default: JSZip } = await import('jszip');
	const zip = await JSZip.loadAsync(new Uint8Array(await blob.arrayBuffer()));
	const xml = await zip.file('word/document.xml')!.async('string');
	const doc = new DOMParser().parseFromString(xml, 'application/xml');
	const sections = Array.from(doc.getElementsByTagNameNS(W, 'sectPr'));
	sections.forEach((section, i) => {
		const layout = layouts[i];
		if (!layout?.sectPr) return;
		const original = new DOMParser().parseFromString(
			layout.sectPr,
			'application/xml'
		).documentElement;
		const restored = doc.importNode(original, true);
		// Keep original child order and unknown attributes (for example pgSz/code and cols/sep).
		// Do not keep references to header/footer parts that this exporter does not recreate.
		for (const child of Array.from(restored.children)) {
			if (['headerReference', 'footerReference', 'sectPrChange'].includes(child.localName))
				child.remove();
		}
		const order = ['type', 'pgSz', 'pgMar', 'cols'];
		const schemaOrder = [
			'footnotePr',
			'endnotePr',
			'type',
			'pgSz',
			'pgMar',
			'paperSrc',
			'pgBorders',
			'lnNumType',
			'pgNumType',
			'cols',
			'formProt',
			'vAlign',
			'noEndnote',
			'titlePg',
			'textDirection',
			'bidi',
			'rtlGutter',
			'docGrid',
			'printerSettings'
		];
		for (const name of order) {
			const generated = Array.from(section.children).find((c) => c.localName === name);
			if (!generated) continue;
			const previous = Array.from(restored.children).find((c) => c.localName === name);
			if (previous) {
				for (const attribute of Array.from(generated.attributes)) {
					previous.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
				}
			} else {
				const next = Array.from(restored.children).find(
					(c) => schemaOrder.indexOf(c.localName) > schemaOrder.indexOf(name)
				);
				restored.insertBefore(doc.importNode(generated, true), next ?? null);
			}
		}
		section.replaceWith(restored);
	});
	zip.file('word/document.xml', new XMLSerializer().serializeToString(doc));
	return new Blob([await zip.generateAsync({ type: 'arraybuffer' })], { type: blob.type });
}

export function sectionExportOptions(
	layout: SectionLayout
): import('docx').ISectionPropertiesOptions {
	return {
		// docx's API accepts portrait dimensions and swaps them when writing landscape XML.
		page: {
			size: {
				width: layout.orientation === 'landscape' ? layout.height : layout.width,
				height: layout.orientation === 'landscape' ? layout.width : layout.height,
				orientation: layout.orientation
			},
			margin: layout.margins
		},
		column: {
			count: layout.columns.count,
			space: layout.columns.space,
			equalWidth: layout.columns.equalWidth
		},
		type: layout.breakType as import('docx').ISectionPropertiesOptions['type']
	};
}
