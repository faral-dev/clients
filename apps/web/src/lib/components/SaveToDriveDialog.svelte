<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { api } from '$lib/api/client.js';
	import { createDriveFolder } from '$lib/vault/drive-files.js';
	import { ICON_FOLDER } from '$lib/icons.js';

	let {
		title: titleOverride,
		confirmLabel: confirmLabelOverride,
		onsave,
		onclose
	}: {
		title?: string;
		confirmLabel?: string;
		onsave: (folderId: string | null) => void;
		onclose: () => void;
	} = $props();
	const confirmLabel = $derived(
		confirmLabelOverride ?? $i18nText('default.3302146dd4644d6d83c8.1')
	);
	const title = $derived(titleOverride ?? $i18nText('default.3302146dd4644d6d83c8.0'));

	interface FolderItem {
		id: string;
		name: string;
		is_folder?: boolean;
	}

	let items = $state<FolderItem[]>([]);
	let loading = $state(true);
	let saving = $state(false);
	let currentFolder = $state<string | null>(null);
	let folderStack = $state<{ id: string | null; name: string }[]>([{ id: null, name: 'Drive' }]);

	let creatingFolder = $state(false);
	let newFolderName = $state('');
	let newFolderInput = $state<HTMLInputElement>();

	let folders = $derived(
		items.filter((i) => i.is_folder).sort((a, b) => a.name.localeCompare(b.name))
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

	function handleSave() {
		if (saving) return;
		saving = true;
		onsave(currentFolder);
	}

	function startNewFolder() {
		creatingFolder = true;
		newFolderName = '';
		setTimeout(() => newFolderInput?.focus(), 50);
	}

	async function commitNewFolder() {
		const name = newFolderName.trim();
		if (!name) {
			creatingFolder = false;
			return;
		}
		try {
			const folder = await createDriveFolder(name, currentFolder ?? null);
			creatingFolder = false;
			newFolderName = '';
			// Navigate into the newly created folder
			folderStack = [...folderStack, { id: folder.id, name: folder.name }];
			loadFolder(folder.id);
		} catch {
			// Keep the input open so user can retry
		}
	}

	function cancelNewFolder() {
		creatingFolder = false;
		newFolderName = '';
	}

	const MAX_VISIBLE = 5;
	const ROW_HEIGHT = 44;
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
			<h3 class="text-base font-semibold" style="color: var(--color-text-primary);">{title}</h3>
			<button
				class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-black/5 dark:hover:bg-white/5"
				style="color: var(--color-text-tertiary);"
				onclick={onclose}
				aria-label={$i18nText('web.lib.components.SaveToDriveDialog.svelte.55695d2b7e')}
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
			{:else if folders.length === 0 && !creatingFolder}
				<div class="py-8 text-center text-sm" style="color: var(--color-text-tertiary);">
					{$i18nText('web.lib.components.SaveToDriveDialog.svelte.a0e49ad50b')}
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

			<!-- New folder inline input -->
			{#if creatingFolder}
				<div
					class="flex items-center gap-3 border-b px-5 py-2"
					style="border-color: var(--color-border-secondary);"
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
					<input
						bind:this={newFolderInput}
						bind:value={newFolderName}
						type="text"
						placeholder={$i18nText('web.lib.components.SaveToDriveDialog.svelte.c7761cf8d1')}
						class="flex-1 rounded border bg-transparent px-2 py-1 text-sm outline-none"
						style="border-color: var(--color-accent); color: var(--color-text-primary);"
						onkeydown={(e) => {
							if (e.key === 'Enter') commitNewFolder();
							if (e.key === 'Escape') cancelNewFolder();
						}}
					/>
					<button
						onclick={commitNewFolder}
						class="cursor-pointer rounded px-2 py-1 text-xs font-medium text-white"
						style="background-color: var(--color-accent);"
					>
						{$i18nText('web.lib.components.SaveToDriveDialog.svelte.6c10276515')}
					</button>
					<button
						onclick={cancelNewFolder}
						class="cursor-pointer rounded px-2 py-1 text-xs"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.lib.components.SaveToDriveDialog.svelte.c24a01b140')}
					</button>
				</div>
			{/if}
		</div>

		<!-- Footer -->
		<div
			class="flex items-center justify-between border-t px-5 py-3"
			style="border-color: var(--color-border-primary);"
		>
			{#if !creatingFolder}
				<button
					onclick={startNewFolder}
					class="flex cursor-pointer items-center gap-1.5 text-sm transition-colors hover:opacity-80"
					style="color: var(--color-accent);"
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
					</svg>
					{$i18nText('web.lib.components.SaveToDriveDialog.svelte.2baeb6ffd1')}
				</button>
			{:else}
				<div></div>
			{/if}
			<div class="flex items-center gap-2">
				<button
					class="cursor-pointer rounded-md px-3.5 py-1.5 text-sm transition-colors hover:bg-black/5 dark:hover:bg-white/5"
					style="color: var(--color-text-secondary);"
					onclick={onclose}
				>
					{$i18nText('web.lib.components.SaveToDriveDialog.svelte.0d013e482d')}
				</button>
				<button
					onclick={handleSave}
					disabled={saving}
					class="cursor-pointer rounded-md px-3.5 py-1.5 text-sm font-medium text-white transition-colors disabled:opacity-40"
					style="background-color: var(--color-accent);"
				>
					{saving ? $i18nText('context.31e76243691b2b91') : confirmLabel}
				</button>
			</div>
		</div>
	</div>
</div>
