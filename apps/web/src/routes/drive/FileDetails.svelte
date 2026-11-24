<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import * as driveApi from '$lib/api/drive.js';
	import { downloadFaralFile } from './download-document.js';
	import { ICON_CLOSE, ICON_DOWNLOAD, ICON_STAR, ICON_TRASH, getFileIcon } from '$lib/icons.js';
	import type { DriveItem } from '$lib/api/types.js';
	import { isMobile } from '$lib/stores/mobile.svelte.js';
	import { getDirectory } from '$lib/api/contacts.js';
	import { onMount } from 'svelte';

	// Who added or last changed an item in a folder shared to edit: someone other than the owner.
	let names = $state<Map<string, string>>(new Map());
	onMount(() => {
		void getDirectory()
			.then((dir) => (names = new Map(dir.map((d) => [d.userId, d.name]))))
			.catch(() => {});
	});
	function someoneElse(id?: string): string | null {
		if (!id || id === fileDetails?.owner_id) return null;
		return names.get(id) ?? $i18nText('web.routes.drive.FileDetails.svelte.1547e8b411');
	}

	let fileDetails = $state<DriveItem | null>(null);
	let loading = $state(false);

	const selectedId = $derived(driveStore.focusedFileId);
	const fileIcon = $derived(
		getFileIcon(
			fileDetails?.is_folder ? undefined : fileDetails?.mime_type,
			fileDetails?.name ?? ''
		)
	);

	const isFavorite = $derived(
		selectedId && fileDetails ? driveStore.favorites.some((f) => f.file_ref === selectedId) : false
	);

	$effect(() => {
		if (selectedId) {
			loadDetails(selectedId);
		} else {
			fileDetails = null;
		}
	});

	async function loadDetails(id: string) {
		loading = true;
		try {
			fileDetails = await driveApi.getFile(id);
		} catch {
			fileDetails = null;
		} finally {
			loading = false;
		}
	}

	function close() {
		driveStore.focusFile(null);
	}

	async function handleDownload() {
		if (!selectedId) return;
		if (
			fileDetails &&
			(await downloadFaralFile({
				id: selectedId,
				name: fileDetails.name,
				mimeType: fileDetails.mime_type
			}))
		)
			return;
		try {
			const blob = await driveStore.fetchDecryptedFile(selectedId, fileDetails?.mime_type);
			const blobUrl = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = blobUrl;
			a.download = fileDetails?.name ?? 'download';
			a.click();
			URL.revokeObjectURL(blobUrl);
		} catch {
			toast.error($i18nText('web.routes.drive.FileDetails.svelte.37813a6f22'));
		}
	}

	async function handleTrash() {
		if (!selectedId) return;
		try {
			await driveStore.trashItem(selectedId, false);
			driveStore.focusFile(null);
			toast.success($i18nText('web.routes.drive.FileDetails.svelte.dd98afaf5f'));
		} catch {
			toast.error($i18nText('web.routes.drive.FileDetails.svelte.1b968c24e2'));
		}
	}

	async function handleToggleFavorite() {
		if (!selectedId || !fileDetails) return;
		try {
			await driveStore.toggleFavorite('regular', selectedId);
		} catch {
			toast.error($i18nText('web.routes.drive.FileDetails.svelte.b08c614b17'));
		}
	}

	function formatBytes(bytes: number): string {
		if (bytes === 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB', 'GB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
	}

	function formatDate(d?: string): string {
		if (!d) return '';
		return new Date(d).toLocaleString($languageLocale);
	}
</script>

{#if selectedId}
	<div
		class="file-details-panel flex shrink-0 flex-col border-l"
		style="border-color: var(--color-border-primary); background-color: var(--color-pane-sidebar);"
	>
		<!-- Header — hidden on mobile (BottomSheet provides its own) -->
		{#if !isMobile.value}
			<div
				class="flex h-11 shrink-0 items-center justify-between border-b px-4"
				style="border-color: var(--color-border-primary);"
			>
				<span class="text-sm font-semibold" style="color: var(--color-text-primary);"
					>{$i18nText('web.routes.drive.FileDetails.svelte.5530ddd1a9')}</span
				>
				<button
					onclick={close}
					class="flex h-6 w-6 cursor-pointer items-center justify-center rounded"
					style="color: var(--color-text-tertiary);"
					aria-label={$i18nText('web.routes.drive.FileDetails.svelte.5df388263e')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
					</svg>
				</button>
			</div>
		{/if}

		{#if loading}
			<div class="flex flex-1 items-center justify-center">
				<div
					class="h-5 w-5 animate-spin rounded-full border-2 border-t-transparent"
					style="border-color: var(--color-accent); border-top-color: transparent;"
				></div>
			</div>
		{:else if fileDetails}
			<div class="flex-1 overflow-y-auto p-4">
				<!-- File icon + name -->
				<div class="mb-4 flex flex-col items-center text-center">
					<svg
						class="mb-2 h-12 w-12"
						style="color: {fileIcon.color};"
						fill="none"
						stroke="currentColor"
						stroke-width="1.2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={fileIcon.icon} />
					</svg>
					<span class="text-sm font-medium" style="color: var(--color-text-primary);">
						{fileDetails.name}
					</span>
				</div>

				<!-- Actions -->
				<div class="mb-4 flex items-center justify-center gap-2">
					<button
						onclick={handleDownload}
						class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
						style="color: var(--color-text-secondary); background-color: var(--color-bg-secondary);"
						title={$i18nText('web.routes.drive.FileDetails.svelte.b3afdd2151')}
					>
						<svg
							class="h-4 w-4"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DOWNLOAD} />
						</svg>
					</button>
					<button
						onclick={handleToggleFavorite}
						class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
						style="color: {isFavorite
							? 'var(--color-warning)'
							: 'var(--color-text-secondary)'}; background-color: var(--color-bg-secondary);"
						title={isFavorite
							? $i18nText('context.5dea9b272413965f')
							: $i18nText('context.0c5b0ef2faa1384f')}
					>
						<svg
							class="h-4 w-4"
							fill={isFavorite ? 'currentColor' : 'none'}
							stroke="currentColor"
							stroke-width="1.6"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
						</svg>
					</button>
					<button
						onclick={handleTrash}
						class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
						style="color: var(--color-danger); background-color: var(--color-bg-secondary);"
						title={$i18nText('web.routes.drive.FileDetails.svelte.0b0e82c70d')}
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
					</button>
				</div>

				<!-- Metadata -->
				<div class="space-y-3 text-sm">
					{#if !fileDetails.is_folder}
						<div>
							<span class="text-xs" style="color: var(--color-text-tertiary);"
								>{$i18nText('web.routes.drive.FileDetails.svelte.98baa5c955')}</span
							>
							<p style="color: var(--color-text-primary);">{fileDetails.mime_type}</p>
						</div>
					{/if}
					<div>
						<span class="text-xs" style="color: var(--color-text-tertiary);"
							>{$i18nText('web.routes.drive.FileDetails.svelte.6ac7eae967')}</span
						>
						<p style="color: var(--color-text-primary);">
							{formatBytes(driveApi.shownSize(fileDetails))}
						</p>
					</div>
					<div>
						<span class="text-xs" style="color: var(--color-text-tertiary);"
							>{$i18nText('web.routes.drive.FileDetails.svelte.dbe968c367')}</span
						>
						<p style="color: var(--color-text-primary);">{formatDate(fileDetails.updated_at)}</p>
					</div>
					{#if someoneElse(fileDetails.created_by)}
						<div>
							<span class="text-xs" style="color: var(--color-text-tertiary);"
								>{$i18nText('web.routes.drive.FileDetails.svelte.715a2ec7ac')}</span
							>
							<p style="color: var(--color-text-primary);">{someoneElse(fileDetails.created_by)}</p>
						</div>
					{/if}
					{#if someoneElse(fileDetails.updated_by)}
						<div>
							<span class="text-xs" style="color: var(--color-text-tertiary);"
								>{$i18nText('web.routes.drive.FileDetails.svelte.fc131f66ac')}</span
							>
							<p style="color: var(--color-text-primary);">{someoneElse(fileDetails.updated_by)}</p>
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</div>
{/if}

<style>
	.file-details-panel {
		width: 288px;
		height: 100%;
	}

	@media (max-width: 768px) {
		.file-details-panel {
			width: 100%;
			height: auto;
			border-left: none;
		}

		.file-details-panel :global(button) {
			min-height: var(--mobile-touch-target-sm, 36px);
			min-width: var(--mobile-touch-target-sm, 36px);
		}
	}
</style>
