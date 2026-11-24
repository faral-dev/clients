<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onMount, onDestroy } from 'svelte';
	import { browser } from '$app/env';
	import { Editor } from '@tiptap/core';
	import {
		initDocsEditorShortcuts,
		destroyDocsEditorShortcuts,
		docsEditorShortcutGroups
	} from '$lib/stores/docsShortcuts.svelte.js';
	import ShortcutsModal from '$lib/components/ShortcutsModal.svelte';
	import { uploadEncryptedImage } from './encrypted-image.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import Placeholder from '@tiptap/extension-placeholder';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { docsStore } from '$lib/stores/docs.svelte.js';
	import { ICON_CHEVRON_LEFT, ICON_DOCS } from '$lib/icons.js';
	import { PaginationPlus } from 'tiptap-pagination-plus';
	import { openWindow, closeWindow } from '$lib/utils/platform.js';
	import {
		setupNativeDocMenu,
		destroyNativeMenu,
		updateMenuCheck
	} from '$lib/utils/native-menu.js';
	import MenuBar from './MenuBar.svelte';
	import { documentExtensions } from './document-extensions.js';
	import SheetEditor from './SheetEditor.svelte';

	let isSpreadsheet = $state(false);
	let editor: Editor | null = $state(null);
	let editorEl = $state<HTMLDivElement>();
	let stateTick = $state(0);
	let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let titleInput = $state<HTMLInputElement>();
	let editingTitle = $state(false);
	let titleValue = $state('');
	let linkDialogOpen = $state(false);
	let linkUrl = $state('');
	let importing = $state(false);
	let useNativeMenu = $state(false);

	// Zoom
	const ZOOM_LEVELS = [50, 75, 90, 100, 110, 125, 150, 175, 200];
	const STORAGE_ZOOM = 'faral:docs:zoom';
	let zoomLevel = $state(parseInt(loadSetting(STORAGE_ZOOM, '100'), 10));

	function setZoom(level: number) {
		zoomLevel = level;
		if (browser)
			try {
				localStorage.setItem(STORAGE_ZOOM, String(level));
			} catch {
				/* */
			}
	}

	// Document outline
	let outlineOpen = $state(false);

	interface OutlineItem {
		level: number;
		text: string;
		pos: number;
	}
	const outline = $derived.by((): OutlineItem[] => {
		void stateTick; // react to editor changes
		if (!editor) return [];
		const items: OutlineItem[] = [];
		editor.state.doc.descendants((node, pos) => {
			if (node.type.name === 'heading') {
				items.push({
					level: node.attrs.level as number,
					text: node.textContent,
					pos
				});
			}
		});
		return items;
	});

	function scrollToHeading(pos: number) {
		if (!editor) return;
		editor.chain().focus().setTextSelection(pos).run();
		// Scroll the heading into view
		const coords = editor.view.coordsAtPos(pos);
		const canvas = document.querySelector('.docs-canvas');
		if (canvas && coords) {
			const canvasRect = canvas.getBoundingClientRect();
			canvas.scrollTop += coords.top - canvasRect.top - 100;
		}
	}

	// Print — use window.print() as designed by pagination-plus
	function handlePrint() {
		window.print();
	}

	// Dropdown states
	let showHeadingDropdown = $state(false);
	let showFontDropdown = $state(false);
	let showTextColorPicker = $state(false);
	let showHighlightColorPicker = $state(false);
	let showLineSpacingDropdown = $state(false);
	let showInsertTableDropdown = $state(false);

	const docId = $derived(page.params.id as string);

	const AUTOSAVE_DELAY = 3000;

	// Page sizes (dimensions at 96 DPI)
	// Page sizes at 96 DPI (1mm ≈ 3.78px)
	const PAGE_SIZES: {
		id: string;
		label: string;
		widthMm: number;
		heightMm: number;
		width: number;
		height: number;
	}[] = [
		{
			id: 'a3',
			label: 'A3 (297 × 420 mm)',
			widthMm: 297,
			heightMm: 420,
			width: 1123,
			height: 1587
		},
		{ id: 'a4', label: 'A4 (210 × 297 mm)', widthMm: 210, heightMm: 297, width: 794, height: 1123 },
		{ id: 'a5', label: 'A5 (148 × 210 mm)', widthMm: 148, heightMm: 210, width: 559, height: 794 }
	];

	// Margin presets in mm → px at 96 DPI
	const mmToPx = (mm: number) => Math.round((mm * 96) / 25.4);
	const MARGIN_PRESETS: {
		id: string;
		label: string;
		top: number;
		bottom: number;
		left: number;
		right: number;
	}[] = $derived([
		{
			id: 'normal',
			label: $i18nText('web.routes.docs.id.page.svelte.129586310a'),
			top: mmToPx(25),
			bottom: mmToPx(25),
			left: mmToPx(25),
			right: mmToPx(25)
		},
		{
			id: 'narrow',
			label: $i18nText('web.routes.docs.id.page.svelte.392acd6153'),
			top: mmToPx(13),
			bottom: mmToPx(13),
			left: mmToPx(13),
			right: mmToPx(13)
		},
		{
			id: 'wide',
			label: $i18nText('web.routes.docs.id.page.svelte.12b549e299'),
			top: mmToPx(25),
			bottom: mmToPx(25),
			left: mmToPx(50),
			right: mmToPx(50)
		},
		{
			id: 'minimal',
			label: $i18nText('web.routes.docs.id.page.svelte.0ff70a74b7'),
			top: mmToPx(6),
			bottom: mmToPx(6),
			left: mmToPx(6),
			right: mmToPx(6)
		}
	]);

	const STORAGE_PAGE_SIZE = 'faral:docs:pageSize';
	const STORAGE_MARGINS = 'faral:docs:margins';

	function loadSetting(key: string, fallback: string): string {
		if (!browser) return fallback;
		try {
			return localStorage.getItem(key) ?? fallback;
		} catch {
			return fallback;
		}
	}

	let pageSizeId = $state(loadSetting(STORAGE_PAGE_SIZE, 'a4'));
	let marginPresetId = $state(loadSetting(STORAGE_MARGINS, 'normal'));

	const pageDef = $derived(PAGE_SIZES.find((p) => p.id === pageSizeId) ?? PAGE_SIZES[1]);
	const margins = $derived(
		MARGIN_PRESETS.find((m) => m.id === marginPresetId) ?? MARGIN_PRESETS[0]
	);

	// Combined page size with margins for templates
	const pageSize = $derived({
		...pageDef,
		marginTop: margins.top,
		marginBottom: margins.bottom,
		marginLeft: margins.left,
		marginRight: margins.right
	});

	function setPageSize(id: string) {
		pageSizeId = id;
		if (browser) {
			try {
				localStorage.setItem(STORAGE_PAGE_SIZE, id);
			} catch {
				/* */
			}
		}
		updatePagination('size');
	}

	function setMarginPreset(id: string) {
		marginPresetId = id;
		if (browser) {
			try {
				localStorage.setItem(STORAGE_MARGINS, id);
			} catch {
				/* */
			}
		}
		updatePagination('margins');
	}

	function updatePagination(change: 'size' | 'margins') {
		if (!editor) return;
		if (editor.isActive('docSection')) {
			const layout = editor.getAttributes('docSection').layout;
			editor.commands.updateAttributes('docSection', {
				layout: {
					...layout,
					...(change === 'size'
						? {
								width: pageSize.width * 15,
								height: pageSize.height * 15,
								orientation: 'portrait'
							}
						: {
								margins: {
									...layout.margins,
									top: pageSize.marginTop * 15,
									bottom: pageSize.marginBottom * 15,
									left: pageSize.marginLeft * 15,
									right: pageSize.marginRight * 15
								}
							})
				}
			});
			return;
		}
		editor
			.chain()
			.focus()
			.updatePageHeight(pageSize.height)
			.updatePageWidth(pageSize.width)
			.updateMargins({
				top: pageSize.marginTop,
				bottom: pageSize.marginBottom,
				left: pageSize.marginLeft,
				right: pageSize.marginRight
			})
			.run();
	}

	const FONTS = $derived([
		{
			label: $i18nText('web.routes.docs.id.page.svelte.c89199b917'),
			value: 'Inter, system-ui, sans-serif'
		},
		{ label: $i18nText('web.routes.docs.id.page.svelte.af87179376'), value: 'Georgia, serif' },
		{
			label: $i18nText('web.routes.docs.id.page.svelte.3aeab0e9e1'),
			value: 'ui-monospace, monospace'
		},
		{ label: 'Arial', value: 'Arial, sans-serif' },
		{ label: 'Helvetica', value: 'Helvetica, sans-serif' },
		{ label: 'Times New Roman', value: 'Times New Roman, serif' },
		{ label: 'Courier New', value: 'Courier New, monospace' },
		{ label: 'Verdana', value: 'Verdana, sans-serif' },
		{ label: 'Trebuchet MS', value: 'Trebuchet MS, sans-serif' }
	]);

	const FONT_SIZES = [10, 11, 12, 14, 16, 18, 20, 24, 30, 36, 48, 60, 72];

	const TEXT_COLORS = [
		'#000000',
		'#434343',
		'#666666',
		'#999999',
		'#b7b7b7',
		'#cccccc',
		'#d9d9d9',
		'#efefef',
		'#f3f3f3',
		'#ffffff',
		'#980000',
		'#ff0000',
		'#ff9900',
		'#ffff00',
		'#00ff00',
		'#00ffff',
		'#4a86e8',
		'#0000ff',
		'#9900ff',
		'#ff00ff',
		'#e6b8af',
		'#f4cccc',
		'#fce5cd',
		'#fff2cc',
		'#d9ead3',
		'#d0e0e3',
		'#c9daf8',
		'#cfe2f3',
		'#d9d2e9',
		'#ead1dc',
		'#dd7e6b',
		'#ea9999',
		'#f9cb9c',
		'#ffe599',
		'#b6d7a8',
		'#a2c4c9',
		'#a4c2f4',
		'#9fc5e8',
		'#b4a7d6',
		'#d5a6bd',
		'#cc4125',
		'#e06666',
		'#f6b26b',
		'#ffd966',
		'#93c47d',
		'#76a5af',
		'#6d9eeb',
		'#6fa8dc',
		'#8e7cc3',
		'#c27ba0',
		'#a61c00',
		'#cc0000',
		'#e69138',
		'#f1c232',
		'#6aa84f',
		'#45818e',
		'#3c78d8',
		'#3d85c6',
		'#674ea7',
		'#a64d79',
		'#85200c',
		'#990000',
		'#b45f06',
		'#bf9000',
		'#38761d',
		'#134f5c',
		'#1155cc',
		'#0b5394',
		'#351c75',
		'#741b47'
	];

	const HIGHLIGHT_COLORS = [
		'#ffff00',
		'#00ff00',
		'#00ffff',
		'#ff00ff',
		'#ff0000',
		'#0000ff',
		'#fce5cd',
		'#fff2cc',
		'#d9ead3',
		'#d0e0e3',
		'#cfe2f3',
		'#d9d2e9',
		'#f4cccc',
		'#ead1dc',
		'#e6b8af',
		'#f9cb9c',
		'#ffe599',
		'#b6d7a8',
		'transparent'
	];

	const LINE_SPACINGS = $derived([
		{ label: $i18nText('web.routes.docs.id.page.svelte.93c340b694'), value: '1' },
		{ label: '1.15', value: '1.15' },
		{ label: '1.5', value: '1.5' },
		{ label: $i18nText('web.routes.docs.id.page.svelte.18bc485ac3'), value: '2' }
	]);

	/** Unwrap Svelte proxy and validate content for TipTap. */
	function toTiptapContent(json: unknown): any {
		if (!json) return '';
		// Unwrap Svelte $state proxy to plain object
		const plain = JSON.parse(JSON.stringify(json));
		// Must be a valid TipTap doc node with type
		if (typeof plain === 'object' && plain.type) return plain;
		return '';
	}

	onMount(async () => {
		initDocsEditorShortcuts();
		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}

		await docsStore.openDocument(docId);
		if (!docsStore.openDoc) {
			await goto('/docs');
			return;
		}

		titleValue = docsStore.openDoc.title;

		// Spreadsheet documents use a separate editor
		if (docsStore.openDoc.doc_type === 'spreadsheet') {
			isSpreadsheet = true;
			return;
		}

		editor = new Editor({
			element: editorEl,
			editable: !docsStore.readOnly,
			extensions: [
				...documentExtensions(),
				Placeholder.configure({
					placeholder: $i18nText('web.routes.docs.id.page.svelte.02e9132b69')
				}),
				PaginationPlus.configure({
					pageHeight: pageSize.height,
					pageWidth: pageSize.width,
					pageGap: 16,
					marginTop: pageSize.marginTop,
					marginBottom: pageSize.marginBottom,
					marginLeft: pageSize.marginLeft,
					marginRight: pageSize.marginRight,
					footerRight: $i18nText('document.pageNumber')
				})
			],
			content: toTiptapContent(docsStore.openDoc.content_json),
			onUpdate: ({ editor: e }) => {
				stateTick++;
				scheduleAutoSave(e);
			},
			onTransaction: () => {
				stateTick++;
			},
			editorProps: {
				attributes: {
					class: 'prose prose-sm sm:prose-base max-w-none outline-none min-h-[calc(100vh-160px)]'
				}
			}
		});

		// Set up native OS menus for Tauri child windows
		useNativeMenu = await setupNativeDocMenu({
			onNewDocument: async () => {
				const doc = await docsStore.createDocument();
				if (doc) openWindow(`/docs/${doc.id}`, { title: doc.title });
			},
			onSaveVersion: handleSaveVersion,
			onToggleVersions: () => docsStore.toggleVersions(),
			onDownload: (format) =>
				window.dispatchEvent(new CustomEvent('faral:download', { detail: format })),
			onPrint: handlePrint,
			onTrash: async () => {
				if (docsStore.openDoc) {
					await docsStore.trashDocument(docsStore.openDoc.id);
					handleBack();
				}
			},
			onUndo: () => editor?.chain().focus().undo().run(),
			onRedo: () => editor?.chain().focus().redo().run(),
			onSelectAll: () => editor?.chain().focus().selectAll().run(),
			onClearFormatting: () => editor?.chain().focus().clearNodes().unsetAllMarks().run(),
			onToggleOutline: () => {
				outlineOpen = !outlineOpen;
				updateMenuCheck('doc:toggle-outline', outlineOpen);
			},
			onZoomIn: () => {
				const idx = ZOOM_LEVELS.indexOf(zoomLevel);
				if (idx < ZOOM_LEVELS.length - 1) setZoom(ZOOM_LEVELS[idx + 1]);
			},
			onZoomOut: () => {
				const idx = ZOOM_LEVELS.indexOf(zoomLevel);
				if (idx > 0) setZoom(ZOOM_LEVELS[idx - 1]);
			},
			onZoomReset: () => setZoom(100),
			onSetPageSize: (id) => {
				setPageSize(id);
				PAGE_SIZES.forEach((ps) => updateMenuCheck(`doc:page-${ps.id}`, ps.id === id));
			},
			onSetMarginPreset: (id) => {
				setMarginPreset(id);
				MARGIN_PRESETS.forEach((mp) => updateMenuCheck(`doc:margin-${mp.id}`, mp.id === id));
			},
			onSetLineSpacing: (value) => editor?.chain().focus().setLineHeight(value).run(),
			onPageBreak: () => editor?.commands.setPageBreak(),
			onHorizontalRule: () => editor?.chain().focus().setHorizontalRule().run()
		});

		// Handle .docx import if ?import= query param is present
		const importFileId = page.url.searchParams.get('import');
		if (importFileId && editor) {
			importDocxFile(importFileId, editor);
		}
	});

	onDestroy(() => {
		destroyNativeMenu();
		destroyDocsEditorShortcuts();
		if (autoSaveTimer) clearTimeout(autoSaveTimer);
		if (!isSpreadsheet && editor && docsStore.openDoc) {
			docsStore.saveContent(editor.getJSON());
		}
		editor?.destroy();
		docsStore.closeDocument();
	});

	function scheduleAutoSave(e: Editor) {
		if (autoSaveTimer) clearTimeout(autoSaveTimer);
		autoSaveTimer = setTimeout(() => {
			docsStore.saveContent(e.getJSON());
		}, AUTOSAVE_DELAY);
	}

	async function importDocxFile(fileId: string, ed: Editor) {
		importing = true;
		try {
			// Download and decrypt the .docx file from Drive
			const { readDriveFileById } = await import('$lib/vault/drive-files.js');
			const decryptedBlob = await readDriveFileById(fileId);
			const arrayBuffer = await decryptedBlob.arrayBuffer();

			// Convert with mammoth + OOXML style extraction
			const { convertDocxToHtml } = await import('$lib/utils/docx-styles.js');
			const html = await convertDocxToHtml(arrayBuffer);

			// Set the converted HTML as editor content
			ed.commands.setContent(html);

			// Trigger immediate save
			docsStore.saveContent(ed.getJSON());

			// Clean up the URL so refresh doesn't re-import
			const cleanUrl = new URL(window.location.href);
			cleanUrl.searchParams.delete('import');
			window.history.replaceState({}, '', cleanUrl.toString());
		} catch (err) {
			console.error('Failed to import .docx', err);
		} finally {
			importing = false;
		}
	}

	function handleBack() {
		if (editor && docsStore.openDoc) {
			docsStore.saveContent(editor.getJSON());
		}
		closeWindow('/docs');
	}

	function startEditTitle() {
		editingTitle = true;
		requestAnimationFrame(() => titleInput?.select());
	}

	async function finishEditTitle() {
		editingTitle = false;
		if (titleValue.trim() && docsStore.openDoc && titleValue !== docsStore.openDoc.title) {
			await docsStore.renameDocument(docsStore.openDoc.id, titleValue.trim());
		}
	}

	function handleTitleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
		if (e.key === 'Escape') {
			titleValue = docsStore.openDoc?.title ?? '';
			editingTitle = false;
		}
	}

	function handleInsertLink() {
		if (!editor) return;
		const existingUrl = editor.getAttributes('link').href || '';
		linkUrl = existingUrl;
		linkDialogOpen = true;
	}

	function applyLink() {
		if (!editor) return;
		if (linkUrl.trim()) {
			editor.chain().focus().setLink({ href: linkUrl.trim() }).run();
		} else {
			editor.chain().focus().unsetLink().run();
		}
		linkDialogOpen = false;
		linkUrl = '';
	}

	function handleInsertImage() {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = 'image/*';
		input.onchange = async () => {
			const file = input.files?.[0];
			if (!file || !docsStore.openDoc || !editor) return;
			try {
				const attrs = await uploadEncryptedImage(docsStore.openDoc.id, file);
				editor.chain().focus().insertContent({ type: 'image', attrs }).run();
			} catch (err) {
				console.error($i18nText('web.routes.docs.id.page.svelte.87ec1efc63'), err);
				toast.error(
					err instanceof Error
						? err.message
						: $i18nText('web.routes.docs.id.page.svelte.87ec1efc63')
				);
			}
		};
		input.click();
	}

	async function handleSaveVersion() {
		if (!editor || !docsStore.openDoc) return;
		await docsStore.saveContent(editor.getJSON());
		const nextVersion = `v${docsStore.versions.length + 1}.0`;
		await docsStore.createVersion(nextVersion);
	}

	function formatSaveStatus(): string {
		if (importing) return $i18nText('web.routes.docs.id.page.svelte.4c17a7e985');
		if (docsStore.saving) return $i18nText('web.routes.docs.id.page.svelte.5b0846b8c7');
		if (docsStore.lastSavedAt) {
			const secs = Math.floor((Date.now() - docsStore.lastSavedAt.getTime()) / 1000);
			if (secs < 5) return $i18nText('web.routes.docs.id.page.svelte.d3613d64ba');
			if (secs < 60) return $i18nText('dynamic.ce32eeff1b2612ae', { p0: String(secs) });
			return $i18nText('dynamic.92d1aacb190ee6f0', { p0: String(Math.floor(secs / 60)) });
		}
		return '';
	}

	function handleKeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === 's') {
			e.preventDefault();
			if (editor) docsStore.saveContent(editor.getJSON());
		}
		if ((e.metaKey || e.ctrlKey) && e.key === 'p') {
			e.preventDefault();
			handlePrint();
		}
	}

	// --- Active state helpers ---
	function isActive(name: string, attrs?: Record<string, unknown>): boolean {
		void stateTick;
		if (!editor) return false;
		return editor.isActive(name, attrs);
	}

	function currentHeadingLabel(): string {
		void stateTick;
		if (!editor) return $i18nText('web.routes.docs.id.page.svelte.1c6b737138');
		for (const level of [1, 2, 3] as const) {
			if (editor.isActive('heading', { level }))
				return $i18nText('dynamic.41f6ff21197cd0a0', { p0: String(level) });
		}
		return $i18nText('web.routes.docs.id.page.svelte.e268e4ffdf');
	}

	function currentFontFamily(): string {
		void stateTick;
		if (!editor) return $i18nText('web.routes.docs.id.page.svelte.e92d1c7a28');
		const attrs = editor.getAttributes('textStyle');
		if (attrs.fontFamily) {
			const found = FONTS.find((f) => f.value === attrs.fontFamily);
			return found?.label || $i18nText('web.routes.docs.id.page.svelte.74fb214d67');
		}
		return $i18nText('web.routes.docs.id.page.svelte.bdf3767e32');
	}

	function currentFontSize(): number {
		void stateTick;
		if (!editor) return 16;
		const attrs = editor.getAttributes('textStyle');
		if (attrs.fontSize) return parseInt(attrs.fontSize);
		// Default based on heading
		if (editor.isActive('heading', { level: 1 })) return 32;
		if (editor.isActive('heading', { level: 2 })) return 24;
		if (editor.isActive('heading', { level: 3 })) return 18;
		return 16;
	}

	function setHeading(level: number) {
		if (!editor) return;
		if (level === 0) {
			editor.chain().focus().setParagraph().run();
		} else {
			editor
				.chain()
				.focus()
				.toggleHeading({ level: level as 1 | 2 | 3 })
				.run();
		}
		showHeadingDropdown = false;
	}

	function setFontFamily(value: string) {
		if (!editor) return;
		editor.chain().focus().setFontFamily(value).run();
		showFontDropdown = false;
	}

	function setFontSize(size: number) {
		if (!editor) return;
		// TipTap TextStyle doesn't have fontSize built-in, we use CSS
		editor
			.chain()
			.focus()
			.setMark('textStyle', { fontSize: `${size}px` })
			.run();
	}

	function adjustFontSize(delta: number) {
		const current = currentFontSize();
		const idx = FONT_SIZES.indexOf(current);
		let newSize: number;
		if (idx >= 0) {
			newSize = FONT_SIZES[Math.max(0, Math.min(FONT_SIZES.length - 1, idx + delta))];
		} else {
			// Find closest
			newSize =
				delta > 0
					? (FONT_SIZES.find((s) => s > current) ?? FONT_SIZES[FONT_SIZES.length - 1])
					: ([...FONT_SIZES].reverse().find((s) => s < current) ?? FONT_SIZES[0]);
		}
		setFontSize(newSize);
	}

	function setTextColor(color: string) {
		if (!editor) return;
		editor.chain().focus().setColor(color).run();
		showTextColorPicker = false;
	}

	function setHighlightColor(color: string) {
		if (!editor) return;
		if (color === 'transparent') {
			editor.chain().focus().unsetHighlight().run();
		} else {
			editor.chain().focus().setHighlight({ color }).run();
		}
		showHighlightColorPicker = false;
	}

	function insertTable(rows: number, cols: number) {
		if (!editor) return;
		editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
		showInsertTableDropdown = false;
	}

	function clearFormatting() {
		if (!editor) return;
		editor.chain().focus().clearNodes().unsetAllMarks().run();
	}

	function btnStyle(active = false): string {
		return active
			? 'color: var(--color-accent); background-color: var(--color-accent-subtle);'
			: 'color: var(--color-text-tertiary);';
	}

	// Close dropdowns on outside click
	function handleGlobalClick(e: MouseEvent) {
		const target = e.target as HTMLElement;
		if (!target.closest('.dropdown-trigger')) {
			showHeadingDropdown = false;
			showFontDropdown = false;
			showTextColorPicker = false;
			showHighlightColorPicker = false;
			showLineSpacingDropdown = false;
			showInsertTableDropdown = false;
		}
	}

	// A save refused because someone else saved in between (docs/architecture/README.md, Drive, "Editing what is shared").
	let resolving = $state(false);
	let directoryNames = $state<Map<string, string>>(new Map());
	const conflictWho = $derived.by(() => {
		const by = docsStore.conflict?.by;
		return by ? (directoryNames.get(by) ?? null) : null;
	});
	$effect(() => {
		if (docsStore.conflict?.by && directoryNames.size === 0) {
			void import('$lib/api/contacts.js')
				.then(({ getDirectory }) => getDirectory())
				.then((dir) => (directoryNames = new Map(dir.map((d) => [d.userId, d.name]))))
				.catch(() => {});
		}
	});

	async function saveMineAsCopy() {
		resolving = true;
		try {
			const copy = await docsStore.saveMineAsCopy();
			if (copy) await goto(`/docs/${copy.id}`);
		} finally {
			resolving = false;
		}
	}

	// Drop the unsaved changes: reload, and the editor opens the document as it is now.
	function loadNewer() {
		window.location.reload();
	}
