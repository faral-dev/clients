/**
 * A Faral document as a Word file. The document is the editor's content (a ProseMirror node);
 * its images come through `loadImage`, which fetches and decrypts them. An image that cannot be
 * loaded or that Word cannot take is left out and counted in `missingImages`, so the caller can
 * say so instead of handing over a file that silently lacks it.
 */

import type { Node as PMNode } from '@tiptap/pm/model';
import type { ExportImage } from './export-images.js';

/** Word measures the column in twentieths of a point; an image is sized in pixels at 96 DPI. */
const TWIPS_PER_PIXEL = 15;

export type ImageLoader = (attrs: Record<string, unknown>) => Promise<ExportImage | null>;

export interface DocxExport {
	blob: Blob;
	/** Images the document has and the file lacks. */
	missingImages: number;
}

export async function documentToDocx(content: PMNode, loadImage: ImageLoader): Promise<DocxExport> {
	const docx = await import('docx');
	const {
		Document,
		Packer,
		Paragraph,
		TextRun,
		Table,
		TableRow,
		TableCell,
		WidthType,
		AlignmentType,
		HeadingLevel,
		BorderStyle,
		ShadingType,
		ExternalHyperlink,
		TableLayoutType,
		ImageRun
	} = docx;

	// Images are loaded and decrypted first; the conversion below is synchronous.
	const imageNodes: PMNode[] = [];
	content.descendants((node) => {
		if (node.type.name === 'image') imageNodes.push(node);
	});
	const loaded = await Promise.all(
		imageNodes.map((node) => loadImage(node.attrs).catch(() => null))
	);
	const images = new Map<PMNode, ExportImage | null>(
		imageNodes.map((node, i) => [node, loaded[i]])
	);
	const missingImages = loaded.filter((img) => !img).length;

	let children: any[] = [];
	let sectionWidth = 9072;
	const sections: any[] = [];
	const layouts: import('$lib/utils/docx-sections.js').SectionLayout[] = [];

	const alignMap: Record<string, any> = {
		left: AlignmentType.LEFT,
		center: AlignmentType.CENTER,
		right: AlignmentType.RIGHT,
		justify: AlignmentType.JUSTIFIED
	};

	function toDocxColor(color: string): string {
		// Handle rgb(r, g, b) format
		const rgbMatch = color.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
		if (rgbMatch) {
			const r = parseInt(rgbMatch[1]).toString(16).padStart(2, '0');
			const g = parseInt(rgbMatch[2]).toString(16).padStart(2, '0');
			const b = parseInt(rgbMatch[3]).toString(16).padStart(2, '0');
			return `${r}${g}${b}`.toUpperCase();
		}
		// Handle #hex format
		return color.replace('#', '').toUpperCase();
	}

	/** An image as a run, at the size it has in the document, never wider than the column. */
	function imageRun(node: any): any | null {
		const img = images.get(node);
		if (!img) return null;
		const maxWidth = sectionWidth / TWIPS_PER_PIXEL;
		let width = Number(node.attrs.width) || img.width;
		let height = Number(node.attrs.height) || (img.height * width) / img.width;
		if (width > maxWidth) {
			height = (height * maxWidth) / width;
			width = maxWidth;
		}
		const alt = node.attrs.alt ? String(node.attrs.alt) : '';
		return new ImageRun({
			type: img.type,
			data: img.data,
			transformation: { width: Math.round(width), height: Math.round(height) },
			...(alt ? { altText: { name: alt, description: alt, title: alt } } : {})
		});
	}

	/** A block image as its own paragraph, aligned as in the document. */
	function imageParagraph(node: any): any | null {
		const run = imageRun(node);
		if (!run) return null;
		const align = node.attrs.docxAlign && alignMap[node.attrs.docxAlign];
		return new Paragraph({ children: [run], ...(align ? { alignment: align } : {}) });
	}

	const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);

	/** The paragraphs of a block (list item, quote, table cell), images and nested lists included. */
	function blockParagraphs(node: any): any[] {
		const out: any[] = [];
		node.forEach((child: any) => {
			if (child.type.name === 'paragraph' || child.type.name === 'heading')
				out.push(convertParagraph(child));
			else if (LISTS.has(child.type.name))
				child.forEach((item: any) => out.push(...blockParagraphs(item)));
			else if (child.type.name === 'image') {
				const p = imageParagraph(child);
				if (p) out.push(p);
			}
		});
		return out;
	}

	function convertRuns(node: any): any[] {
		const runs: any[] = [];
		node.forEach((child: any) => {
			if (child.type.name === 'image') {
				const run = imageRun(child);
				if (run) runs.push(run);
			} else if (child.isText) {
				const marks = child.marks;
				const colorMark = marks.find((m: any) => m.type.name === 'textStyle' && m.attrs.color);
				const opts: any = {
					text: child.text ?? '',
					bold: marks.some((m: any) => m.type.name === 'bold'),
					italics: marks.some((m: any) => m.type.name === 'italic'),
					underline: marks.some((m: any) => m.type.name === 'underline') ? {} : undefined,
					strike: marks.some((m: any) => m.type.name === 'strike'),
					superScript: marks.some((m: any) => m.type.name === 'superscript'),
					subScript: marks.some((m: any) => m.type.name === 'subscript')
				};
				if (colorMark) {
					opts.color = toDocxColor(colorMark.attrs.color);
				}
				const highlightMark = marks.find((m: any) => m.type.name === 'highlight');
				if (highlightMark?.attrs?.color) {
					opts.shading = { type: ShadingType.SOLID, color: toDocxColor(highlightMark.attrs.color) };
				}
				const linkMark = marks.find((m: any) => m.type.name === 'link');
				if (linkMark?.attrs?.href) {
					runs.push(
						new ExternalHyperlink({
							children: [new TextRun({ ...opts, style: 'Hyperlink' })],
							link: linkMark.attrs.href
						})
					);
				} else {
					runs.push(new TextRun(opts));
				}
			}
		});
		return runs;
	}

	function convertParagraph(node: any): any {
		const runs = convertRuns(node);
		if (runs.length === 0) runs.push(new TextRun(''));

		const opts: any = { children: runs };

		// Heading level
		if (node.type.name === 'heading') {
			const lvl = node.attrs.level;
			if (lvl === 1) opts.heading = HeadingLevel.HEADING_1;
			else if (lvl === 2) opts.heading = HeadingLevel.HEADING_2;
			else if (lvl === 3) opts.heading = HeadingLevel.HEADING_3;
		}

		// Alignment
		const align = node.attrs?.textAlign;
		if (align && alignMap[align]) {
			opts.alignment = alignMap[align];
		}

		return new Paragraph(opts);
	}

	function convertTable(node: any): any {
		// First: determine column count and widths
		// A4 content width in DXA ≈ 9072 (160mm)
		const totalWidth = sectionWidth;
		let numCols = 0;
		let colWidths: number[] = [];

		// Scan rows for column widths
		node.forEach((rowNode: any) => {
			if (colWidths.length > 0) return;
			const widths: number[] = [];
			let cols = 0;
			let hasColspan = false;
			let allHaveWidth = true;

			rowNode.forEach((cellNode: any) => {
				const cs = cellNode.attrs.colspan ?? 1;
				if (cs > 1) hasColspan = true;
				cols += cs;
				const cw = cellNode.attrs.colwidth;
				if (cw && Array.isArray(cw)) {
					for (const w of cw) widths.push(w);
				} else if (cs === 1) {
					allHaveWidth = false;
				}
			});

			if (!hasColspan && cols > 0 && numCols === 0) numCols = cols;
			if (allHaveWidth && widths.length > 1) colWidths = widths;
		});

		// Default widths if none found
		if (colWidths.length === 0 && numCols > 0) {
			if (numCols === 2) {
				colWidths = [Math.floor(totalWidth * 0.25), Math.floor(totalWidth * 0.75)];
			} else {
				const w = Math.floor(totalWidth / numCols);
				colWidths = Array(numCols).fill(w);
			}
		}

		// Build rows with explicit cell widths
		const rows: any[] = [];
		node.forEach((rowNode: any) => {
			if (rowNode.type.name === 'tableRow') {
				const cells: any[] = [];
				let colIdx = 0;
				rowNode.forEach((cellNode: any) => {
					const cellChildren: any[] = blockParagraphs(cellNode);
					if (cellChildren.length === 0) cellChildren.push(new Paragraph(''));

					const cellBorder = { style: BorderStyle.SINGLE, size: 1, color: '999999' };
					const colspan = cellNode.attrs.colspan ?? 1;
					const cellOpts: any = {
						children: cellChildren,
						columnSpan: colspan,
						rowSpan: cellNode.attrs.rowspan ?? 1,
						borders: {
							top: cellBorder,
							bottom: cellBorder,
							left: cellBorder,
							right: cellBorder
						}
					};

					// Set cell width from colWidths array
					if (colWidths.length > 0 && colIdx < colWidths.length) {
						let w = 0;
						for (let i = 0; i < colspan && colIdx + i < colWidths.length; i++) {
							w += colWidths[colIdx + i];
						}
						if (w > 0) cellOpts.width = { size: w, type: WidthType.DXA };
					}
					colIdx += colspan;

					// Cell background color
					if (cellNode.attrs.backgroundColor) {
						cellOpts.shading = {
							type: ShadingType.SOLID,
							color: toDocxColor(cellNode.attrs.backgroundColor)
						};
					}

					cells.push(new TableCell(cellOpts));
				});
				rows.push(new TableRow({ children: cells }));
			}
		});

		const border = { style: BorderStyle.SINGLE, size: 1, color: '999999' };
		return new Table({
			rows,
			width: { size: 100, type: WidthType.PERCENTAGE },
			layout: TableLayoutType.FIXED,
			columnWidths: colWidths.length > 0 ? colWidths : undefined,
			borders: {
				top: border,
				bottom: border,
				left: border,
				right: border,
				insideHorizontal: border,
				insideVertical: border
			}
		});
	}

	// Preserve section boundaries while reusing the existing block conversion.
	function convertNode(node: any) {
		if (node.type.name === 'paragraph' || node.type.name === 'heading') {
			children.push(convertParagraph(node));
		} else if (node.type.name === 'table') {
			children.push(convertTable(node));
		} else if (LISTS.has(node.type.name)) {
			// Flatten list items as indented paragraphs
			node.forEach((li: any) => {
				children.push(...blockParagraphs(li));
			});
		} else if (node.type.name === 'blockquote') {
			children.push(...blockParagraphs(node));
		} else if (node.type.name === 'image') {
			const p = imageParagraph(node);
			if (p) children.push(p);
		} else if (node.type.name === 'horizontalRule') {
			children.push(
				new Paragraph({
					children: [],
					border: { bottom: { style: BorderStyle.SINGLE, size: 1, color: '999999' } }
				})
			);
		} else if (node.type.name === 'codeBlock') {
			const runs = [new TextRun({ text: node.textContent, font: 'Courier New', size: 20 })];
			children.push(new Paragraph({ children: runs }));
		} else if (node.textContent) {
			children.push(convertParagraph(node));
		}
	}
	const { defaultSection, sectionExportOptions, restoreSectionProperties } =
		await import('$lib/utils/docx-sections.js');
	content.forEach((node: any) => {
		if (node.type.name === 'docSection') {
			if (!sections.length && children.length) {
				sections.push({ children });
				layouts.push(defaultSection());
			}
			const layout = node.attrs.layout;
			children = [];
			sectionWidth =
				(layout.width -
					layout.margins.left -
					layout.margins.right -
					layout.margins.gutter -
					(layout.columns.count - 1) * layout.columns.space) /
				layout.columns.count;
			node.forEach(convertNode);
			sections.push({ properties: sectionExportOptions(layout), children });
			layouts.push(layout);
		} else convertNode(node);
	});
	if (!sections.length) sections.push({ children });

	const doc = new Document({
		styles: {
			default: {
				document: {
					run: {
						font: 'Arial',
						size: 22 // 11pt in half-points
					}
				}
			}
		},
		sections
	});
	let blob = await Packer.toBlob(doc);
	if (layouts.length) blob = await restoreSectionProperties(blob, layouts);
	return { blob, missingImages };
}
