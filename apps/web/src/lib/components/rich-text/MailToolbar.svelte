<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import type { Snippet } from 'svelte';
	import { ICON_ATTACHMENT } from '$lib/icons.js';
	import ColorPicker from './ColorPicker.svelte';
	import Select from '@faral/ui/Select.svelte';

	let {
		editorDoc = null,
		editorEl = null,
		disabled = false,
		onAttach,
		leftPrefix,
		right
	}: {
		editorDoc?: Document | null;
		editorEl?: HTMLElement | null;
		disabled?: boolean;
		onAttach?: (e?: MouseEvent) => void;
		leftPrefix?: Snippet;
		right?: Snippet;
	} = $props();

	let tick = $state(0);
	let showTextColor = $state(false);
	let showHighlight = $state(false);
	let textColorBtn = $state<HTMLButtonElement | null>(null);
	let highlightBtn = $state<HTMLButtonElement | null>(null);
	let currentTextColor = $state('currentColor');
	let currentHighlight = $state('#ffff00');

	let currentBlockFormat = $derived.by(() => {
		void tick;
		try {
			const val = getDoc().queryCommandValue('formatBlock');
			if (val === 'h1' || val === 'h2' || val === 'h3') return val;
		} catch {
			// No editor document yet: report a paragraph.
		}
		return 'p';
	});
	let savedRange: Range | null = null;

	function saveSelection() {
		const sel = getDoc().getSelection?.() ?? window.getSelection();
		if (sel && sel.rangeCount > 0) savedRange = sel.getRangeAt(0).cloneRange();
	}

	function restoreSelection() {
		if (savedRange && editorEl) {
			editorEl.focus();
			const sel = getDoc().getSelection?.() ?? window.getSelection();
			sel?.removeAllRanges();
			sel?.addRange(savedRange);
		}
	}

	function getDoc(): Document {
		return editorDoc ?? document;
	}

	function exec(cmd: string, value?: string) {
		if (disabled || !editorEl) return;
		editorEl.focus();
		getDoc().execCommand(cmd, false, value);
		tick++;
	}

	function isActive(cmd: string): boolean {
		void tick;
		try {
			return getDoc().queryCommandState(cmd);
		} catch {
			return false;
		}
	}

	$effect(() => {
		const handler = () => {
			tick++;
		};
		const doc = getDoc();
		doc.addEventListener('selectionchange', handler);
		return () => doc.removeEventListener('selectionchange', handler);
	});

	// Icon button helper type
	interface Btn {
		cmd?: string;
		title: string;
		icon: string;
		action?: () => void;
		activeCmd?: string;
	}

	const formatBtns: Btn[] = $derived([
		{
			cmd: 'bold',
			title: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.64c46c3fd3'),
			icon: 'M6 4h8a4 4 0 014 4 4 4 0 01-4 4H6zM6 12h9a4 4 0 014 4 4 4 0 01-4 4H6z'
		},
		{
			cmd: 'italic',
			title: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.8e59fcb2e8'),
			icon: 'M19 4h-9M14 20H5M15 4L9 20'
		},
		{
			cmd: 'underline',
			title: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.f0c7a650e0'),
			icon: 'M6 3v7a6 6 0 006 6 6 6 0 006-6V3M4 21h16'
		},
		{
			cmd: 'strikeThrough',
			title: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.4a16ef296c'),
			icon: 'M16 4c-.5-.5-2.2-1.4-4-1.4-2.5 0-4 1.3-4 3 0 4.5 12 2.7 12 7 0 2-2 3.5-5 3.5-2 0-3.7-.7-5-2M2 12h20'
		}
	]);
</script>

