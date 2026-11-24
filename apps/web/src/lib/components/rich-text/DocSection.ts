import { Node, mergeAttributes } from '@tiptap/core';
import { defaultSection, twipsToPx, type SectionLayout } from '$lib/utils/docx-sections.js';
import './doc-section.css';

/** Section boundaries are content; physical page boundaries are only browser layout. */
export const DocSection = Node.create({
	name: 'docSection',
	group: 'block',
	content: 'block+',
	isolating: true,
	defining: true,
	addAttributes() {
		return {
			layout: {
				default: defaultSection(),
				parseHTML: (el: HTMLElement) => {
					try {
						return JSON.parse(el.dataset.docSection ?? '') as SectionLayout;
					} catch {
						return defaultSection();
					}
				},
				renderHTML: ({ layout }) => ({ 'data-doc-section': JSON.stringify(layout) })
			}
		};
	},
	parseHTML() {
		return [{ tag: 'section[data-doc-section]' }];
	},
	renderHTML({ HTMLAttributes }) {
		return ['section', mergeAttributes(HTMLAttributes), 0];
	},
	onCreate() {
		syncPagination(this.editor);
	},
	onUpdate() {
		syncPagination(this.editor);
	},
	addNodeView() {
		return ({ node, editor }) => {
			const dom = document.createElement('section');
			dom.className = 'doc-section';
			const pages = document.createElement('div');
			pages.className = 'doc-section-pages';
			pages.contentEditable = 'false';
			const contentDOM = document.createElement('div');
			contentDOM.className = 'doc-section-content';
			dom.append(pages, contentDOM);
			let layout = node.attrs.layout as SectionLayout;
			let frame = 0;
			const paint = () => {
				const width = twipsToPx(layout.width),
					height = twipsToPx(layout.height);
				const m = layout.margins;
				const contentHeight = Math.max(1, height - twipsToPx(m.top + m.bottom));
				dom.style.setProperty('--section-width', `${width}px`);
				dom.style.setProperty('--section-height', `${height}px`);
				dom.style.setProperty('--section-top', `${twipsToPx(m.top)}px`);
				dom.style.setProperty('--section-bottom', `${twipsToPx(m.bottom)}px`);
				dom.style.setProperty('--section-left', `${twipsToPx(m.left + m.gutter)}px`);
				dom.style.setProperty('--section-right', `${twipsToPx(m.right)}px`);
				contentDOM.style.columnCount = String(layout.columns.count);
				contentDOM.style.columnGap = `${twipsToPx(layout.columns.space)}px`;
				contentDOM.style.setProperty('column-height', `${contentHeight}px`);
				contentDOM.style.rowGap = `${twipsToPx(m.top + m.bottom) + 16}px`;
				const count = Math.max(
					1,
					Math.ceil(
						(contentDOM.offsetHeight + 16 + twipsToPx(m.top + m.bottom) - 1) / (height + 16)
					)
				);
				dom.style.minHeight = `${count * (height + 16) - 16}px`;
				dom.dataset.pages = String(count);
				dom.dataset.orientation = layout.orientation;
				dom.dataset.columns = String(layout.columns.count);
				if (pages.childElementCount !== count) {
					pages.replaceChildren();
					for (let i = 0; i < count; i++) {
						const page = document.createElement('div');
						page.className = 'doc-section-page';
						page.style.top = `${i * (height + 16)}px`;
						const footer = document.createElement('div');
						footer.className = 'doc-section-footer';
						page.append(footer);
						pages.append(page);
					}
				}
				// Count preceding section pages so numbering stays document-wide.
				let number = 1;
				for (const section of editor.view.dom.querySelectorAll<HTMLElement>('.doc-section')) {
					for (const footer of section.querySelectorAll<HTMLElement>('.doc-section-footer')) {
						const text = `Page ${number++}`;
						if (footer.textContent !== text) footer.textContent = text;
					}
				}
			};
			const schedule = () => {
				cancelAnimationFrame(frame);
				frame = requestAnimationFrame(paint);
			};
			const observer = new ResizeObserver(schedule);
			observer.observe(contentDOM);
			schedule();
			return {
				dom,
				contentDOM,
				update(next) {
					if (next.type.name !== 'docSection') return false;
					layout = next.attrs.layout as SectionLayout;
					schedule();
					return true;
				},
				ignoreMutation: (mutation) =>
					mutation.type !== 'selection' &&
					((mutation.type === 'attributes' && mutation.target === contentDOM) ||
						!contentDOM.contains(mutation.target)),
				destroy() {
					observer.disconnect();
					cancelAnimationFrame(frame);
				}
			};
		};
	}
});

function syncPagination(editor: import('@tiptap/core').Editor) {
	const sections = editor.state.doc.firstChild?.type.name === 'docSection';
	editor.view.dom.classList.toggle('with-doc-sections', sections);
	const pagination = editor.storage.PaginationPlus;
	if (pagination && sections && pagination.enabled) editor.commands.disablePagination();
	if (pagination && !sections && !pagination.enabled) editor.commands.enablePagination();
}