</script>

<svelte:head>
	<title
		>{docsStore.openDoc?.title ?? $i18nText('web.routes.docs.DocsSidebar.svelte.af2fe70618')} — Faral
		Docs</title
	>
</svelte:head>

<svelte:window
	onkeydown={isSpreadsheet ? undefined : handleKeydown}
	onclick={isSpreadsheet ? undefined : handleGlobalClick}
/>

{#if docsStore.conflict}
	<div
		role="alert"
		class="flex shrink-0 flex-wrap items-center justify-center gap-3 border-b px-4 py-2 text-xs"
		style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary); color: var(--color-text-primary);"
	>
		<span
			>{$i18nText('doc.conflict', {
				p0: String(conflictWho ?? $i18nText('fallback.context.0'))
			})}</span
		>
		<button type="button" class="banner-button" onclick={saveMineAsCopy} disabled={resolving}
			>{$i18nText('web.routes.docs.id.page.svelte.4f98dcf4c5')}</button
		>
		<button type="button" class="banner-button" onclick={loadNewer} disabled={resolving}
			>{$i18nText('web.routes.docs.id.page.svelte.070708ef4d')}</button
		>
	</div>
{:else if docsStore.readOnly}
	<div
		role="status"
		class="shrink-0 border-b px-4 py-1.5 text-center text-xs"
		style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary); color: var(--color-text-secondary);"
	>
		{$i18nText('web.routes.docs.id.page.svelte.19c480c866')}
	</div>
{/if}

