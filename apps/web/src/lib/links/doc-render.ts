/**
 * A read-only rendering of a document's TipTap JSON for the public link viewer, without the editor.
 * Every text and attribute is escaped here; only the tags below are produced, links only to
 * http(s) and mailto, and images only from the object URLs the viewer made for the document's own
 * encrypted images, so nothing on the page loads from anywhere else. A node type it doesn't know
 * renders its children.
 */

type Mark = { type: string; attrs?: Record<string, unknown> };
export type DocNode = {
	type?: string;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: Mark[];
	content?: DocNode[];
};

/** The document's images, by `faralImage` reference ("<doc id>/<image id>"), as object URLs. */
export type ImageSources = Map<string, string>;

const ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;'
};

export function escapeHTML(text: string): string {
	return text.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

const BLOCKS: Record<string, string> = {
	paragraph: 'p',
	blockquote: 'blockquote',
	bulletList: 'ul',
	orderedList: 'ol',
	listItem: 'li',
	taskList: 'ul',
	table: 'table',
	tableRow: 'tr',
	tableCell: 'td',
	tableHeader: 'th'
};

const MARKS: Record<string, string> = {
	bold: 'strong',
	italic: 'em',
	underline: 'u',
	strike: 's',
	code: 'code',
	subscript: 'sub',
	superscript: 'sup',
	highlight: 'mark'
};

const ALIGN = new Set(['left', 'center', 'right', 'justify']);

function alignStyle(attrs?: Record<string, unknown>): string {
	const a = attrs?.textAlign;
	return typeof a === 'string' && ALIGN.has(a) && a !== 'left' ? ` style="text-align: ${a}"` : '';
}

function renderText(node: DocNode): string {
	let html = escapeHTML(node.text ?? '');
	for (const mark of node.marks ?? []) {
		const tag = MARKS[mark.type];
		if (tag) {
			html = `<${tag}>${html}</${tag}>`;
		} else if (mark.type === 'link') {
			const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href.trim() : '';
			if (/^(https?:|mailto:)/i.test(href)) {
				html = `<a href="${escapeHTML(href)}" target="_blank" rel="noopener noreferrer">${html}</a>`;
			}
		}
	}
	return html;
}

function renderChildren(node: DocNode, images: ImageSources): string {
	return (node.content ?? []).map((c) => renderNode(c, images)).join('');
}

export function renderNode(node: DocNode, images: ImageSources): string {
	if (!node || typeof node !== 'object') return '';
	switch (node.type) {
		case 'text':
			return renderText(node);
		case 'hardBreak':
			return '<br>';
		case 'horizontalRule':
			return '<hr>';
		case 'heading': {
			const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
			return `<h${level}${alignStyle(node.attrs)}>${renderChildren(node, images)}</h${level}>`;
		}
		case 'codeBlock':
			return `<pre><code>${renderChildren(node, images)}</code></pre>`;
		case 'taskItem': {
			const checked = node.attrs?.checked === true;
			return `<li class="task"><input type="checkbox" disabled${checked ? ' checked' : ''} aria-label="${checked ? 'Done' : 'Not done'}"> ${renderChildren(node, images)}</li>`;
		}
		case 'image': {
			const ref = node.attrs?.faralImage;
			const src = typeof ref === 'string' ? images.get(ref) : undefined;
			const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
			// Only the document's own images, decrypted; never a URL that would load from elsewhere.
			return src && src.startsWith('blob:')
				? `<img src="${escapeHTML(src)}" alt="${escapeHTML(alt)}">`
				: '';
		}
		default: {
			const tag = node.type ? BLOCKS[node.type] : undefined;
			const inner = renderChildren(node, images);
			if (!tag) return inner;
			const align = node.type === 'paragraph' ? alignStyle(node.attrs) : '';
			return `<${tag}${align}>${inner}</${tag}>`;
		}
	}
}

/** The `faralImage` references a document shows, each once, with their MIME types. */
export function imageRefs(node: DocNode, out = new Map<string, string>()): Map<string, string> {
	if (!node || typeof node !== 'object') return out;
	if (
		node.type === 'image' &&
		typeof node.attrs?.faralImage === 'string' &&
		!out.has(node.attrs.faralImage)
	) {
		const mime =
			typeof node.attrs.faralMime === 'string' && node.attrs.faralMime.startsWith('image/')
				? node.attrs.faralMime
				: 'image/png';
		out.set(node.attrs.faralImage, mime);
	}
	for (const c of node.content ?? []) imageRefs(c, out);
	return out;
}

export function renderDocument(doc: unknown, images: ImageSources = new Map()): string {
	return renderNode((doc ?? {}) as DocNode, images);
}
