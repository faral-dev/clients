<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import InputDialog from '@faral/ui/InputDialog.svelte';
	import { validateLink } from '$lib/utils/link.js';
	import { onMount, onDestroy } from 'svelte';
	import 'emoji-picker-element';
	import { Editor } from '@tiptap/core';
	import StarterKit from '@tiptap/starter-kit';
	import Link from '@tiptap/extension-link';
	import Placeholder from '@tiptap/extension-placeholder';
	import Mention from '@tiptap/extension-mention';
	import {
		createMentionSuggestion,
		mentionSuggestionActive,
		type MentionContext
	} from '$lib/utils/mention-suggestion.js';
	import RichTextToolbar from '$lib/components/rich-text/RichTextToolbar.svelte';

	let {
		onSend,
		placeholder: placeholderOverride,
		mentionContext
	}: {
		onSend: (html: string) => void;
		placeholder?: string;
		mentionContext?: () => MentionContext;
	} = $props();
	const placeholder = $derived(placeholderOverride ?? $i18nText('default.7e1c90ac9abf54e99826.0'));

	let editorHost = $state<HTMLDivElement | null>(null);
	let editor = $state<Editor | null>(null);
	let editorStateTick = $state(0);
	let showEmojiPicker = $state(false);
	let emojiPickerEl = $state<HTMLDivElement | null>(null);

	function isEmpty(): boolean {
		if (!editor) return true;
		const text = editor.getText().trim();
		return text.length === 0;
	}

	function handleSend() {
		if (!editor || isEmpty()) return;
		const html = editor.getHTML();
		editor.commands.clearContent(true);
		onSend(html);
	}

	function initEditor() {
		if (!editorHost || editor) return;
		editor = new Editor({
			element: editorHost,
			extensions: [
				StarterKit.configure({
					heading: false
				}),
				Link.configure({
					openOnClick: false,
					autolink: true,
					defaultProtocol: 'https'
				}),
				Placeholder.configure({
					placeholder
				}),
				...(mentionContext
					? [
							Mention.configure({
								HTMLAttributes: {
									class: 'mention'
								},
								suggestion: createMentionSuggestion(mentionContext)
							})
						]
					: [])
			],
			content: '',
			editorProps: {
				attributes: {
					class: 'chat-editor',
					style: `color: var(--color-text-primary); font-size: 0.875rem; line-height: 1.46; outline: none; min-height: 36px; max-height: 160px; overflow-y: auto;`
				},
				handleKeyDown(_view, event) {
					// Let the mention suggestion plugin handle keys when active
					if (mentionSuggestionActive) {
						return false;
					}
					if (event.key === 'Enter' && !event.shiftKey) {
						event.preventDefault();
						handleSend();
						return true;
					}
					return false;
				}
			},
			onUpdate({ editor: ed }) {
				editorStateTick += 1;
				void ed;
			},
			onSelectionUpdate({ editor: ed }) {
				editorStateTick += 1;
				void ed;
			}
		});
	}

	function execCmd(run: (ed: Editor) => void) {
		if (!editor) return;
		run(editor);
		editorStateTick += 1;
	}

	// The link dialog: open with the current link, if any. Empty removes the link.
	let linkDialogOpen = $state(false);
	let linkDialogValue = $state('');

	function insertLink() {
		linkDialogValue = (editor?.getAttributes('link').href as string | undefined) ?? '';
		linkDialogOpen = true;
	}

	function applyLink(url: string) {
		execCmd((ed) => {
			if (!url) {
				ed.chain().focus().unsetLink().run();
				return;
			}
			ed.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
		});
	}

	function handleEmojiClick(e: Event) {
		const detail = (e as CustomEvent).detail;
		if (!detail?.unicode || !editor) return;
		editor.chain().focus().insertContent(detail.unicode).run();
		showEmojiPicker = false;
	}

	function handleClickOutside(e: MouseEvent) {
		if (!showEmojiPicker) return;
		const target = e.target as Node;
		if (target instanceof Element && target.closest('[data-chat-emoji-toggle]')) return;
		if (emojiPickerEl?.contains(target)) return;
		showEmojiPicker = false;
	}

	onMount(() => {
		queueMicrotask(() => initEditor());
		document.addEventListener('click', handleClickOutside, true);
	});

	onDestroy(() => {
		editor?.destroy();
		editor = null;
		document.removeEventListener('click', handleClickOutside, true);
	});
</script>

