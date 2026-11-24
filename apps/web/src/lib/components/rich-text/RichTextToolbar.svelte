<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import type { Editor } from '@tiptap/core';
	import type { Snippet } from 'svelte';

	export type BuiltInTool =
		| 'bold'
		| 'italic'
		| 'underline'
		| 'strike'
		| 'link'
		| 'orderedList'
		| 'bulletList'
		| 'code'
		| 'codeBlock'
		| 'blockquote';

	export interface ToolbarAction {
		id: string;
		title: string;
		label?: string;
		iconPath?: string;
		onClick: () => void;
		active?: boolean;
		variant?: 'icon' | 'text';
		attrs?: Record<string, string>;
	}

	let {
		editor = null,
		stateTick = 0,
		tools = [],
		actions = [],
		onLink,
		disabled = false,
		leftPrefix,
		leftSuffix,
		right
	}: {
		editor?: Editor | null;
		stateTick?: number;
		tools?: BuiltInTool[];
		actions?: ToolbarAction[];
		onLink?: () => void;
		disabled?: boolean;
		leftPrefix?: Snippet;
		leftSuffix?: Snippet;
		right?: Snippet;
	} = $props();

	function isActive(name: string, attrs?: Record<string, unknown>): boolean {
		void stateTick;
		if (!editor) return false;
		return editor.isActive(name, attrs);
	}

	function runTool(tool: BuiltInTool) {
		if (!editor || disabled) return;
		const chain = editor.chain().focus();
		switch (tool) {
			case 'bold':
				chain.toggleBold().run();
				break;
			case 'italic':
				chain.toggleItalic().run();
				break;
			case 'underline':
				chain.toggleUnderline().run();
				break;
			case 'strike':
				chain.toggleStrike().run();
				break;
			case 'orderedList':
				chain.toggleOrderedList().run();
				break;
			case 'bulletList':
				chain.toggleBulletList().run();
				break;
			case 'code':
				chain.toggleCode().run();
				break;
			case 'codeBlock':
				chain.toggleCodeBlock().run();
				break;
			case 'blockquote':
				chain.toggleBlockquote().run();
				break;
			case 'link':
				if (onLink) {
					onLink();
					return;
				}
				break;
		}
	}

	function toolActive(tool: BuiltInTool): boolean {
		switch (tool) {
			case 'bold':
				return isActive('bold');
			case 'italic':
				return isActive('italic');
			case 'underline':
				return isActive('underline');
			case 'strike':
				return isActive('strike');
			case 'link':
				return isActive('link');
			case 'orderedList':
				return isActive('orderedList');
			case 'bulletList':
				return isActive('bulletList');
			case 'code':
				return isActive('code');
			case 'codeBlock':
				return isActive('codeBlock');
			case 'blockquote':
				return isActive('blockquote');
		}
	}

	function buttonStyle(active = false): string {
		return active
			? 'color: var(--color-accent); background-color: var(--color-accent-subtle);'
			: 'color: var(--color-text-tertiary);';
	}

	const textMarkTools: BuiltInTool[] = ['bold', 'italic', 'underline', 'strike'];
	const linkTools: BuiltInTool[] = ['link'];
	const listTools: BuiltInTool[] = ['orderedList', 'bulletList'];
	const codeTools: BuiltInTool[] = ['code', 'codeBlock', 'blockquote'];

	function visible(group: BuiltInTool[]): BuiltInTool[] {
		return group.filter((tool) => tools.includes(tool));
	}

	function titleFor(tool: BuiltInTool): string {
		switch (tool) {
			case 'bold':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.4625ec38ef');
			case 'italic':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.7e622c2cac');
			case 'underline':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.fa39186f49');
			case 'strike':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.51ad29b7a2');
			case 'link':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.3a181154dc');
			case 'orderedList':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.ab95889b5b');
			case 'bulletList':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.85cb4460c5');
			case 'code':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.48ff666890');
			case 'codeBlock':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.1392932cfa');
			case 'blockquote':
				return $i18nText('web.lib.components.rich.text.RichTextToolbar.svelte.adfbc1136f');
		}
	}
</script>

