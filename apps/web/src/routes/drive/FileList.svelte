<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, onDestroy } from 'svelte';
	import { driveStore, type SortField } from '$lib/stores/drive.svelte.js';
	import { shownSize } from '$lib/api/drive.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import {
		ICON_CHEVRON_UP,
		ICON_CHEVRON_DOWN,
		ICON_FOLDER,
		ICON_UPLOAD,
		ICON_TRASH
	} from '$lib/icons.js';
	import FileRow from './FileRow.svelte';
	import FileCard from './FileCard.svelte';

	type NormalizedItem = {
		id: string;
		name: string;
		isFolder: boolean;
		mimeType?: string | null;
		size?: number;
		created?: string;
		modified?: string;
	};

	const isGrid = $derived(driveStore.viewMode === 'grid');

	function sortItems(items: NormalizedItem[]): NormalizedItem[] {
		const field = driveStore.sortField;
		const dir = driveStore.sortDir;
		const mul = dir === 'asc' ? 1 : -1;
		return [...items].sort((a, b) => {
			switch (field) {
				case 'name':
					return mul * a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
				case 'size':
					return mul * ((a.size ?? 0) - (b.size ?? 0));
				case 'created':
					return mul * (a.created ?? '').localeCompare(b.created ?? '');
				case 'modified':
					return mul * (a.modified ?? '').localeCompare(b.modified ?? '');
				default:
					return 0;
			}
		});
	}

	const allItems = $derived.by((): NormalizedItem[] => {
		const source = driveStore.searchQuery ? driveStore.searchResults : driveStore.items;
		return source.map((n) => ({
			id: n.id,
			name: n.name,
			isFolder: n.is_folder,
			mimeType: n.is_folder ? undefined : n.mime_type,
			size: shownSize(n),
			created: n.created_at,
			modified: n.updated_at
		}));
	});

	// Unified list: folders first, then files, both sorted
	const sortedItems = $derived.by(() => {
		const folders = sortItems(allItems.filter((i) => i.isFolder));
		const files = sortItems(allItems.filter((i) => !i.isFolder));
		return [...folders, ...files];
	});

	let newFolderName = $state('');
	let newFolderInput: HTMLInputElement | undefined = $state();

	// Auto-focus and select when input appears
	$effect(() => {
		if (driveStore.newFolderPending && newFolderInput) {
			if (!newFolderName) newFolderName = $i18nText('web.routes.drive.FileList.svelte.8f4a365a8b');
			newFolderInput.focus();
			newFolderInput.select();
		}
	});

	let committing = $state(false);
	async function commitNewFolder() {
		if (committing || !driveStore.newFolderPending) return;
		committing = true;
		const name = newFolderName.trim();
		if (!name) {
			driveStore.cancelNewFolder();
			committing = false;
			return;
		}
		try {
			await driveStore.commitNewFolder(name);
			newFolderName = $i18nText('web.routes.drive.FileList.svelte.8f4a365a8b');
		} catch {
			toast.error($i18nText('web.routes.drive.FileList.svelte.73af296c56'));
			driveStore.cancelNewFolder();
		} finally {
			committing = false;
		}
	}

	function cancelNewFolder() {
		newFolderName = $i18nText('web.routes.drive.FileList.svelte.b5070b94d2');
		driveStore.cancelNewFolder();
	}

	// --- Context menu ---
	let ctxMenu = $state<{ x: number; y: number } | null>(null);
	let fileInput: HTMLInputElement;

	function handleContextMenu(e: MouseEvent) {
		// Only show on empty area, not on file/folder items
		const target = e.target as HTMLElement;
		if (target.closest('[data-file-item]')) return;
		e.preventDefault();
		ctxMenu = { x: e.clientX, y: e.clientY };
	}

	function closeContextMenu() {
		ctxMenu = null;
	}

	function ctxUploadFile() {
		closeContextMenu();
		fileInput.click();
	}

	function ctxNewFolder() {
		closeContextMenu();
		driveStore.startNewFolder();
	}

	async function handleFileUpload() {
		if (!fileInput?.files?.length) return;
		const file = fileInput.files[0];
		try {
			await driveStore.uploadFile(file);
			toast.success($i18nText('web.routes.drive.FileList.svelte.6465a03e88'));
		} catch (err) {
			const msg =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.drive.FileList.svelte.49913e84d2');
			console.error('[drive] upload failed:', err);
			toast.error(msg);
		}
		fileInput.value = '';
	}

	// --- Drag and drop ---
	let dragOver = $state(false);
	let dragCounter = 0;

	function handleDragEnter(e: DragEvent) {
		e.preventDefault();
		dragCounter++;
		// Only show upload overlay for external file drops, not internal item moves
		if (
			e.dataTransfer?.types.includes('Files') &&
			!e.dataTransfer.types.includes('application/x-drive-item')
		) {
			dragOver = true;
		}
	}

	function handleDragLeave(e: DragEvent) {
		e.preventDefault();
		dragCounter--;
		if (dragCounter === 0) {
			dragOver = false;
		}
	}

	function handleDragOver(e: DragEvent) {
		// Don't intercept internal item moves — let FileRow/FileCard handle those
		if (e.dataTransfer?.types.includes('application/x-drive-item')) return;
		e.preventDefault();
		if (e.dataTransfer) {
			e.dataTransfer.dropEffect = 'copy';
		}
	}

	async function handleDrop(e: DragEvent) {
		e.preventDefault();
		dragOver = false;
		dragCounter = 0;

		// Ignore internal item moves (handled by FileRow/FileCard)
		if (e.dataTransfer?.types.includes('application/x-drive-item')) return;

		const files = e.dataTransfer?.files;
		if (!files?.length) return;

		for (const file of files) {
			try {
				await driveStore.uploadFile(file);
			} catch (err) {
				const msg =
					err instanceof Error
						? err.message
						: $i18nText('dynamic.0d8ef72f0a750f1b', { p0: String(file.name) });
				console.error('[drive] upload failed:', err);
				toast.error(msg);
			}
		}
		if (files.length === 1) {
			toast.success($i18nText('web.routes.drive.FileList.svelte.e7a8aa69dd'));
		} else {
			toast.success($i18nText('dynamic.d02b5e8d79d892ec', { p0: String(files.length) }));
		}
	}

	function handleSort(field: SortField) {
		driveStore.setSort(field);
	}

	const selectionCount = $derived(driveStore.selectedIds.size);
	const isAllSelected = $derived(allItems.length > 0 && selectionCount === allItems.length);
	const isSomeSelected = $derived(selectionCount > 0 && !isAllSelected);

	function handleSelectAll(e: MouseEvent) {
		e.stopPropagation();
		if (isAllSelected) {
			driveStore.clearSelection();
		} else {
			driveStore.selectAll();
		}
	}

	function handleDriveCommand(e: Event) {
		const cmd = (e as CustomEvent).detail?.command;
		if (cmd === 'upload') fileInput.click();
		else if (cmd === 'new-folder') driveStore.startNewFolder();
		else if (cmd === 'trash') handleTrashSelected();
	}

	onMount(() => window.addEventListener('drive-command', handleDriveCommand));
	onDestroy(() => window.removeEventListener('drive-command', handleDriveCommand));

	let trashingSelected = $state(false);
	async function handleTrashSelected() {
		if (trashingSelected || selectionCount === 0) return;
		trashingSelected = true;
		const count = selectionCount;
		try {
			await driveStore.trashSelected();
			toast.success(
				count === 1
					? $i18nText('context.8edd1ba356ff5e7a')
					: $i18nText('dynamic.f776ae85e06f3eae', { p0: String(count) })
			);
		} catch {
			toast.error($i18nText('web.routes.drive.FileList.svelte.e4b83766ab'));
		} finally {
			trashingSelected = false;
		}
	}