{#if isSpreadsheet}
	<SheetEditor
		initialTitle={docsStore.openDoc?.title ??
			$i18nText('web.routes.docs.id.SheetEditor.svelte.1995bdddb1')}
		onSave={(data) => docsStore.saveContent(data)}
	/>
{:else}
	<div
		class="flex h-full flex-col overflow-hidden"
		style="background-color: var(--color-bg-primary); color: var(--color-text-primary);"
	>
		<!-- Combined title + menu bar -->
		<div
			class="shrink-0 border-b"
			style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
		>
			<!-- Title row — hidden in Tauri where macOS title bar shows the doc name -->
			{#if !useNativeMenu}
				<div class="flex items-center gap-2 px-3 pt-1.5 pb-0">
					<button
						onclick={handleBack}
						class="flex h-7 w-7 cursor-pointer items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/5"
						title={$i18nText('web.routes.docs.id.page.svelte.0f686493b2')}
						style="color: var(--color-text-secondary);"
					>
						<svg
							class="h-4 w-4"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} />
						</svg>
					</button>

					<svg
						class="h-5 w-5 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						viewBox="0 0 24 24"
						style="color: var(--color-accent);"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DOCS} />
					</svg>

					{#if editingTitle}
						<input
							bind:this={titleInput}
							bind:value={titleValue}
							onblur={finishEditTitle}
							onkeydown={handleTitleKeydown}
							class="min-w-0 flex-1 rounded border-none bg-transparent px-1 text-base font-medium outline-none ring-1"
							style="color: var(--color-text-primary); ring-color: var(--color-accent);"
						/>
					{:else}
						<button
							onclick={startEditTitle}
							class="min-w-0 cursor-pointer truncate text-left text-base font-medium hover:underline"
							style="color: var(--color-text-primary);"
							title={$i18nText('web.routes.docs.id.page.svelte.a7242ff618')}
						>
							{docsStore.openDoc?.title ??
								$i18nText('web.lib.components.AgentPanel.svelte.8b73df93a0')}
						</button>
					{/if}

					<span class="ml-auto text-xs" style="color: var(--color-text-tertiary);">
						{formatSaveStatus()}
					</span>
					<button
						onclick={() => window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'))}
						class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.docs.id.page.svelte.7cb7494ee6')}
					>
						<svg
							class="h-4 w-4"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
							<rect x="2" y="6" width="20" height="12" rx="2" />
							<path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
						</svg>
					</button>
				</div>
			{/if}

			<!-- Menu row — hidden when native OS menus are active, but still mounted for download logic -->
			<MenuBar
				hidden={useNativeMenu}
				{editor}
				documentTitle={docsStore.openDoc?.title ??
					$i18nText('web.routes.docs.DocsSidebar.svelte.af2fe70618')}
				{outlineOpen}
				onNewDocument={async () => {
					const doc = await docsStore.createDocument();
					if (doc) openWindow(`/docs/${doc.id}`, { title: doc.title });
				}}
				onSaveVersion={handleSaveVersion}
				onToggleVersions={() => docsStore.toggleVersions()}
				onPrint={handlePrint}
				onTrash={async () => {
					if (docsStore.openDoc) {
						await docsStore.trashDocument(docsStore.openDoc.id);
						handleBack();
					}
				}}
				onToggleOutline={() => (outlineOpen = !outlineOpen)}
				onZoomIn={() => {
					const idx = ZOOM_LEVELS.indexOf(zoomLevel);
					if (idx < ZOOM_LEVELS.length - 1) setZoom(ZOOM_LEVELS[idx + 1]);
				}}
				onZoomOut={() => {
					const idx = ZOOM_LEVELS.indexOf(zoomLevel);
					if (idx > 0) setZoom(ZOOM_LEVELS[idx - 1]);
				}}
				onZoomReset={() => setZoom(100)}
				{pageSizeId}
				pageSizes={PAGE_SIZES}
				onSetPageSize={setPageSize}
				{marginPresetId}
				marginPresets={MARGIN_PRESETS}
				onSetMarginPreset={setMarginPreset}
			/>
		</div>

		<!-- Formatting toolbar -->
		<div
			class="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-3 py-1"
			style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
		>
			<!-- Undo / Redo -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.cd4db2f323')}
				onclick={() => editor?.chain().focus().undo().run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d="M3 10h10a5 5 0 0 1 0 10H9" />
					<path stroke-linecap="round" stroke-linejoin="round" d="M7 6L3 10l4 4" />
				</svg>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.a70c063caf')}
				onclick={() => editor?.chain().focus().redo().run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d="M21 10H11a5 5 0 0 0 0 10h4" />
					<path stroke-linecap="round" stroke-linejoin="round" d="M17 6l4 4-4 4" />
				</svg>
			</button>

			<div class="tb-sep"></div>

			<!-- Heading/Paragraph style dropdown -->
			<div class="dropdown-trigger relative">
				<button
					type="button"
					class="tb-dropdown"
					style="color: var(--color-text-secondary);"
					title={$i18nText('web.routes.docs.id.page.svelte.45d3dd5e09')}
					onclick={() => {
						showHeadingDropdown = !showHeadingDropdown;
						showFontDropdown = false;
						showTextColorPicker = false;
						showHighlightColorPicker = false;
						showLineSpacingDropdown = false;
						showInsertTableDropdown = false;
					}}
				>
					<span class="truncate">{currentHeadingLabel()}</span>
					<svg
						class="h-3 w-3 shrink-0 opacity-60"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" /></svg
					>
				</button>
				{#if showHeadingDropdown}
					<div class="dropdown-menu" style="width: 160px;">
						<button class="dropdown-item" onclick={() => setHeading(0)}>
							<span class="text-sm">{$i18nText('web.routes.docs.id.page.svelte.e909b23789')}</span>
						</button>
						<button class="dropdown-item" onclick={() => setHeading(1)}>
							<span class="text-xl font-bold"
								>{$i18nText('web.routes.docs.id.page.svelte.c215d5ec5e')}</span
							>
						</button>
						<button class="dropdown-item" onclick={() => setHeading(2)}>
							<span class="text-lg font-semibold"
								>{$i18nText('web.routes.docs.id.page.svelte.9eb2f751f9')}</span
							>
						</button>
						<button class="dropdown-item" onclick={() => setHeading(3)}>
							<span class="text-base font-semibold"
								>{$i18nText('web.routes.docs.id.page.svelte.8e1e87ebab')}</span
							>
						</button>
					</div>
				{/if}
			</div>

			<div class="tb-sep"></div>

			<!-- Font family dropdown -->
			<div class="dropdown-trigger relative">
				<button
					type="button"
					class="tb-dropdown"
					style="color: var(--color-text-secondary); min-width: 100px;"
					title={$i18nText('web.routes.docs.id.page.svelte.f69d0f1a60')}
					onclick={() => {
						showFontDropdown = !showFontDropdown;
						showHeadingDropdown = false;
						showTextColorPicker = false;
						showHighlightColorPicker = false;
						showLineSpacingDropdown = false;
						showInsertTableDropdown = false;
					}}
				>
					<span class="truncate">{currentFontFamily()}</span>
					<svg
						class="h-3 w-3 shrink-0 opacity-60"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" /></svg
					>
				</button>
				{#if showFontDropdown}
					<div class="dropdown-menu" style="width: 180px;">
						{#each FONTS as font (font.value)}
							<button
								class="dropdown-item"
								style="font-family: {font.value};"
								onclick={() => setFontFamily(font.value)}
							>
								{font.label}
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<div class="tb-sep"></div>

			<!-- Font size with -/+ -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.f0320ea231')}
				onclick={() => adjustFontSize(-1)}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"><path d="M5 12h14" /></svg
				>
			</button>
			<span
				class="inline-flex h-7 min-w-[2rem] items-center justify-center rounded border px-1 text-xs"
				style="border-color: var(--color-border-secondary); color: var(--color-text-secondary);"
			>
				{currentFontSize()}
			</span>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.ee4ba0081d')}
				onclick={() => adjustFontSize(1)}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg
				>
			</button>

			<div class="tb-sep"></div>

			<!-- Bold, Italic, Underline, Strikethrough -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('bold'))}
				title={$i18nText('web.routes.docs.id.page.svelte.1a981421b2')}
				onclick={() => editor?.chain().focus().toggleBold().run()}
			>
				<span class="text-sm font-bold">B</span>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('italic'))}
				title={$i18nText('web.routes.docs.id.page.svelte.faf65cd630')}
				onclick={() => editor?.chain().focus().toggleItalic().run()}
			>
				<span class="text-sm italic">I</span>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('underline'))}
				title={$i18nText('web.routes.docs.id.page.svelte.d488d85305')}
				onclick={() => editor?.chain().focus().toggleUnderline().run()}
			>
				<span class="text-sm underline">U</span>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('strike'))}
				title={$i18nText('web.routes.docs.id.page.svelte.eca0e737ec')}
				onclick={() => editor?.chain().focus().toggleStrike().run()}
			>
				<span class="text-sm line-through">S</span>
			</button>

			<!-- Subscript / Superscript -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('subscript'))}
				title={$i18nText('web.routes.docs.id.page.svelte.bc738f9597')}
				onclick={() => editor?.chain().focus().toggleSubscript().run()}
			>
				<span class="text-xs">X<sub class="text-[9px]">2</sub></span>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('superscript'))}
				title={$i18nText('web.routes.docs.id.page.svelte.f9ded3ffb1')}
				onclick={() => editor?.chain().focus().toggleSuperscript().run()}
			>
				<span class="text-xs">X<sup class="text-[9px]">2</sup></span>
			</button>

			<div class="tb-sep"></div>

			<!-- Text color -->
			<div class="dropdown-trigger relative">
				<button
					type="button"
					class="tb-btn relative"
					style={btnStyle()}
					title={$i18nText('web.routes.docs.id.page.svelte.d6e5bd7d04')}
					onclick={() => {
						showTextColorPicker = !showTextColorPicker;
						showHighlightColorPicker = false;
						showHeadingDropdown = false;
						showFontDropdown = false;
						showLineSpacingDropdown = false;
						showInsertTableDropdown = false;
					}}
				>
					<svg
						class="h-4 w-4"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
					>
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							d="M9 20h6M12 4l-5 12h2.5l1-3h3l1 3H17L12 4z"
						/>
					</svg>
					<div
						class="absolute bottom-0.5 left-1 right-1 h-0.5 rounded"
						style="background-color: {editor?.getAttributes('textStyle').color || 'currentColor'};"
					></div>
				</button>
				{#if showTextColorPicker}
					<div class="dropdown-menu p-2" style="width: 220px;">
						<div class="mb-1 text-xs font-medium" style="color: var(--color-text-tertiary);">
							{$i18nText('web.routes.docs.id.page.svelte.67be10c353')}
						</div>
						<div class="grid grid-cols-10 gap-0.5">
							{#each TEXT_COLORS as color (color)}
								<button
									class="h-5 w-5 cursor-pointer rounded-sm border hover:scale-110"
									style="background-color: {color}; border-color: {color === '#ffffff'
										? 'var(--color-border-primary)'
										: color};"
									title={color}
									onclick={() => setTextColor(color)}
								></button>
							{/each}
						</div>
					</div>
				{/if}
			</div>

			<!-- Highlight color -->
			<div class="dropdown-trigger relative">
				<button
					type="button"
					class="tb-btn relative"
					style={btnStyle(isActive('highlight'))}
					title={$i18nText('web.routes.docs.id.page.svelte.253ffde692')}
					onclick={() => {
						showHighlightColorPicker = !showHighlightColorPicker;
						showTextColorPicker = false;
						showHeadingDropdown = false;
						showFontDropdown = false;
						showLineSpacingDropdown = false;
						showInsertTableDropdown = false;
					}}
				>
					<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none">
						<path
							d="M15.243 3.515l5.242 5.242-9.9 9.9H5.344v-5.242l9.9-9.9z"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						/>
						<path d="M3 21h18" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
					</svg>
					<div
						class="absolute bottom-0.5 left-1 right-1 h-0.5 rounded"
						style="background-color: {editor?.getAttributes('highlight').color || '#ffff00'};"
					></div>
				</button>
				{#if showHighlightColorPicker}
					<div class="dropdown-menu p-2" style="width: 180px;">
						<div class="mb-1 text-xs font-medium" style="color: var(--color-text-tertiary);">
							{$i18nText('web.routes.docs.id.page.svelte.5bffaec560')}
						</div>
						<div class="grid grid-cols-7 gap-1">
							{#each HIGHLIGHT_COLORS as color (color)}
								<button
									class="h-5 w-5 cursor-pointer rounded-sm border hover:scale-110"
									style="background-color: {color === 'transparent'
										? 'var(--color-bg-primary)'
										: color}; border-color: var(--color-border-primary);"
									title={color === 'transparent' ? $i18nText('context.b7fa1bba3f03d066') : color}
									onclick={() => setHighlightColor(color)}
								>
									{#if color === 'transparent'}
										<svg class="h-full w-full" viewBox="0 0 20 20"
											><line x1="0" y1="20" x2="20" y2="0" stroke="red" stroke-width="2" /></svg
										>
									{/if}
								</button>
							{/each}
						</div>
					</div>
				{/if}
			</div>

			<div class="tb-sep"></div>

			<!-- Link -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('link'))}
				title={$i18nText('web.routes.docs.id.page.svelte.030b23489c')}
				onclick={handleInsertLink}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m9.86-2.54a4.5 4.5 0 00-6.364-6.364L4.5 8.25a4.5 4.5 0 001.242 7.244"
					/>
				</svg>
			</button>

			<!-- Image -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.98e6ee7085')}
				onclick={handleInsertImage}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0 0 22.5 18.75V5.25A2.25 2.25 0 0 0 20.25 3H3.75A2.25 2.25 0 0 0 1.5 5.25v13.5A2.25 2.25 0 0 0 3.75 21z"
					/>
				</svg>
			</button>

			<div class="tb-sep"></div>

			<!-- Alignment -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(
					isActive('paragraph', { textAlign: 'left' }) || isActive('heading', { textAlign: 'left' })
				)}
				title={$i18nText('web.routes.docs.id.page.svelte.ea681bf490')}
				onclick={() => editor?.chain().focus().setTextAlign('left').run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M3 6h18M3 10h12M3 14h18M3 18h12" />
				</svg>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(
					isActive('paragraph', { textAlign: 'center' }) ||
						isActive('heading', { textAlign: 'center' })
				)}
				title={$i18nText('web.routes.docs.id.page.svelte.20c8e9f39d')}
				onclick={() => editor?.chain().focus().setTextAlign('center').run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M3 6h18M6 10h12M3 14h18M6 18h12" />
				</svg>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(
					isActive('paragraph', { textAlign: 'right' }) ||
						isActive('heading', { textAlign: 'right' })
				)}
				title={$i18nText('web.routes.docs.id.page.svelte.a59288ee84')}
				onclick={() => editor?.chain().focus().setTextAlign('right').run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M3 6h18M9 10h12M3 14h18M9 18h12" />
				</svg>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(
					isActive('paragraph', { textAlign: 'justify' }) ||
						isActive('heading', { textAlign: 'justify' })
				)}
				title={$i18nText('web.routes.docs.id.page.svelte.a6c4303f2e')}
				onclick={() => editor?.chain().focus().setTextAlign('justify').run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M3 6h18M3 10h18M3 14h18M3 18h18" />
				</svg>
			</button>

			<div class="tb-sep"></div>

			<!-- Line spacing -->
			<div class="dropdown-trigger relative">
				<button
					type="button"
					class="tb-btn"
					style={btnStyle()}
					title={$i18nText('web.routes.docs.id.page.svelte.f631ede03f')}
					onclick={() => {
						showLineSpacingDropdown = !showLineSpacingDropdown;
						showHeadingDropdown = false;
						showFontDropdown = false;
						showTextColorPicker = false;
						showHighlightColorPicker = false;
						showInsertTableDropdown = false;
					}}
				>
					<svg
						class="h-4 w-4"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
					>
						<path stroke-linecap="round" d="M8 6h13M8 12h13M8 18h13" />
						<path stroke-linecap="round" stroke-linejoin="round" d="M3 10l2-4 2 4M3 14l2 4 2-4" />
					</svg>
				</button>
				{#if showLineSpacingDropdown}
					<div class="dropdown-menu" style="width: 120px;">
						{#each LINE_SPACINGS as ls (ls.value)}
							<button
								class="dropdown-item text-sm"
								onclick={() => {
									if (editor) {
										editor.chain().focus().setLineHeight(ls.value).run();
									}
									showLineSpacingDropdown = false;
								}}
							>
								{ls.label}
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<div class="tb-sep"></div>

			<!-- Lists -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('bulletList'))}
				title={$i18nText('web.routes.docs.id.page.svelte.ec4a55c14f')}
				onclick={() => editor?.chain().focus().toggleBulletList().run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M8 6h13M8 12h13M8 18h13" />
					<circle cx="4" cy="6" r="1" fill="currentColor" />
					<circle cx="4" cy="12" r="1" fill="currentColor" />
					<circle cx="4" cy="18" r="1" fill="currentColor" />
				</svg>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('orderedList'))}
				title={$i18nText('web.routes.docs.id.page.svelte.15b9006379')}
				onclick={() => editor?.chain().focus().toggleOrderedList().run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M10 6h11M10 12h11M10 18h11" />
					<text x="2" y="8" font-size="7" fill="currentColor" stroke="none" font-family="sans-serif"
						>1</text
					>
					<text
						x="2"
						y="14"
						font-size="7"
						fill="currentColor"
						stroke="none"
						font-family="sans-serif">2</text
					>
					<text
						x="2"
						y="20"
						font-size="7"
						fill="currentColor"
						stroke="none"
						font-family="sans-serif">3</text
					>
				</svg>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('taskList'))}
				title={$i18nText('web.routes.docs.id.page.svelte.0b5efa3e3a')}
				onclick={() => editor?.chain().focus().toggleTaskList().run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<rect
						x="3"
						y="4"
						width="4"
						height="4"
						rx="0.5"
						stroke="currentColor"
						stroke-width="1.5"
						fill="none"
					/>
					<path stroke-linecap="round" d="M10 6h11" />
					<rect
						x="3"
						y="10"
						width="4"
						height="4"
						rx="0.5"
						stroke="currentColor"
						stroke-width="1.5"
						fill="none"
					/>
					<path stroke-linecap="round" stroke-linejoin="round" d="M4 12l1.5 1.5L7 11" />
					<path stroke-linecap="round" d="M10 12h11" />
					<rect
						x="3"
						y="16"
						width="4"
						height="4"
						rx="0.5"
						stroke="currentColor"
						stroke-width="1.5"
						fill="none"
					/>
					<path stroke-linecap="round" d="M10 18h11" />
				</svg>
			</button>

			<div class="tb-sep"></div>

			<!-- Indent decrease / increase -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.7745e2d02f')}
				onclick={() => editor?.chain().focus().liftListItem('listItem').run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M21 6H11M21 12H11M21 18H11M7 8L3 12l4 4" />
				</svg>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.cf18fa13b9')}
				onclick={() => editor?.chain().focus().sinkListItem('listItem').run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M21 6H11M21 12H11M21 18H11M3 8l4 4-4 4" />
				</svg>
			</button>

			<div class="tb-sep"></div>

			<!-- Blockquote -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('blockquote'))}
				title={$i18nText('web.routes.docs.id.page.svelte.15bcce141a')}
				onclick={() => editor?.chain().focus().toggleBlockquote().run()}
			>
				<svg class="h-4 w-4" fill="currentColor" viewBox="0 0 24 24">
					<path
						d="M4.583 17.321C3.553 16.227 3 15 3 13.011c0-3.5 2.457-6.637 6.03-8.188l.893 1.378c-3.335 1.804-3.987 4.145-4.247 5.621.537-.278 1.24-.375 1.929-.311 1.804.167 3.226 1.648 3.226 3.489a3.5 3.5 0 01-3.5 3.5c-1.073 0-2.099-.49-2.748-1.179zm10 0C13.553 16.227 13 15 13 13.011c0-3.5 2.457-6.637 6.03-8.188l.893 1.378c-3.335 1.804-3.987 4.145-4.247 5.621.537-.278 1.24-.375 1.929-.311 1.804.167 3.226 1.648 3.226 3.489a3.5 3.5 0 01-3.5 3.5c-1.073 0-2.099-.49-2.748-1.179z"
					/>
				</svg>
			</button>

			<!-- Code / Code block -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('code'))}
				title={$i18nText('web.routes.docs.id.page.svelte.2ec37236b2')}
				onclick={() => editor?.chain().focus().toggleCode().run()}
			>
				<span class="font-mono text-xs">&lt;/&gt;</span>
			</button>
			<button
				type="button"
				class="tb-btn"
				style={btnStyle(isActive('codeBlock'))}
				title={$i18nText('web.routes.docs.id.page.svelte.dfda4a27df')}
				onclick={() => editor?.chain().focus().toggleCodeBlock().run()}
			>
				<span class="font-mono text-[10px]">{'{ }'}</span>
			</button>

			<!-- Horizontal rule -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.9955ac186a')}
				onclick={() => editor?.chain().focus().setHorizontalRule().run()}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" d="M3 12h18" />
				</svg>
			</button>

			<div class="tb-sep"></div>

			<!-- Insert table -->
			<div class="dropdown-trigger relative">
				<button
					type="button"
					class="tb-btn"
					style={btnStyle()}
					title={$i18nText('web.routes.docs.id.page.svelte.5ff02662ad')}
					onclick={() => {
						showInsertTableDropdown = !showInsertTableDropdown;
						showHeadingDropdown = false;
						showFontDropdown = false;
						showTextColorPicker = false;
						showHighlightColorPicker = false;
						showLineSpacingDropdown = false;
					}}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<rect x="3" y="3" width="18" height="18" rx="2" />
						<path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
					</svg>
				</button>
				{#if showInsertTableDropdown}
					<div class="dropdown-menu p-2" style="width: 140px;">
						<div class="mb-1 text-xs font-medium" style="color: var(--color-text-tertiary);">
							{$i18nText('web.routes.docs.id.page.svelte.7b8a3e29a8')}
						</div>
						<div class="flex flex-col gap-1">
							<button class="dropdown-item text-sm" onclick={() => insertTable(2, 2)}>2 × 2</button>
							<button class="dropdown-item text-sm" onclick={() => insertTable(3, 3)}>3 × 3</button>
							<button class="dropdown-item text-sm" onclick={() => insertTable(4, 4)}>4 × 4</button>
							<button class="dropdown-item text-sm" onclick={() => insertTable(3, 2)}>3 × 2</button>
							<button class="dropdown-item text-sm" onclick={() => insertTable(2, 4)}>2 × 4</button>
						</div>
					</div>
				{/if}
			</div>

			<!-- Clear formatting -->
			<button
				type="button"
				class="tb-btn"
				style={btnStyle()}
				title={$i18nText('web.routes.docs.id.page.svelte.236a887964')}
				onclick={clearFormatting}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M12 4l-4 16M8 4h8M6 20h8M17 4l4 4-4 4"
					/>
				</svg>
			</button>
		</div>

		<!-- Editor + sidebars -->
		<div class="flex flex-1 overflow-hidden">
			<!-- Document outline sidebar -->
			{#if outlineOpen}
				<aside
					class="flex h-full w-56 shrink-0 flex-col border-r overflow-hidden"
					style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
				>
					<div
						class="flex items-center justify-between border-b px-4 py-3"
						style="border-color: var(--color-border-primary);"
					>
						<span class="text-sm font-medium"
							>{$i18nText('web.routes.docs.id.page.svelte.827012f549')}</span
						>
						<button
							onclick={() => (outlineOpen = false)}
							class="cursor-pointer text-xs"
							style="color: var(--color-text-tertiary);"
						>
							{$i18nText('web.routes.docs.id.page.svelte.0e53627490')}
						</button>
					</div>
					<div class="flex-1 overflow-y-auto py-2">
						{#if outline.length === 0}
							<div class="px-4 py-4 text-center text-xs" style="color: var(--color-text-tertiary);">
								<p class="italic">{$i18nText('web.routes.docs.id.page.svelte.14e610655b')}</p>
							</div>
						{:else}
							{#each outline as item (item.pos)}
								<button
									onclick={() => scrollToHeading(item.pos)}
									class="w-full cursor-pointer truncate px-4 py-1 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
									style="padding-left: {12 +
										(item.level - 1) * 16}px; color: var(--color-text-secondary);"
									title={item.text}
								>
									{item.text}
								</button>
							{/each}
						{/if}
					</div>
				</aside>
			{/if}

			<!-- Editor area — pagination extension handles page layout -->
			<div class="docs-canvas flex-1 overflow-y-auto">
				<div
					class="docs-zoom-container"
					style="transform: scale({zoomLevel / 100}); transform-origin: top center;"
				>
					<div bind:this={editorEl} class="docs-editor"></div>
				</div>
			</div>

			<!-- Version history panel -->
			{#if docsStore.versionsOpen}
				<aside
					class="flex h-full w-72 shrink-0 flex-col border-l overflow-hidden"
					style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
				>
					<div
						class="flex items-center justify-between border-b px-4 py-3"
						style="border-color: var(--color-border-primary);"
					>
						<span class="text-sm font-medium"
							>{$i18nText('web.routes.docs.id.page.svelte.634c471bfa')}</span
						>
						<button
							onclick={() => docsStore.toggleVersions()}
							class="cursor-pointer text-xs"
							style="color: var(--color-text-tertiary);"
						>
							{$i18nText('web.routes.docs.id.page.svelte.08bb1be563')}
						</button>
					</div>
					<div class="flex-1 overflow-y-auto">
						{#if docsStore.versions.length === 0}
							<div class="px-4 py-6 text-center text-sm" style="color: var(--color-text-tertiary);">
								{$i18nText('web.routes.docs.id.page.svelte.97696c7ee0')}
							</div>
						{:else}
							{#each docsStore.versions as version (version.id)}
								<div
									class="flex items-center justify-between border-b px-4 py-3"
									style="border-color: var(--color-border-primary);"
								>
									<div class="min-w-0">
										<div
											class="truncate text-sm font-medium"
											style="color: var(--color-text-primary);"
										>
											{version.name || $i18nText('fallback.context.1')}
										</div>
										<div class="text-xs" style="color: var(--color-text-tertiary);">
											{new Date(version.created_at).toLocaleString($languageLocale)}
										</div>
									</div>
									<button
										onclick={() => docsStore.restoreVersion(version.id)}
										class="cursor-pointer text-xs font-medium"
										style="color: var(--color-accent);"
									>
										{$i18nText('web.routes.docs.id.page.svelte.c75106e996')}
									</button>
								</div>
							{/each}
						{/if}
					</div>
				</aside>
			{/if}
		</div>
	</div>

	<!-- Link dialog -->
	{#if linkDialogOpen}
		<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
			<div
				class="w-96 rounded-xl border p-4 shadow-xl"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<h3 class="mb-3 text-sm font-medium" style="color: var(--color-text-primary);">
					{$i18nText('web.routes.docs.id.page.svelte.601139d20e')}
				</h3>
				<input
					bind:value={linkUrl}
					placeholder="https://..."
					class="mb-3 w-full rounded-lg border px-3 py-2 text-sm outline-none"
					style="
					border-color: var(--color-border-primary);
					background-color: var(--color-bg-secondary);
					color: var(--color-text-primary);
				"
					onkeydown={(e) => {
						if (e.key === 'Enter') applyLink();
						if (e.key === 'Escape') linkDialogOpen = false;
					}}
				/>
				<div class="flex justify-end gap-2">
					<button
						onclick={() => (linkDialogOpen = false)}
						class="cursor-pointer rounded-lg px-3 py-1.5 text-sm"
						style="color: var(--color-text-secondary);"
					>
						{$i18nText('web.routes.docs.id.page.svelte.726d5d0e19')}
					</button>
					<button
						onclick={applyLink}
						class="cursor-pointer rounded-lg px-3 py-1.5 text-sm font-medium"
						style="background-color: var(--color-accent); color: white;"
					>
						{$i18nText('web.routes.docs.id.page.svelte.8df8512eb1')}
					</button>
				</div>
			</div>
		</div>
	{/if}

	<ShortcutsModal groups={docsEditorShortcutGroups} />
{/if}

<style>
	.banner-button {
		border: 1px solid var(--color-border-primary);
		border-radius: 6px;
		padding: 2px 10px;
		cursor: pointer;
		background: var(--color-bg-primary);
	}
	.banner-button:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	.banner-button:disabled {
		opacity: 0.5;
	}
	/* Toolbar button base */
	:global(.tb-btn) {
		display: flex;
		height: 1.75rem;
		min-width: 1.75rem;
		cursor: pointer;
		align-items: center;
		justify-content: center;
		border-radius: 0.25rem;
		padding: 0 0.25rem;
		border: none;
		background: transparent;
	}
	:global(.tb-btn:hover) {
		background-color: var(--color-bg-hover);
	}

	/* Toolbar dropdown button */
	:global(.tb-dropdown) {
		display: flex;
		height: 1.75rem;
		cursor: pointer;
		align-items: center;
		gap: 0.25rem;
		border-radius: 0.25rem;
		padding: 0 0.5rem;
		font-size: 0.75rem;
		border: none;
		background: transparent;
	}
	:global(.tb-dropdown:hover) {
		background-color: var(--color-bg-hover);
	}

	/* Separator */
	:global(.tb-sep) {
		width: 1px;
		height: 1rem;
		margin: 0 0.125rem;
		background-color: var(--color-border-secondary);
	}

	/* Dropdown menu */
	:global(.dropdown-menu) {
		position: absolute;
		top: 100%;
		left: 0;
		z-index: 50;
		margin-top: 0.25rem;
		border-radius: 0.5rem;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
		max-height: 300px;
		overflow-y: auto;
	}

	:global(.dropdown-item) {
		display: block;
		width: 100%;
		cursor: pointer;
		padding: 0.375rem 0.75rem;
		text-align: left;
		border: none;
		background: transparent;
		color: var(--color-text-primary);
	}
	:global(.dropdown-item:hover) {
		background-color: var(--color-bg-hover);
	}

	/* Page canvas — grey background */
	:global(.docs-canvas) {
		background-color: #e8eaed;
		padding: 1.5rem 2rem 2rem;
		display: flex;
		justify-content: center;
	}
	:global([data-theme='dark'] .docs-canvas) {
		background-color: #202124;
	}

	/* Let pagination extension control page width; center it */
	:global(.docs-editor) {
		width: 100%;
	}
	:global(.docs-editor .tiptap) {
		outline: none;
		overflow: hidden;
		margin: 0 auto;
	}

	/* Page content area — white background */
	:global(.docs-editor .tiptap.rm-with-pagination) {
		background-color: #ffffff;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
	}
	:global([data-theme='dark'] .docs-editor .tiptap.rm-with-pagination) {
		background-color: var(--color-bg-primary);
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
	}

	/* Each page section (between breaks) — white background */
	:global(.docs-editor .rm-with-pagination .page) {
		background-color: #ffffff;
	}
	:global([data-theme='dark'] .docs-editor .rm-with-pagination .page) {
		background-color: var(--color-bg-primary);
	}

	/* Page gap matches canvas background */
	:global(.docs-editor .rm-pagination-gap) {
		background-color: #e8eaed !important;
		border-color: #d0d0d0 !important;
	}
	:global([data-theme='dark'] .docs-editor .rm-pagination-gap) {
		background-color: #202124 !important;
		border-color: var(--color-border-primary) !important;
	}

	/* Page break container — no white background leak */
	:global(.docs-editor .rm-page-break) {
		background-color: transparent;
	}

	:global(.docs-editor .tiptap p.is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		float: left;
		color: var(--color-text-tertiary);
		pointer-events: none;
		height: 0;
	}

	:global(.docs-editor .tiptap h1) {
		font-size: 2em;
		font-weight: 700;
		margin: 0.4em 0 0.2em;
		line-height: 1.2;
	}

	:global(.docs-editor .tiptap h2) {
		font-size: 1.5em;
		font-weight: 600;
		margin: 0.35em 0 0.15em;
		line-height: 1.25;
	}

	:global(.docs-editor .tiptap h3) {
		font-size: 1.17em;
		font-weight: 600;
		margin: 0.3em 0 0.1em;
		line-height: 1.3;
	}

	:global(.docs-editor .tiptap p) {
		margin: 0.15em 0;
		line-height: 1.35;
	}

	:global(.docs-editor .tiptap ul),
	:global(.docs-editor .tiptap ol) {
		padding-left: 1.5em;
		margin: 0.15em 0;
	}

	:global(.docs-editor .tiptap ul) {
		list-style-type: disc;
	}

	:global(.docs-editor .tiptap ol) {
		list-style-type: decimal;
	}

	:global(.docs-editor .tiptap li) {
		margin: 0.1em 0;
	}

	:global(.docs-editor .tiptap blockquote) {
		border-left: 3px solid var(--color-border-secondary);
		padding-left: 1em;
		margin: 0.3em 0;
		color: var(--color-text-secondary);
	}

	:global(.docs-editor .tiptap code) {
		background-color: var(--color-bg-tertiary);
		border-radius: 3px;
		padding: 0.15em 0.3em;
		font-size: 0.9em;
	}

	:global(.docs-editor .tiptap pre) {
		background-color: var(--color-bg-tertiary);
		border-radius: 6px;
		padding: 0.5em 0.75em;
		margin: 0.25em 0;
		overflow-x: auto;
	}

	:global(.docs-editor .tiptap pre code) {
		background: none;
		padding: 0;
		font-size: 0.875em;
	}

	:global(.docs-editor .tiptap a) {
		color: var(--color-accent);
		text-decoration: underline;
		cursor: pointer;
	}

	:global(.docs-editor .tiptap img) {
		max-width: 100%;
		height: auto;
		border-radius: 6px;
		margin: 0.25em 0;
	}

	:global(.docs-editor .tiptap table) {
		border-collapse: collapse;
		width: 100%;
		max-width: 100%;
		margin: 0.25em 0;
		word-wrap: break-word;
	}

	/* Override pagination plugin's destructive table styles that break grid layout */
	:global(.docs-editor .tiptap table.table-plus tbody > tr) {
		display: grid !important;
		grid-template-columns: var(--cell-percentage) !important;
	}

	:global(.docs-editor .tiptap table.table-plus tbody) {
		display: block !important;
	}

	:global(.docs-editor .tiptap td),
	:global(.docs-editor .tiptap th) {
		border: 1px solid var(--color-border-primary);
		padding: 2px 6px;
		text-align: left;
		vertical-align: middle;
	}

	:global(.docs-editor .tiptap td p),
	:global(.docs-editor .tiptap th p) {
		margin: 0;
		line-height: 1.25;
	}

	:global(.docs-editor .tiptap th) {
		font-weight: 600;
		background-color: var(--color-bg-tertiary);
	}

	:global(.docs-editor .tiptap hr) {
		border: none;
		border-top: 1px solid var(--color-border-primary);
		margin: 1em 0;
	}

	:global(.docs-editor .tiptap strong) {
		font-weight: 600;
	}

	:global(.docs-editor .tiptap em) {
		font-style: italic;
	}

	:global(.docs-editor .tiptap u) {
		text-decoration: underline;
	}

	:global(.docs-editor .tiptap s) {
		text-decoration: line-through;
	}

	:global(.docs-editor .tiptap mark) {
		border-radius: 2px;
		padding: 0.1em 0;
	}

	/* Task list styles */
	:global(.docs-editor .tiptap ul[data-type='taskList']) {
		list-style: none;
		padding-left: 0;
	}

	:global(.docs-editor .tiptap ul[data-type='taskList'] li) {
		display: flex;
		align-items: flex-start;
		gap: 0.5em;
	}

	:global(.docs-editor .tiptap ul[data-type='taskList'] li label) {
		display: flex;
		align-items: center;
		margin-top: 0.2em;
	}

	:global(.docs-editor .tiptap ul[data-type='taskList'] li label input[type='checkbox']) {
		cursor: pointer;
		accent-color: var(--color-accent);
	}

	:global(.docs-editor .tiptap ul[data-type='taskList'] li > div) {
		flex: 1;
	}

	:global(.docs-editor .tiptap ul[data-type='taskList'] li[data-checked='true'] > div) {
		text-decoration: line-through;
		opacity: 0.6;
	}

	:global(.docs-editor .tiptap sub) {
		font-size: 0.75em;
		vertical-align: sub;
	}

	:global(.docs-editor .tiptap sup) {
		font-size: 0.75em;
		vertical-align: super;
	}

	/* Page break node */
	:global(.docs-editor .tiptap div[data-page-break]) {
		page-break-after: always;
		border-top: 1px dashed #b0b0b0;
		margin: 1em 0;
		height: 0;
	}
	:global([data-theme='dark'] .docs-editor .tiptap div[data-page-break]) {
		border-top-color: #555;
	}

	/* Print styles — hide all chrome, show only document content */
	@media print {
		/* Hide everything by default */
		:global(body > *) {
			visibility: hidden !important;
		}

		/* Show only the editor content */
		:global(.docs-editor),
		:global(.docs-editor *) {
			visibility: visible !important;
		}

		/* Position editor at top-left, full width */
		:global(.docs-editor) {
			position: absolute !important;
			top: 0 !important;
			left: 0 !important;
			width: 100% !important;
		}

		/* Reset editor styles for print */
		:global(.docs-editor .tiptap) {
			width: 100% !important;
			box-shadow: none !important;
			border: none !important;
			padding: 0 !important;
			background: white !important;
		}

		/* Remove canvas background */
		:global(.docs-canvas) {
			background: none !important;
			padding: 0 !important;
			overflow: visible !important;
			position: static !important;
		}

		/* Reset zoom */
		:global(.docs-zoom-container) {
			transform: none !important;
			width: 100% !important;
		}

		/* Hide pagination visual elements */
		:global(.rm-pagination-gap) {
			display: none !important;
		}
		:global(.rm-page-header),
		:global(.rm-page-footer),
		:global(.rm-first-page-header) {
			display: none !important;
		}

		/* Page breaks at pagination boundaries */
		:global(.rm-page-break) {
			break-before: page;
		}
		:global(.rm-page-break:first-child) {
			break-before: auto;
		}

		/* Tables: keep rows together */
		:global(tr) {
			break-inside: avoid;
		}

		/* Preserve background colors when printing */
		:global(td),
		:global(th) {
			-webkit-print-color-adjust: exact !important;
			print-color-adjust: exact !important;
		}

		/* Preserve all inline background colors */
		:global(*) {
			-webkit-print-color-adjust: exact !important;
			print-color-adjust: exact !important;
		}

		/* Manual page break node */
		:global(div[data-page-break]) {
			border: none !important;
			margin: 0 !important;
			height: 0 !important;
			break-after: page;
		}

		/* Hide outline sidebar */
		:global(aside) {
			display: none !important;
		}
	}

	@page {
		size: A4;
		margin: 25mm;
	}
</style>
