<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { api } from '$lib/api/client.js';
	import { getFileIcon, ICON_FOLDER } from '$lib/icons.js';

	let {
		onselect,
		onclose
	}: {
		onselect: (file: {
			id: string;
			name: string;
			blobId: string;
			size: number;
			type?: string | null;
		}) => void;
		onclose: () => void;
	} = $props();

	interface DriveItem {
		id: string;
		blobId?: string | null;
		name: string;
		type?: string | null;
		parentId?: string | null;
		size?: number | null;
	}

	let items = $state<DriveItem[]>([]);
	let loading = $state(true);
	let folderStack = $state<{ id: string | null; name: string }[]>([{ id: null, name: 'Drive' }]);
	let searchQuery = $state('');
	let searchInput: HTMLInputElement | undefined;

	let filteredItems = $derived(() => {
		if (!searchQuery.trim()) return items;
		const q = searchQuery.toLowerCase();
		return items.filter((i) => i.name.toLowerCase().includes(q));
	});

	let sortedItems = $derived(() => {
		const list = filteredItems();
		return [...list].sort((a, b) => {
			const aFolder = isFolder(a);
			const bFolder = isFolder(b);
			if (aFolder && !bFolder) return -1;
			if (!aFolder && bFolder) return 1;
			return a.name.localeCompare(b.name);
		});
	});

	onMount(() => {
		loadFolder(null);
		setTimeout(() => searchInput?.focus(), 100);
	});

	async function loadFolder(folderId: string | null) {
		loading = true;
		searchQuery = '';
		try {
			if (folderId) {
				const resp = await api.get<{ items: DriveItem[] }>(`/drive/folders/${folderId}/children`);
				items = resp.items;
			} else {
				items = await api.get<DriveItem[]>('/drive/folders');
			}
		} catch {
			items = [];
		} finally {
			loading = false;
		}
	}

	function isFolder(item: DriveItem): boolean {
		return item.type === 'folder' || (item.blobId == null && item.size == null);
	}

	function openFolder(item: DriveItem) {
		folderStack = [...folderStack, { id: item.id, name: item.name }];
		loadFolder(item.id);
	}

	function navigateBack(index: number) {
		const target = folderStack[index];
		folderStack = folderStack.slice(0, index + 1);
		loadFolder(target.id);
	}

	function selectFile(item: DriveItem) {
		onselect({
			id: item.id,
			name: item.name,
			blobId: item.blobId || '',
			size: item.size || 0,
			type: item.type
		});
	}

	function formatSize(bytes: number | null | undefined): string {
		if (!bytes) return '';
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}

	// Max visible rows before scrolling
	const MAX_VISIBLE = 5;
	const ROW_HEIGHT = 52; // px per row
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="fixed inset-0 z-50 flex items-center justify-center"
	style="background-color: var(--color-bg-overlay);"
	onclick={(e) => {
		if (e.target === e.currentTarget) onclose();
	}}
	onkeydown={(e) => {
		if (e.key === 'Escape') onclose();
	}}
>
	<div
		class="flex flex-col rounded-xl border shadow-xl"
		style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); width: 480px;"
	>
		<!-- Header -->
		<div class="flex items-center justify-between px-5 py-3.5">
			<h3 class="text-base font-semibold" style="color: var(--color-text-primary);">
				{$i18nText('web.lib.components.DriveFilePicker.svelte.413708b7f5')}
			</h3>
			<button
				class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-black/5 dark:hover:bg-white/5"
				style="color: var(--color-text-tertiary);"
				onclick={onclose}
				aria-label={$i18nText('web.lib.components.DriveFilePicker.svelte.1b8f4f09ea')}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
				</svg>
			</button>
		</div>

		<!-- Search -->
		<div class="px-4 pb-2">
			<div
				class="flex items-center gap-2 rounded-md border px-2.5 py-1.5"
				style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
			>
				<svg
					class="h-4 w-4 shrink-0"
					fill="none"
					stroke="var(--color-text-tertiary)"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z"
					/>
				</svg>
				<input
					bind:this={searchInput}
					bind:value={searchQuery}
					type="text"
					placeholder={$i18nText('web.lib.components.DriveFilePicker.svelte.b0c23d5191')}
					class="w-full border-0 bg-transparent text-sm outline-none"
					style="color: var(--color-text-primary);"
				/>
			</div>
		</div>

		<!-- Breadcrumb -->
		<div
			class="flex items-center gap-1 border-b border-t px-5 py-2 text-xs"
			style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
		>
			{#each folderStack as crumb, i}
				{#if i > 0}
					<svg
						class="h-3 w-3 shrink-0"
						fill="none"
						stroke="var(--color-text-tertiary)"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
					</svg>
				{/if}
				<button
					class="cursor-pointer rounded px-1 py-0.5 transition-colors hover:bg-black/5 dark:hover:bg-white/5"
					class:font-semibold={i === folderStack.length - 1}
					style="color: {i === folderStack.length - 1
						? 'var(--color-text-primary)'
						: 'var(--color-accent)'};"
					onclick={() => navigateBack(i)}
				>
					{crumb.id === null ? $i18nText('root.drive') : crumb.name}
				</button>
			{/each}
		</div>

		<!-- File list -->
		<div class="overflow-y-auto" style="max-height: {MAX_VISIBLE * ROW_HEIGHT}px;">
			{#if loading}
				<div
					class="flex items-center justify-center py-8"
					style="color: var(--color-text-tertiary);"
				>
					<div
						class="h-5 w-5 animate-spin rounded-full border-2 border-transparent"
						style="border-top-color: var(--color-accent);"
					></div>
				</div>
			{:else if sortedItems().length === 0}
				<div class="py-8 text-center text-sm" style="color: var(--color-text-tertiary);">
					{searchQuery
						? $i18nText('context.e2073dc8a045a49e')
						: $i18nText('context.d3d4ab08954b59b3')}
				</div>
			{:else}
				{#each sortedItems() as item}
					{@const icon = isFolder(item) ? null : getFileIcon(item.type, item.name)}
					<button
						class="flex w-full cursor-pointer items-center gap-3 border-b px-5 py-2.5 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
						style="border-color: var(--color-border-secondary);"
						onclick={() => (isFolder(item) ? openFolder(item) : selectFile(item))}
					>
						<!-- Icon -->
						<div class="flex h-8 w-8 shrink-0 items-center justify-center">
							{#if isFolder(item)}
								<svg
									class="h-6 w-6"
									fill="none"
									stroke="var(--color-accent)"
									stroke-width="1.5"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
								</svg>
							{:else if icon}
								<svg
									class="h-6 w-6"
									fill="none"
									stroke={icon.color}
									stroke-width="1.5"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={icon.icon} />
								</svg>
							{/if}
						</div>

						<!-- Name + size -->
						<div class="flex-1 min-w-0">
							<div class="truncate text-sm" style="color: var(--color-text-primary);">
								{item.name}
							</div>
							{#if !isFolder(item) && item.size}
								<div class="text-xs" style="color: var(--color-text-tertiary);">
									{formatSize(item.size)}
								</div>
							{/if}
						</div>

						{#if isFolder(item)}
							<svg
								class="h-4 w-4 shrink-0"
								fill="none"
								stroke="var(--color-text-tertiary)"
								stroke-width="2"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M8.25 4.5l7.5 7.5-7.5 7.5"
								/>
							</svg>
						{/if}
					</button>
				{/each}
			{/if}
		</div>
	</div>
</div>