<div class="flex items-center gap-0.5 overflow-x-auto px-3 py-0.5" style="scrollbar-width: none;">
	<!-- Undo / Redo -->
	<button
		type="button"
		onclick={() => exec('undo')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.80178da9e4')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path
				stroke-linecap="round"
				stroke-linejoin="round"
				d="M3 10h10a5 5 0 015 5v2M3 10l4-4M3 10l4 4"
			/>
		</svg>
	</button>
	<button
		type="button"
		onclick={() => exec('redo')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.a37f6219b3')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path
				stroke-linecap="round"
				stroke-linejoin="round"
				d="M21 10H11a5 5 0 00-5 5v2M21 10l-4-4M21 10l-4 4"
			/>
		</svg>
	</button>

	<div class="sep"></div>

	<!-- Heading / Paragraph -->
	<Select
		value={currentBlockFormat}
		onchange={(v) => {
			if (v) exec('formatBlock', v);
		}}
		variant="ghost"
		keepFocus
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.16af5f88ea')}
		{disabled}
		style="height: 28px; font-size: 12px; color: var(--color-text-tertiary); --select-padding: 0 6px; --select-radius: 4px;"
		options={[
			{
				value: 'p',
				label: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.ecb6a91b29')
			},
			{
				value: 'h1',
				label: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.83fe33e68a')
			},
			{
				value: 'h2',
				label: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.ad9860bf25')
			},
			{
				value: 'h3',
				label: $i18nText('web.lib.components.rich.text.MailToolbar.svelte.7fc867abff')
			}
		]}
	/>

	{#if leftPrefix}
		{@render leftPrefix()}
	{/if}

	<!-- Bold / Italic / Underline / Strike -->
	{#each formatBtns as btn}
		<button
			type="button"
			onclick={() => btn.cmd && exec(btn.cmd)}
			class="toolbar-btn"
			class:active={btn.cmd ? isActive(btn.cmd) : false}
			title={btn.title}
			{disabled}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={btn.icon} />
			</svg>
		</button>
	{/each}

	<!-- Text color -->
	<button
		bind:this={textColorBtn}
		type="button"
		onclick={() => {
			saveSelection();
			showTextColor = !showTextColor;
			showHighlight = false;
		}}
		class="toolbar-btn relative"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.9f8b464738')}
		{disabled}
	>
		<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
			<path stroke-linecap="round" stroke-linejoin="round" d="M5 21h14M9 4h6l5 12H4L9 4z" />
		</svg>
		<div
			class="absolute bottom-0 left-1 right-1 h-1 rounded-sm"
			style="background: {currentTextColor};"
		></div>
	</button>
	{#if showTextColor && textColorBtn}
		<ColorPicker
			anchorEl={textColorBtn}
			onselect={(c) => {
				currentTextColor = c;
				restoreSelection();
				exec('foreColor', c);
			}}
			onclose={() => (showTextColor = false)}
		/>
	{/if}

	<!-- Highlight -->
	<button
		bind:this={highlightBtn}
		type="button"
		onclick={() => {
			saveSelection();
			showHighlight = !showHighlight;
			showTextColor = false;
		}}
		class="toolbar-btn relative"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.80f0f14495')}
		{disabled}
	>
		<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
			<path
				stroke-linecap="round"
				stroke-linejoin="round"
				d="M12 20h9M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"
			/>
		</svg>
		<div
			class="absolute bottom-0 left-1 right-1 h-1 rounded-sm"
			style="background: {currentHighlight};"
		></div>
	</button>
	{#if showHighlight && highlightBtn}
		<ColorPicker
			anchorEl={highlightBtn}
			onselect={(c) => {
				currentHighlight = c;
				restoreSelection();
				exec('hiliteColor', c);
			}}
			onclose={() => (showHighlight = false)}
		/>
	{/if}

	<div class="sep"></div>

	<!-- Alignment -->
	<button
		type="button"
		onclick={() => exec('justifyLeft')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.747c4d6a1f')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" d="M3 6h18M3 12h12M3 18h16" />
		</svg>
	</button>
	<button
		type="button"
		onclick={() => exec('justifyCenter')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.de88a6204d')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" d="M3 6h18M6 12h12M4 18h16" />
		</svg>
	</button>
	<button
		type="button"
		onclick={() => exec('justifyRight')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.e57ab130b2')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" d="M3 6h18M9 12h12M5 18h16" />
		</svg>
	</button>

	<div class="sep"></div>

	<!-- Lists -->
	<button
		type="button"
		onclick={() => exec('insertUnorderedList')}
		class="toolbar-btn"
		class:active={isActive('insertUnorderedList')}
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.971d963be7')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
		</svg>
	</button>
	<button
		type="button"
		onclick={() => exec('insertOrderedList')}
		class="toolbar-btn"
		class:active={isActive('insertOrderedList')}
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.62b50ca8dd')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path
				stroke-linecap="round"
				d="M10 6h11M10 12h11M10 18h11M3 5l2 1V11M3 11h4M3 14.5c0-.8.7-1.5 1.5-1.5s1.5.7 1.5 1.5c0 .6-.4 1.1-.9 1.4L3 18h4"
			/>
		</svg>
	</button>

	<!-- Indent / Outdent -->
	<button
		type="button"
		onclick={() => exec('indent')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.4000cf7f2f')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" d="M12 6h9M12 12h9M12 18h9M3 6l4 3-4 3" />
		</svg>
	</button>
	<button
		type="button"
		onclick={() => exec('outdent')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.25cb8951c1')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" d="M12 6h9M12 12h9M12 18h9M7 6L3 9l4 3" />
		</svg>
	</button>

	<!-- Horizontal rule -->
	<button
		type="button"
		onclick={() => exec('insertHorizontalRule')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.b807bc8514')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" d="M3 12h18" />
		</svg>
	</button>

	<div class="sep"></div>

	<!-- Attach -->
	{#if onAttach}
		<button
			type="button"
			onclick={(e) => onAttach?.(e)}
			class="toolbar-btn"
			title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.20fcc88586')}
			{disabled}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_ATTACHMENT} />
			</svg>
		</button>
	{/if}

	<!-- Remove formatting -->
	<button
		type="button"
		onclick={() => exec('removeFormat')}
		class="toolbar-btn"
		title={$i18nText('web.lib.components.rich.text.MailToolbar.svelte.9495b81610')}
		{disabled}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path
				stroke-linecap="round"
				stroke-linejoin="round"
				d="M14.74 9l-7.19 7.19a2 2 0 102.83 2.83L17.57 12M14.74 9L12 6.26a2 2 0 00-2.83 0L4.93 10.5a2 2 0 000 2.83L7.55 16m7.19-7H19m-8.5 9H19"
			/>
		</svg>
	</button>

	<div class="flex-1"></div>

	{#if right}
		{@render right()}
	{/if}
</div>

<style>
	/* Hide scrollbar */
	div::-webkit-scrollbar {
		display: none;
	}

	.toolbar-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: 4px;
		border: none;
		background: transparent;
		cursor: pointer;
		color: var(--color-text-tertiary);
		transition:
			background-color 80ms ease,
			color 80ms ease;
	}

	.toolbar-btn:hover:not(:disabled) {
		background-color: var(--color-bg-tertiary);
		color: var(--color-text-secondary);
	}

	.toolbar-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}

	.toolbar-btn.active {
		color: var(--color-accent);
		background-color: var(--color-accent-subtle);
	}

	.sep {
		width: 1px;
		height: 16px;
		margin: 0 2px;
		background-color: var(--color-border-secondary);
	}
</style>