<div class="border-t px-4 py-3" style="border-color: var(--color-border-primary);">
	<div
		class="rounded-lg border"
		style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
	>
		<!-- Editor area -->
		<div bind:this={editorHost} class="chat-editor-host px-3 py-2"></div>

		<!-- Toolbar + Send -->
		<div
			class="flex items-center justify-between border-t px-2 py-1"
			style="border-color: var(--color-border-secondary);"
		>
			<RichTextToolbar
				{editor}
				stateTick={editorStateTick}
				tools={[
					'bold',
					'italic',
					'strike',
					'link',
					'orderedList',
					'bulletList',
					'code',
					'codeBlock',
					'blockquote'
				]}
				onLink={insertLink}
				actions={[
					{
						id: 'emoji',
						title: $i18nText('web.routes.chat.ChatComposer.svelte.d8824ff76c'),
						iconPath:
							'M15.182 15.182a4.5 4.5 0 01-6.364 0M21 12a9 9 0 11-18 0 9 9 0 0118 0zM9.75 9.75c0 .414-.168.75-.375.75S9 10.164 9 9.75 9.168 9 9.375 9s.375.336.375.75zm-.375 0h.008v.015h-.008V9.75zm5.625 0c0 .414-.168.75-.375.75s-.375-.336-.375-.75.168-.75.375-.75.375.336.375.75zm-.375 0h.008v.015h-.008V9.75z',
						variant: 'icon',
						onClick: () => {
							showEmojiPicker = !showEmojiPicker;
						},
						attrs: { 'data-chat-emoji-toggle': 'true' }
					}
				]}
			>
				{#snippet right()}
					<button
						type="button"
						onclick={handleSend}
						class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md disabled:opacity-30"
						style="background-color: var(--color-accent); color: var(--color-text-inverse);"
						title={$i18nText('web.routes.chat.ChatComposer.svelte.167df4db17')}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5"
							/>
						</svg>
					</button>
				{/snippet}
			</RichTextToolbar>
		</div>
	</div>

	<!-- Emoji picker popover -->
	{#if showEmojiPicker}
		<div
			bind:this={emojiPickerEl}
			class="absolute bottom-20 right-4 z-50 rounded-lg border shadow-lg"
			style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
		>
			<emoji-picker onemoji-click={handleEmojiClick}></emoji-picker>
		</div>
	{/if}
</div>

{#if linkDialogOpen}
	<InputDialog
		title={$i18nText('web.routes.chat.ChatComposer.svelte.26e707a05f')}
		label={$i18nText('web.routes.chat.ChatComposer.svelte.73cef910d6')}
		type="url"
		placeholder={$i18nText('web.routes.chat.ChatComposer.svelte.e4dbad7a00')}
		value={linkDialogValue}
		confirmLabel={$i18nText('web.routes.chat.ChatComposer.svelte.1238ce7662')}
		validate={validateLink}
		onconfirm={applyLink}
		oncancel={() => (linkDialogOpen = false)}
		bind:open={linkDialogOpen}
	/>
{/if}

<style>
	:global(.chat-editor-host .ProseMirror) {
		outline: none;
		min-height: 36px;
		max-height: 160px;
		overflow-y: auto;
	}

	:global(.chat-editor-host .ProseMirror p) {
		margin: 0;
	}

	:global(.chat-editor-host .ProseMirror p.is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		float: left;
		color: var(--color-text-tertiary);
		pointer-events: none;
		height: 0;
	}

	:global(.chat-editor-host .ProseMirror code) {
		background-color: var(--color-bg-tertiary);
		border-radius: 3px;
		padding: 0.15em 0.3em;
		font-size: 0.85em;
		font-family: 'JetBrains Mono', 'Berkeley Mono', monospace;
	}

	:global(.chat-editor-host .ProseMirror pre) {
		background-color: var(--color-bg-tertiary);
		border-radius: 6px;
		padding: 0.75em 1em;
		font-family: 'JetBrains Mono', 'Berkeley Mono', monospace;
		font-size: 0.85em;
		overflow-x: auto;
	}

	:global(.chat-editor-host .ProseMirror pre code) {
		background: none;
		padding: 0;
		border-radius: 0;
	}

	:global(.chat-editor-host .ProseMirror blockquote) {
		border-left: 3px solid var(--color-border-primary);
		padding-left: 1em;
		margin: 0.5em 0;
		color: var(--color-text-tertiary);
	}

	:global(.chat-editor-host .ProseMirror ul),
	:global(.chat-editor-host .ProseMirror ol) {
		padding-left: 1.5em;
		margin: 0.25em 0;
	}

	:global(.chat-editor-host .ProseMirror a) {
		color: var(--color-accent);
		text-decoration: underline;
	}

	:global(.chat-editor-host .ProseMirror .mention) {
		background-color: var(--color-accent-subtle);
		color: var(--color-accent);
		border-radius: 3px;
		padding: 0 2px;
		font-weight: 500;
		box-decoration-break: clone;
	}

	@media (max-width: 768px) {
		:global(.chat-editor-host .ProseMirror) {
			min-height: var(--mobile-touch-target);
			font-size: 16px; /* Prevent iOS zoom on focus */
		}
	}
</style>