<div class="flex items-center justify-between gap-2">
	<div class="flex min-w-0 items-center gap-0.5 overflow-x-auto">
		{@render leftPrefix?.()}

		{#if visible(textMarkTools).length > 0}
			{#each visible(textMarkTools) as tool (tool)}
				<button
					type="button"
					class="flex h-7 min-w-7 cursor-pointer items-center justify-center rounded px-1.5 text-xs hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
					style={buttonStyle(toolActive(tool))}
					title={titleFor(tool)}
					onclick={() => runTool(tool)}
					{disabled}
				>
					{#if tool === 'bold'}
						<span class="font-bold">B</span>
					{:else if tool === 'italic'}
						<span class="italic">I</span>
					{:else if tool === 'underline'}
						<span class="underline">U</span>
					{:else if tool === 'strike'}
						<span class="line-through">S</span>
					{/if}
				</button>
			{/each}
		{/if}

		{#if visible(linkTools).length > 0}
			<div class="mx-1 h-4 w-px" style="background-color: var(--color-border-secondary);"></div>
			{#each visible(linkTools) as tool (tool)}
				<button
					type="button"
					class="flex h-7 w-7 cursor-pointer items-center justify-center rounded hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
					style={buttonStyle(toolActive(tool))}
					title={titleFor(tool)}
					onclick={() => runTool(tool)}
					{disabled}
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
							d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m9.86-2.54a4.5 4.5 0 00-6.364-6.364L4.5 8.25a4.5 4.5 0 001.242 7.244"
						/>
					</svg>
				</button>
			{/each}
		{/if}

		{#if visible(listTools).length > 0}
			<div class="mx-1 h-4 w-px" style="background-color: var(--color-border-secondary);"></div>
			{#each visible(listTools) as tool (tool)}
				<button
					type="button"
					class="flex h-7 w-7 cursor-pointer items-center justify-center rounded hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
					style={buttonStyle(toolActive(tool))}
					title={titleFor(tool)}
					onclick={() => runTool(tool)}
					{disabled}
				>
					{#if tool === 'orderedList'}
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
								d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zM3.75 12h.007v.008H3.75V12zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm-.375 5.25h.007v.008H3.75v-.008zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"
							/>
						</svg>
					{:else}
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
								d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75zm0 5.25h.007v.008H3.75V12zm0 5.25h.007v.008H3.75v-.008z"
							/>
						</svg>
					{/if}
				</button>
			{/each}
		{/if}

		{#if visible(codeTools).length > 0}
			<div class="mx-1 h-4 w-px" style="background-color: var(--color-border-secondary);"></div>
			{#each visible(codeTools) as tool (tool)}
				<button
					type="button"
					class="flex h-7 min-w-7 cursor-pointer items-center justify-center rounded px-1.5 text-xs hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
					style={buttonStyle(toolActive(tool))}
					title={titleFor(tool)}
					onclick={() => runTool(tool)}
					{disabled}
				>
					{#if tool === 'code'}
						<span class="font-mono text-[11px]">&lt;/&gt;</span>
					{:else if tool === 'codeBlock'}
						<span class="font-mono text-[10px]">{'{ }'}</span>
					{:else}
						<svg class="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 24 24">
							<path
								d="M4.583 17.321C3.553 16.227 3 15 3 13.011c0-3.5 2.457-6.637 6.03-8.188l.893 1.378c-3.335 1.804-3.987 4.145-4.247 5.621.537-.278 1.24-.375 1.929-.311 1.804.167 3.226 1.648 3.226 3.489a3.5 3.5 0 01-3.5 3.5c-1.073 0-2.099-.49-2.748-1.179zm10 0C13.553 16.227 13 15 13 13.011c0-3.5 2.457-6.637 6.03-8.188l.893 1.378c-3.335 1.804-3.987 4.145-4.247 5.621.537-.278 1.24-.375 1.929-.311 1.804.167 3.226 1.648 3.226 3.489a3.5 3.5 0 01-3.5 3.5c-1.073 0-2.099-.49-2.748-1.179z"
							/>
						</svg>
					{/if}
				</button>
			{/each}
		{/if}

		{#if actions.length > 0}
			<div class="mx-1 h-4 w-px" style="background-color: var(--color-border-secondary);"></div>
			{#each actions as action (action.id)}
				<button
					type="button"
					class="flex h-7 min-w-7 cursor-pointer items-center justify-center rounded px-2 text-xs hover:bg-[var(--color-bg-hover)] disabled:cursor-not-allowed disabled:opacity-40"
					style={buttonStyle(action.active ?? false)}
					title={action.title}
					onclick={action.onClick}
					{disabled}
					{...action.attrs}
				>
					{#if action.iconPath}
						<span class="inline-flex items-center gap-1">
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={action.iconPath} />
							</svg>
							{#if action.variant !== 'icon' && action.label}
								{action.label}
							{/if}
						</span>
					{:else}
						{action.label}
					{/if}
				</button>
			{/each}
		{/if}

		{@render leftSuffix?.()}
	</div>

	<div class="flex items-center gap-1">
		{@render right?.()}
	</div>
</div>
