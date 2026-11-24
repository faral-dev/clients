<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { api } from '$lib/api/client.js';
	import { ICON_FOLDER } from '$lib/icons.js';

	let {
		itemId,
		itemName,
		currentParentId = null as string | null,
		onmove,
		onclose
	}: {
		itemId: string;
		itemName: string;
		currentParentId?: string | null;
		onmove: (targetFolderId: string | null) => void;
		onclose: () => void;
	} = $props();

	interface FolderItem {
		id: string;
		name: string;
		is_folder?: boolean;
		parentId?: string | null;
	}

	let items = $state<FolderItem[]>([]);
	let loading = $state(true);
	let currentFolder = $state<string | null>(null);
	let folderStack = $state<{ id: string | null; name: string }[]>([{ id: null, name: 'Drive' }]);
	let moving = $state(false);

	let folders = $derived(
		items.filter((i) => i.is_folder && i.id !== itemId).sort((a, b) => a.name.localeCompare(b.name))
	);

	onMount(() => {
		loadFolder(null);
	});

	async function loadFolder(folderId: string | null) {
		loading = true;
		try {
			if (folderId) {
				const resp = await api.get<{ items: FolderItem[] }>(`/drive/folders/${folderId}/children`);
				items = resp.items;
			} else {
				items = await api.get<FolderItem[]>('/drive/folders');
			}
			currentFolder = folderId;
		} catch {
			items = [];
		} finally {
			loading = false;
		}
	}

	function openFolder(item: FolderItem) {
		folderStack = [...folderStack, { id: item.id, name: item.name }];
		loadFolder(item.id);
	}

	function navigateBack(index: number) {
		const target = folderStack[index];
		folderStack = folderStack.slice(0, index + 1);
		loadFolder(target.id);
	}

	function handleMove() {
		if (moving) return;
		// Don't allow moving to same parent
		if (currentFolder === currentParentId) return;
		moving = true;
		onmove(currentFolder);
	}

	const isSameAsCurrentParent = $derived(currentFolder === currentParentId);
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
		style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); width: 420px;"
	>
		<!-- Header -->
		<div class="flex items-center justify-between px-5 py-3.5">
			<h3 class="text-base font-semibold" style="color: var(--color-text-primary);">
				{$i18nText('dynamic.df35f885f85970bb', { p0: String(itemName) })}
			</h3>
			<button
				class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-black/5 dark:hover:bg-white/5"
				style="color: var(--color-text-tertiary);"
				onclick={onclose}
				aria-label={$i18nText('web.lib.components.MoveToFolderDialog.svelte.5bfb68dc57')}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
				</svg>
			</button>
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

		<!-- Folder list -->
		<div class="overflow-y-auto" style="max-height: 260px;">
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
			{:else if folders.length === 0}
				<div class="py-8 text-center text-sm" style="color: var(--color-text-tertiary);">
					{$i18nText('web.lib.components.MoveToFolderDialog.svelte.63f3b10a36')}
				</div>
			{:else}
				{#each folders as folder}
					<button
						class="flex w-full cursor-pointer items-center gap-3 border-b px-5 py-2.5 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
						style="border-color: var(--color-border-secondary);"
						onclick={() => openFolder(folder)}
					>
						<svg
							class="h-5 w-5 shrink-0"
							fill="none"
							stroke="var(--color-accent)"
							stroke-width="1.5"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
						</svg>
						<span class="flex-1 truncate text-sm" style="color: var(--color-text-primary);"
							>{folder.name}</span
						>
						<svg
							class="h-4 w-4 shrink-0"
							fill="none"
							stroke="var(--color-text-tertiary)"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
						</svg>
					</button>
				{/each}
			{/if}
		</div>

		<!-- Footer -->
		<div
			class="flex items-center justify-end gap-2 border-t px-5 py-3"
			style="border-color: var(--color-border-primary);"
		>
			<button
				class="cursor-pointer rounded-md px-3.5 py-1.5 text-sm transition-colors hover:bg-black/5 dark:hover:bg-white/5"
				style="color: var(--color-text-secondary);"
				onclick={onclose}
			>
				{$i18nText('web.lib.components.MoveToFolderDialog.svelte.e85b61f489')}
			</button>
			<button
				onclick={handleMove}
				disabled={isSameAsCurrentParent || moving}
				class="cursor-pointer rounded-md px-3.5 py-1.5 text-sm font-medium text-white transition-colors disabled:opacity-40"
				style="background-color: var(--color-accent);"
			>
				{moving ? $i18nText('context.7a4492c32a45a4f3') : $i18nText('context.6f6c1adda055cd7f')}
			</button>
		</div>
	</div>
</div>
