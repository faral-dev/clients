<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import * as docsApi from '$lib/api/docs.js';
	import { isSpreadsheetFile, openDriveSpreadsheet } from './open-spreadsheet.js';
	import { downloadFaralFile } from './download-document.js';
	import { ICON_FOLDER, ICON_STAR, ICON_MORE, getFileIcon } from '$lib/icons.js';
	import { canPreview, openWindow, viewFile, saveFile } from '$lib/utils/platform.js';
	import MoveToFolderDialog from '$lib/components/MoveToFolderDialog.svelte';
	import ShareDialog from './ShareDialog.svelte';
	import { auth } from '$lib/stores/auth.svelte.js';

	type Item = {
		id: string;
		name: string;
		isFolder: boolean;
		mimeType?: string | null;
		size?: number;
		created?: string;
		modified?: string;
	};

	let { item, odd = false }: { item: Item; odd?: boolean } = $props();

	let menuOpen = $state(false);
	let menuButtonEl = $state<HTMLButtonElement>();

	// Escape closes the actions menu and returns focus to its trigger.
	function handleMenuKeydown(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.stopPropagation();
		menuOpen = false;
		menuButtonEl?.focus();
	}
	let renaming = $state(false);
	let renameValue = $state('');
	let hovered = $state(false);
	let dropTarget = $state(false);
	let showMoveDialog = $state(false);
	let showShareDialog = $state(false);
	// Sharing with people is within the organization or family; a personal account has nobody to
	// share with, but anyone can make a link.
	const canShareWithPeople = $derived(
		auth.user?.tenantType === 'organization' || auth.user?.tenantType === 'family'
	);
	const isSelected = $derived(driveStore.selectedIds.has(item.id));
	const isFocused = $derived(driveStore.focusedFileId === item.id);
	const showCheckbox = $derived(driveStore.selectedIds.size > 0 || hovered);
	const fileIcon = $derived(getFileIcon(item.mimeType, item.name));
	const isFavorite = $derived(driveStore.favorites.some((f) => f.file_ref === item.id));

	function handleClick(e: MouseEvent) {
		if (e.metaKey || e.ctrlKey) {
			driveStore.toggleSelect(item.id);
		} else {
			driveStore.focusFile(item.id);
		}
	}

	function handleCheckboxClick(e: MouseEvent) {
		e.stopPropagation();
		driveStore.toggleSelect(item.id);
	}

	function startRename() {
		renameValue = item.name;
		renaming = true;
		menuOpen = false;
	}

	async function submitRename() {
		const name = renameValue.trim();
		if (!name || name === item.name) {
			renaming = false;
			return;
		}
		try {
			await driveStore.renameItem(item.id, name, item.isFolder);
			renaming = false;
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.41d470c07d'));
		}
	}

	async function handleTrash() {
		menuOpen = false;
		try {
			await driveStore.trashItem(item.id, item.isFolder);
			toast.success($i18nText('web.routes.drive.FileRow.svelte.26b06b98e3'));
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.bbd6e7d952'));
		}
	}

	async function handleToggleFavorite() {
		menuOpen = false;
		try {
			await driveStore.toggleFavorite('regular', item.id);
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.be295b7506'));
		}
	}

	async function handleCopy() {
		menuOpen = false;
		if (item.isFolder) return;
		try {
			await driveStore.copyFile(item.id);
			toast.success($i18nText('web.routes.drive.FileRow.svelte.b5f4520de0'));
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.f26a8d11ce'));
		}
	}

	function handleMoveClick() {
		menuOpen = false;
		showMoveDialog = true;
	}

	async function handleMoveToFolder(targetFolderId: string | null) {
		try {
			await driveStore.moveItem(item.id, targetFolderId, item.isFolder);
			toast.success($i18nText('web.routes.drive.FileRow.svelte.5a53515527'));
			showMoveDialog = false;
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.2b795201b7'));
			showMoveDialog = false;
		}
	}

	function isFaralDoc(): boolean {
		return (
			item.mimeType === 'application/vnd.faral.doc' ||
			item.name.endsWith('.fdoc') ||
			item.mimeType === 'application/vnd.faral.sheet' ||
			item.name.endsWith('.fxls')
		);
	}

	function isDocxFile(): boolean {
		const name = item.name.toLowerCase();
		return name.endsWith('.docx') || name.endsWith('.doc');
	}

	async function openFaralDoc() {
		try {
			const doc = await docsApi.getDocByFileID(item.id);
			openWindow(`/docs/${doc.id}`, { title: item.name });
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.5e296b1f89'));
		}
	}

	async function convertAndOpenDocx() {
		try {
			toast.success($i18nText('web.routes.drive.FileRow.svelte.097277e5b9'));
			const baseName = item.name.replace(/\.(docx?|DOCX?)$/, '');
			const doc = await docsApi.createDocument({ title: baseName });
			openWindow(`/docs/${doc.id}?import=${item.id}`, { title: baseName });
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.ca28b82206'));
		}
	}

	function handleOpen() {
		menuOpen = false;
		if (item.isFolder) return;

		if (isFaralDoc()) {
			openFaralDoc();
			return;
		}

		if (isSpreadsheetFile(item.name, item.mimeType)) {
			void openDriveSpreadsheet(item);
			return;
		}

		if (isDocxFile()) {
			convertAndOpenDocx();
			return;
		}

		downloadAndDecrypt();
	}

	/** The Download menu item: a Faral document as a Word file, any other file as stored. */
	async function handleDownload() {
		menuOpen = false;
		if (item.isFolder) return;
		if (await downloadFaralFile(item)) return;
		downloadAndDecrypt();
	}

	async function downloadAndDecrypt() {
		try {
			const mime = item.mimeType || 'application/octet-stream';
			const typedBlob = await driveStore.fetchDecryptedFile(item.id, mime, { migrate: true });
			const objectUrl = URL.createObjectURL(typedBlob);

			const viewable = canPreview(mime);
			if (viewable) {
				viewFile(objectUrl, mime, item.name);
			} else {
				saveFile(objectUrl, item.name);
				URL.revokeObjectURL(objectUrl);
			}
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.ad480f294b'));
		}
	}

	// --- Drag & Drop ---
	function handleDragStart(e: DragEvent) {
		if (!e.dataTransfer) return;
		e.dataTransfer.effectAllowed = 'move';
		e.dataTransfer.setData(
			'application/x-drive-item',
			JSON.stringify({ id: item.id, isFolder: item.isFolder })
		);
	}

	function handleDragOver(e: DragEvent) {
		if (!item.isFolder || !e.dataTransfer) return;
		// Accept internal moves (not external file drops — FileList handles those)
		if (!e.dataTransfer.types.includes('application/x-drive-item')) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = 'move';
		dropTarget = true;
	}

	function handleDragLeave() {
		dropTarget = false;
	}

	async function handleDrop(e: DragEvent) {
		dropTarget = false;
		if (!item.isFolder || !e.dataTransfer) return;
		const raw = e.dataTransfer.getData('application/x-drive-item');
		if (!raw) return;
		e.preventDefault();
		e.stopPropagation();
		try {
			const data = JSON.parse(raw) as { id: string; isFolder: boolean };
			if (data.id === item.id) return; // can't drop on self
			await driveStore.moveItem(data.id, item.id, data.isFolder);
			toast.success($i18nText('web.routes.drive.FileRow.svelte.bd66132358'));
		} catch {
			toast.error($i18nText('web.routes.drive.FileRow.svelte.967ae4ef88'));
		}
	}

	function formatSize(bytes?: number): string {
		if (!bytes) return '';
		if (bytes === 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB', 'GB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
	}

	function formatDate(d?: string): string {
		if (!d) return '';
		const dt = new Date(d);
		const day = dt.getDate().toString().padStart(2, '0');
		const mon = (dt.getMonth() + 1).toString().padStart(2, '0');
		const yr = dt.getFullYear().toString().slice(2);
		const hr = dt.getHours().toString().padStart(2, '0');
		const min = dt.getMinutes().toString().padStart(2, '0');
		return `${day}/${mon}/${yr} ${hr}:${min}`;
	}
</script>

<svelte:window
	onclick={() => {
		menuOpen = false;
	}}
	onkeydown={(e) => {
		if (menuOpen && e.key === 'Escape') menuOpen = false;
	}}
/>

<div
	onclick={handleClick}
	ondblclick={() => {
		if (item.isFolder && !isFaralDoc()) driveStore.navigateToFolder(item.id, item.name);
		else handleOpen();
	}}
	onmouseenter={() => (hovered = true)}
	onmouseleave={() => {
		hovered = false;
		dropTarget = false;
	}}
	draggable="true"
	ondragstart={handleDragStart}
	ondragover={handleDragOver}
	ondragleave={handleDragLeave}
	ondrop={handleDrop}
	data-file-item
	class="group flex w-full cursor-pointer items-center gap-3 rounded-md px-4 py-2 text-left text-sm"
	style="
		background-color: {dropTarget
		? 'color-mix(in srgb, var(--color-accent) 15%, transparent)'
		: isSelected
			? 'var(--color-accent-subtle)'
			: isFocused
				? 'color-mix(in srgb, var(--color-accent) 8%, transparent)'
				: odd
					? 'transparent'
					: 'color-mix(in srgb, var(--color-text-primary) 3%, transparent)'};
		color: var(--color-text-primary);
		{dropTarget
		? 'outline: 2px solid var(--color-accent); outline-offset: -2px; border-radius: 6px;'
		: ''}
	"
	role="button"
	tabindex="0"
	onkeydown={(e) => {
		if (e.key === 'Enter') handleClick(e as unknown as MouseEvent);
	}}
>
	<!-- Checkbox / Icon -->
	<div class="flex h-8 w-8 shrink-0 items-center justify-center">
		{#if showCheckbox}
			<button
				onclick={handleCheckboxClick}
				class="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border"
				style="
					border-color: {isSelected ? 'var(--color-accent)' : 'var(--color-checkbox-border)'};
					background-color: {isSelected ? 'var(--color-accent)' : 'transparent'};
				"
			>
				{#if isSelected}
					<svg
						class="h-3 w-3"
						fill="none"
						stroke="var(--color-text-inverse)"
						stroke-width="3"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M20 6L9 17l-5-5" />
					</svg>
				{/if}
			</button>
		{:else}
			<div class="rounded" style="color: {item.isFolder ? 'var(--color-accent)' : fileIcon.color};">
				{#if item.isFolder}
					<svg
						class="h-5 w-5"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
					</svg>
				{:else}
					<svg
						class="h-5 w-5"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={fileIcon.icon} />
					</svg>
				{/if}
			</div>
		{/if}
	</div>

	<!-- Name -->
	<div class="flex min-w-0 flex-1 items-center gap-2">
		{#if renaming}
			<input
				type="text"
				bind:value={renameValue}
				class="w-full rounded border px-2 py-0.5 text-sm"
				style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
				onkeydown={(e) => {
					if (e.key === 'Enter') submitRename();
					if (e.key === 'Escape') renaming = false;
				}}
				onblur={submitRename}
				onclick={(e) => e.stopPropagation()}
				{@attach (el) => el.focus()}
			/>
		{:else}
			<span class="truncate">{item.name}</span>
			{#if isFavorite}
				<svg
					class="h-3.5 w-3.5 shrink-0"
					style="color: var(--color-warning);"
					fill="currentColor"
					stroke="currentColor"
					stroke-width="1"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
				</svg>
			{/if}
		{/if}
	</div>

	<!-- Size -->
	<span
		class="drive-col-hide w-20 shrink-0 text-right text-xs"
		style="color: var(--color-text-tertiary);"
	>
		{item.isFolder ? '' : formatSize(item.size)}
	</span>

	<!-- Created -->
	<span
		class="drive-col-hide w-28 shrink-0 text-right text-xs"
		style="color: var(--color-text-tertiary);"
	>
		{formatDate(item.created)}
	</span>

	<!-- Modified -->
	<span
		class="drive-col-hide w-28 shrink-0 text-right text-xs"
		style="color: var(--color-text-tertiary);"
	>
		{formatDate(item.modified)}
	</span>

	<!-- Actions -->
	<div
		class="relative flex w-8 shrink-0 items-center justify-center opacity-0 group-hover:opacity-100"
	>
		<button
			bind:this={menuButtonEl}
			onclick={(e) => {
				e.stopPropagation();
				menuOpen = !menuOpen;
			}}
			aria-label={$i18nText('context.6434d35945dee700', { p0: String(item.name) })}
			aria-haspopup="menu"
			aria-expanded={menuOpen}
			class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
			style="color: var(--color-text-tertiary);"
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} />
			</svg>
		</button>

		{#if menuOpen}
			<div
				class="absolute right-0 top-full z-50 mt-1 w-40 rounded-lg border py-1 shadow-lg"
				style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary);"
				role="menu"
				tabindex="-1"
				onclick={(e) => e.stopPropagation()}
				onkeydown={handleMenuKeydown}
			>
				<button
					role="menuitem"
					onclick={startRename}
					class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
					style="color: var(--color-text-primary);"
				>
					{$i18nText('web.routes.drive.FileRow.svelte.47de95e76b')}
				</button>
				<button
					role="menuitem"
					onclick={handleMoveClick}
					class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
					style="color: var(--color-text-primary);"
				>
					{$i18nText('web.routes.drive.FileRow.svelte.cc6a3c167f')}
				</button>
				<button
					role="menuitem"
					onclick={() => {
						menuOpen = false;
						showShareDialog = true;
					}}
					class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
					style="color: var(--color-text-primary);"
				>
					{$i18nText('web.routes.drive.FileRow.svelte.9da7b833c5')}
				</button>
				{#if !item.isFolder}
					<button
						role="menuitem"
						onclick={handleDownload}
						class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
						style="color: var(--color-text-primary);"
					>
						{$i18nText('web.routes.drive.FileRow.svelte.2fff334579')}
					</button>
					<button
						role="menuitem"
						onclick={handleCopy}
						class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
						style="color: var(--color-text-primary);"
					>
						{$i18nText('web.routes.drive.FileRow.svelte.ca428a184c')}
					</button>
				{/if}
				<button
					role="menuitem"
					onclick={handleToggleFavorite}
					class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
					style="color: var(--color-text-primary);"
				>
					{isFavorite
						? $i18nText('context.e8c9e68a3817f7c5')
						: $i18nText('context.801affbf8f572e7a')}
				</button>
				<div
					role="separator"
					class="my-1 border-t"
					style="border-color: var(--color-border-subtle);"
				></div>
				<button
					role="menuitem"
					onclick={handleTrash}
					class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
					style="color: var(--color-danger);"
				>
					{$i18nText('web.routes.drive.FileRow.svelte.51ca86bde8')}
				</button>
			</div>
		{/if}
	</div>
</div>

{#if showMoveDialog}
	<MoveToFolderDialog
		itemId={item.id}
		itemName={item.name}
		currentParentId={driveStore.currentFolderId}
		onmove={handleMoveToFolder}
		onclose={() => {
			showMoveDialog = false;
		}}
	/>
{/if}

{#if showShareDialog}
	<ShareDialog
		item={{ id: item.id, name: item.name, isFolder: item.isFolder }}
		people={canShareWithPeople}
		onclose={() => {
			showShareDialog = false;
		}}
	/>
{/if}