</script>

{#snippet sortIcon(field: SortField)}
	{#if driveStore.sortField === field}
		<svg
			class="ml-0.5 inline h-3 w-3"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			viewBox="0 0 24 24"
		>
			<path
				stroke-linecap="round"
				stroke-linejoin="round"
				d={driveStore.sortDir === 'asc' ? ICON_CHEVRON_UP : ICON_CHEVRON_DOWN}
			/>
		</svg>
	{/if}
{/snippet}

<svelte:window
	onclick={closeContextMenu}
	onkeydown={(e) => {
		if (ctxMenu && e.key === 'Escape') closeContextMenu();
	}}
/>

<input type="file" bind:this={fileInput} onchange={handleFileUpload} class="hidden" />

<!-- Clicks on empty space clear the selection; Escape does the same from the keyboard (drive shortcuts). -->
<div
	class="relative flex flex-1 flex-col overflow-hidden"
	role="presentation"
	onclick={(e) => {
		const t = e.target as HTMLElement;
		if (!t.closest('[data-file-item]') && !t.closest('button')) driveStore.clearSelection();
	}}
	oncontextmenu={handleContextMenu}
	ondragenter={handleDragEnter}
	ondragleave={handleDragLeave}
	ondragover={handleDragOver}
	ondrop={handleDrop}
>
	<!-- Drag overlay -->
	{#if dragOver}
		<div
			class="pointer-events-none absolute inset-0 z-40 flex items-center justify-center rounded-lg border-2 border-dashed"
			style="border-color: var(--color-accent); background-color: color-mix(in srgb, var(--color-accent) 8%, transparent);"
		>
			<div class="flex flex-col items-center gap-2" style="color: var(--color-accent);">
				<svg
					class="h-10 w-10"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_UPLOAD} />
				</svg>
				<span class="text-sm font-medium"
					>{$i18nText('web.routes.drive.FileList.svelte.a2b3aa2fbd')}</span
				>
			</div>
		</div>
	{/if}

	<!-- Upload progress -->
	{#if driveStore.uploadProgress.size > 0}
		<div
			class="flex shrink-0 flex-col gap-1 border-b px-4 py-2"
			style="border-color: var(--color-border-primary);"
		>
			{#each [...driveStore.uploadProgress] as [name, { completedBytes, totalBytes }]}
				{@const pct = totalBytes > 0 ? Math.round((completedBytes / totalBytes) * 100) : 0}
				{@const fmtMB = (b: number) => (b / (1024 * 1024)).toFixed(1)}
				<div class="flex items-center gap-3">
					<span class="min-w-0 flex-1 truncate text-sm" style="color: var(--color-text-secondary);"
						>{name}</span
					>
					<div
						class="h-1.5 w-32 overflow-hidden rounded-full"
						style="background-color: var(--color-border-primary);"
					>
						<div
							class="h-full rounded-full transition-all"
							style="width: {pct}%; background-color: var(--color-accent);"
						></div>
					</div>
					<span class="text-xs tabular-nums" style="color: var(--color-text-tertiary);"
						>{fmtMB(completedBytes)} / {fmtMB(totalBytes)} MB</span
					>
				</div>
			{/each}
		</div>
	{/if}

	<!-- Selection bar -->
	{#if selectionCount > 0}
		<div
			class="flex shrink-0 items-center gap-3 border-b px-4 py-1.5"
			style="border-color: var(--color-border-primary); background-color: var(--color-accent-subtle);"
		>
			<span class="text-sm font-medium" style="color: var(--color-text-primary);"
				>{$i18nText('dynamic.701a6e3ddf558992', { p0: String(selectionCount) })}</span
			>
			<button
				onclick={handleTrashSelected}
				disabled={trashingSelected}
				class="flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-sm hover:opacity-80 disabled:opacity-50"
				style="color: var(--color-danger);"
			>
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
				</svg>
				{$i18nText('web.routes.drive.FileList.svelte.173c3ed483')}
			</button>
			<div class="flex-1"></div>
			<button
				onclick={() => driveStore.clearSelection()}
				class="cursor-pointer text-xs hover:opacity-80"
				style="color: var(--color-text-tertiary);"
			>
				{$i18nText('web.routes.drive.FileList.svelte.0e366d1e65')}
			</button>
		</div>
	{/if}

	<!-- Context menu -->
	{#if ctxMenu}
		<div
			class="fixed z-50 min-w-44 rounded-lg border p-1 shadow-lg"
			style="left: {ctxMenu.x}px; top: {ctxMenu.y}px; background-color: var(--color-bg-elevated); border-color: var(--color-border-primary);"
			role="menu"
			tabindex="-1"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => {
				if (e.key === 'Escape') {
					e.stopPropagation();
					closeContextMenu();
				}
			}}
		>
			<button
				role="menuitem"
				onclick={ctxUploadFile}
				class="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:opacity-80"
				style="color: var(--color-text-primary);"
			>
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_UPLOAD} />
				</svg>
				{$i18nText('web.routes.drive.FileList.svelte.ae19d5357a')}
			</button>
			<button
				role="menuitem"
				onclick={ctxNewFolder}
				class="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:opacity-80"
				style="color: var(--color-text-primary);"
			>
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
				</svg>
				{$i18nText('web.routes.drive.FileList.svelte.027915f7fc')}
			</button>
		</div>
	{/if}

	{#if driveStore.loading}
		<div class="flex flex-1 items-center justify-center">
			<div
				class="h-6 w-6 animate-spin rounded-full border-2 border-t-transparent"
				style="border-color: var(--color-accent); border-top-color: transparent;"
			></div>
		</div>
	{:else if allItems.length === 0 && !driveStore.newFolderPending}
		<div
			class="flex flex-1 flex-col items-center justify-center"
			style="color: var(--color-text-tertiary);"
		>
			<svg
				class="mb-3 h-10 w-10 opacity-40"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				viewBox="0 0 24 24"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
				/>
			</svg>
			<p class="text-sm">{$i18nText('web.routes.drive.FileList.svelte.3bf083cdf4')}</p>
			<p class="mt-1 text-xs">{$i18nText('web.routes.drive.FileList.svelte.6245dd59ee')}</p>
		</div>
	{:else if isGrid}
		<div class="flex-1 overflow-y-auto p-4">
			<div class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3">
				{#if driveStore.newFolderPending}
					<!-- New folder placeholder (grid) -->
					<div
						class="relative flex w-full flex-col items-center rounded-lg border p-4 text-center"
						style="border-color: var(--color-accent); background-color: var(--color-accent-subtle);"
					>
						<div
							class="mb-2 flex h-12 w-12 items-center justify-center"
							style="color: var(--color-accent);"
						>
							<svg
								class="h-10 w-10"
								fill="none"
								stroke="currentColor"
								stroke-width="1.2"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
							</svg>
						</div>
						<input
							type="text"
							bind:value={newFolderName}
							bind:this={newFolderInput}
							class="w-full rounded border px-1.5 py-0.5 text-center text-sm"
							style="border-color: var(--color-accent); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
							onkeydown={(e) => {
								if (e.key === 'Enter') commitNewFolder();
								if (e.key === 'Escape') cancelNewFolder();
							}}
							onblur={commitNewFolder}
						/>
					</div>
				{/if}
				{#each sortedItems as item (item.id)}
					<FileCard {item} />
				{/each}
			</div>
		</div>
	{:else}
		<div class="flex-1 overflow-y-auto px-2">
			<!-- Column header with select-all -->
			<div
				class="flex shrink-0 items-center gap-3 px-4 pt-3 pb-1 text-xs font-medium"
				style="color: var(--color-text-tertiary);"
			>
				<div class="flex w-8 shrink-0 items-center justify-center">
					<button
						onclick={handleSelectAll}
						class="flex h-5 w-5 cursor-pointer items-center justify-center rounded border"
						style="
							border-color: {isAllSelected || isSomeSelected
							? 'var(--color-accent)'
							: 'var(--color-checkbox-border)'};
							background-color: {isAllSelected ? 'var(--color-accent)' : 'transparent'};
						"
					>
						{#if isAllSelected}
							<svg
								class="h-3 w-3"
								fill="none"
								stroke="var(--color-text-inverse)"
								stroke-width="3"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d="M20 6L9 17l-5-5" />
							</svg>
						{:else if isSomeSelected}
							<div class="h-2 w-2 rounded-sm" style="background-color: var(--color-accent);"></div>
						{/if}
					</button>
				</div>
				<button
					class="min-w-0 flex-1 cursor-pointer text-left hover:opacity-70"
					onclick={() => handleSort('name')}
					>{$i18nText('web.routes.drive.FileList.svelte.4a119d8e93')}{@render sortIcon(
						'name'
					)}</button
				>
				<button
					class="drive-col-hide w-20 shrink-0 cursor-pointer text-right hover:opacity-70"
					onclick={() => handleSort('size')}
					>{$i18nText('web.routes.drive.FileList.svelte.9397774d78')}{@render sortIcon(
						'size'
					)}</button
				>
				<button
					class="drive-col-hide w-28 shrink-0 cursor-pointer text-right hover:opacity-70"
					onclick={() => handleSort('created')}
					>{$i18nText('web.routes.drive.FileList.svelte.a82ac53ed5')}{@render sortIcon(
						'created'
					)}</button
				>
				<button
					class="drive-col-hide w-28 shrink-0 cursor-pointer text-right hover:opacity-70"
					onclick={() => handleSort('modified')}
					>{$i18nText('web.routes.drive.FileList.svelte.21d0f8f1c0')}{@render sortIcon(
						'modified'
					)}</button
				>
				<div class="w-8 shrink-0"></div>
			</div>

			{#if driveStore.newFolderPending}
				<!-- New folder placeholder (list) -->
				<div
					class="flex w-full items-center gap-3 rounded-md px-4 py-2 text-left text-sm"
					style="background-color: var(--color-accent-subtle);"
				>
					<div
						class="flex h-8 w-8 shrink-0 items-center justify-center rounded"
						style="color: var(--color-accent);"
					>
						<svg
							class="h-5 w-5"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
						</svg>
					</div>
					<div class="min-w-0 flex-1">
						<input
							type="text"
							bind:value={newFolderName}
							bind:this={newFolderInput}
							class="w-full rounded border px-2 py-0.5 text-sm"
							style="border-color: var(--color-accent); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
							onkeydown={(e) => {
								if (e.key === 'Enter') commitNewFolder();
								if (e.key === 'Escape') cancelNewFolder();
							}}
							onblur={commitNewFolder}
						/>
					</div>
					<span class="w-20 shrink-0"></span>
					<span class="w-28 shrink-0"></span>
					<span class="w-28 shrink-0"></span>
					<div class="w-8 shrink-0"></div>
				</div>
			{/if}

			<div class="flex flex-col">
				{#each sortedItems as item, i (item.id)}
					<FileRow {item} odd={i % 2 === 0} />
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	@media (max-width: 768px) {
		:global(.drive-col-hide) {
			display: none !important;
		}
	}
</style>
