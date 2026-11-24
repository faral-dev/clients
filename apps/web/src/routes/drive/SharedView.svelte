<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import * as docsApi from '$lib/api/docs.js';
	import type { DriveItem } from '$lib/api/types.js';
	import type { SharedNode } from '$lib/api/drive.js';
	import {
		ICON_FOLDER,
		ICON_MORE,
		ICON_PLUS,
		ICON_UPLOAD,
		ICON_USER_PLUS,
		getFileIcon
	} from '$lib/icons.js';
	import { canPreview, openWindow, viewFile, saveFile } from '$lib/utils/platform.js';
	import { onMount } from 'svelte';
	import { getDirectory } from '$lib/api/contacts.js';
	import { docsStore } from '$lib/stores/docs.svelte.js';
	import { myUserId } from '$lib/vault/drive-keys.js';
	import NameDialog from './NameDialog.svelte';
	import SharedMoveDialog from './SharedMoveDialog.svelte';

	// What other people in the organization shared with the caller: the shared files and folders,
	// and inside a shared folder, what it holds. Everything here can be viewed and downloaded; in a
	// folder shared with them to edit, they can also add, rename, move and trash
	// (docs/architecture/README.md, Drive, "Editing what is shared").

	type Row = DriveItem & Partial<Pick<SharedNode, 'shared_by_email' | 'shared_at'>>;

	const inFolder = $derived(driveStore.sharedPath.length > 0);
	const rows = $derived<Row[]>(
		[...(inFolder ? driveStore.sharedItems : driveStore.sharedWithMe)].sort(
			(a, b) => Number(b.is_folder) - Number(a.is_folder) || a.name.localeCompare(b.name)
		)
	);
	let opening = $state<string | null>(null);
	const canEdit = $derived(inFolder && driveStore.sharedPermission === 'edit');

	// Who made or last changed an item, by name.
	let names = $state<Map<string, string>>(new Map());
	let me = $state<string | null>(null);
	onMount(() => {
		void getDirectory()
			.then((dir) => (names = new Map(dir.map((d) => [d.userId, d.name]))))
			.catch(() => {});
		void myUserId()
			.then((id) => (me = id))
			.catch(() => {});
	});
	function who(id?: string): string | null {
		if (!id) return null;
		if (id === me) return $i18nText('context.9eefd1c221be4e8f');
		return names.get(id) ?? null;
	}
	function byline(item: Row): string | null {
		const editedBy =
			item.updated_by && item.updated_by !== item.created_by ? who(item.updated_by) : null;
		if (editedBy) return $i18nText('dynamic.7ebcd46fc16bce64', { p0: String(editedBy) });
		const createdBy =
			item.created_by && item.created_by !== item.owner_id ? who(item.created_by) : null;
		return createdBy ? $i18nText('dynamic.47ba7d89a7001265', { p0: String(createdBy) }) : null;
	}

	// Editing
	let menuFor = $state<string | null>(null);
	let naming = $state<{ kind: 'folder' } | { kind: 'rename'; item: Row } | null>(null);
	let moving = $state<Row | null>(null);
	let fileInput = $state<HTMLInputElement>();

	function failed(err: unknown, what: string) {
		toast.error(err instanceof Error && err.message ? err.message : what);
	}

	async function upload(files: FileList | null) {
		for (const file of Array.from(files ?? [])) {
			try {
				await driveStore.uploadToShared(file);
			} catch (err) {
				failed(err, $i18nText('dynamic.3a4445efa36d40c0', { p0: String(file.name) }));
			}
		}
		if (fileInput) fileInput.value = '';
	}

	async function newDocument(kind: 'document' | 'spreadsheet') {
		try {
			const parent = driveStore.editableSharedFolder();
			const doc =
				kind === 'document'
					? await docsStore.createDocument(
							$i18nText('web.routes.drive.SharedView.svelte.7df19b977d'),
							false,
							'document',
							undefined,
							parent
						)
					: await docsStore.createSpreadsheet(undefined, parent);
			await driveStore.loadSharedFolder();
			if (doc) openWindow(`/docs/${doc.id}`, { title: doc.title });
		} catch (err) {
			failed(err, $i18nText('bound.15e589353f540d1be2c7.5', { p0: String(kind) }));
		}
	}

	async function trash(item: Row) {
		menuFor = null;
		try {
			await driveStore.trashSharedItem(item);
			toast.success($i18nText('dynamic.0bab129e09275657', { p0: String(item.name) }));
		} catch (err) {
			failed(err, $i18nText('dynamic.366bde069f7f2793', { p0: String(item.name) }));
		}
	}

	function formatDate(d?: string): string {
		return d
			? new Date(d).toLocaleDateString($languageLocale, {
					month: 'short',
					day: 'numeric',
					year: 'numeric'
				})
			: '';
	}

	function isFaralDoc(item: Row): boolean {
		return (
			item.mime_type === 'application/vnd.faral.doc' ||
			item.mime_type === 'application/vnd.faral.sheet' ||
			item.name.endsWith('.fdoc') ||
			item.name.endsWith('.fxls')
		);
	}

	async function open(item: Row) {
		if (item.is_folder) {
			await driveStore.openSharedPath([...driveStore.sharedPath, { id: item.id, name: item.name }]);
			return;
		}
		opening = item.id;
		try {
			if (isFaralDoc(item)) {
				const doc = await docsApi.getDocByFileID(item.id);
				openWindow(`/docs/${doc.id}`, { title: item.name });
				return;
			}
			const mime = item.mime_type || 'application/octet-stream';
			const blob = await driveStore.fetchSharedFile(item);
			const url = URL.createObjectURL(new Blob([blob], { type: mime }));
			if (canPreview(mime)) {
				viewFile(url, mime, item.name);
			} else {
				saveFile(url, item.name);
				URL.revokeObjectURL(url);
			}
		} catch (err) {
			toast.error(
				err instanceof Error && err.message
					? err.message
					: $i18nText('dynamic.a1a1da6beb45b4d6', { p0: String(item.name) })
			);
		} finally {
			opening = null;
		}
	}

	async function download(item: Row) {
		opening = item.id;
		try {
			const blob = await driveStore.fetchSharedFile(item);
			const url = URL.createObjectURL(blob);
			saveFile(url, item.name);
			URL.revokeObjectURL(url);
		} catch (err) {
			toast.error(
				err instanceof Error && err.message
					? err.message
					: $i18nText('dynamic.1921ccb7a887e4a1', { p0: String(item.name) })
			);
		} finally {
			opening = null;
		}
	}
</script>

<div class="flex flex-1 flex-col overflow-hidden">
	<nav
		class="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b px-4 text-sm"
		style="border-color: var(--color-border-primary);"
		aria-label={$i18nText('web.routes.drive.SharedView.svelte.50b0c455d0')}
	>
		<svg
			class="h-4 w-4 shrink-0"
			style="color: var(--color-text-tertiary);"
			fill="none"
			stroke="currentColor"
			stroke-width="1.6"
			viewBox="0 0 24 24"
			aria-hidden="true"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_USER_PLUS} />
		</svg>
		{#if inFolder}
			<button
				type="button"
				class="shrink-0 cursor-pointer rounded px-1 hover:underline"
				style="color: var(--color-text-secondary);"
				onclick={() => driveStore.openSharedPath([])}
			>
				{$i18nText('web.routes.drive.SharedView.svelte.49d8dec421')}
			</button>
			{#each driveStore.sharedPath as crumb, i (crumb.id)}
				<span aria-hidden="true" style="color: var(--color-text-tertiary);">/</span>
				{#if i === driveStore.sharedPath.length - 1}
					<span
						class="truncate font-semibold"
						style="color: var(--color-text-primary);"
						aria-current="page">{crumb.name}</span
					>
				{:else}
					<button
						type="button"
						class="truncate cursor-pointer rounded px-1 hover:underline"
						style="color: var(--color-text-secondary);"
						onclick={() => driveStore.openSharedPath(driveStore.sharedPath.slice(0, i + 1))}
					>
						{crumb.name}
					</button>
				{/if}
			{/each}
		{:else}
			<span class="font-semibold" style="color: var(--color-text-primary);"
				>{$i18nText('web.routes.drive.SharedView.svelte.cc2e11ef69')}</span
			>
		{/if}
		{#if canEdit}
			<div
				class="ml-auto flex shrink-0 items-center gap-1"
				role="toolbar"
				aria-label={$i18nText('web.routes.drive.SharedView.svelte.c77184dd68')}
			>
				<button type="button" class="tool" onclick={() => fileInput?.click()}>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
						aria-hidden="true"
						><path stroke-linecap="round" stroke-linejoin="round" d={ICON_UPLOAD} /></svg
					>
					{$i18nText('web.routes.drive.SharedView.svelte.a5e554ae8d')}
				</button>
				<button type="button" class="tool" onclick={() => (naming = { kind: 'folder' })}>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
						aria-hidden="true"
						><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
					>
					{$i18nText('web.routes.drive.SharedView.svelte.d639294eee')}
				</button>
				<button type="button" class="tool" onclick={() => newDocument('document')}
					>{$i18nText('web.routes.drive.SharedView.svelte.3586d4b426')}</button
				>
				<button type="button" class="tool" onclick={() => newDocument('spreadsheet')}
					>{$i18nText('web.routes.drive.SharedView.svelte.67d3cbdaea')}</button
				>
				<input
					bind:this={fileInput}
					type="file"
					multiple
					class="hidden"
					aria-hidden="true"
					tabindex="-1"
					onchange={(e) => upload((e.currentTarget as HTMLInputElement).files)}
				/>
			</div>
		{:else if inFolder}
			<span class="ml-auto shrink-0 text-xs" style="color: var(--color-text-tertiary);"
				>{$i18nText('web.routes.drive.SharedView.svelte.3750dfc25e')}</span
			>
		{/if}
	</nav>

	{#if driveStore.sharedLoading}
		<p class="p-6 text-sm" style="color: var(--color-text-tertiary);">
			{$i18nText('web.routes.drive.SharedView.svelte.c5cf72e635')}
		</p>
	{:else if rows.length === 0}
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
				aria-hidden="true"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d={inFolder ? ICON_FOLDER : ICON_USER_PLUS}
				/>
			</svg>
			{#if inFolder}
				<p class="text-sm">{$i18nText('web.routes.drive.SharedView.svelte.b3173bbc52')}</p>
			{:else}
				<p class="text-sm">{$i18nText('web.routes.drive.SharedView.svelte.0d5f40eaa0')}</p>
				<p class="mt-1 text-xs">{$i18nText('web.routes.drive.SharedView.svelte.798d68c8da')}</p>
			{/if}
		</div>
	{:else}
		<ul class="flex-1 overflow-y-auto">
			{#each rows as item (item.id)}
				{@const icon = getFileIcon(item.mime_type, item.name)}
				<li
					class="flex items-center gap-3 border-b px-4 py-2 text-sm"
					style="border-color: var(--color-border-subtle); color: var(--color-text-primary);"
				>
					<button
						type="button"
						class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded text-left"
						onclick={() => open(item)}
						disabled={opening === item.id}
						aria-label={item.is_folder
							? $i18nText('context.5922d4423d85d194', { p0: String(item.name) })
							: $i18nText('context.520506aaf46e4902', { p0: String(item.name) })}
					>
						<svg
							class="h-5 w-5 shrink-0"
							style="color: {item.is_folder ? 'var(--color-accent)' : icon.color};"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
							viewBox="0 0 24 24"
							aria-hidden="true"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d={item.is_folder ? ICON_FOLDER : icon.icon}
							/>
						</svg>
						<span class="truncate">{item.name}</span>
					</button>
					{#if item.shared_by_email}
						<span
							class="drive-col-hide shrink-0 truncate text-xs"
							style="color: var(--color-text-tertiary);"
							>{$i18nText('dynamic.b57738a82df282af', { p0: String(item.shared_by_email) })}</span
						>
					{:else if byline(item)}
						<span
							class="drive-col-hide shrink-0 truncate text-xs"
							style="color: var(--color-text-tertiary);">{byline(item)}</span
						>
					{/if}
					<span
						class="drive-col-hide w-24 shrink-0 text-right text-xs"
						style="color: var(--color-text-tertiary);"
					>
						{formatDate(item.shared_at ?? item.updated_at)}
					</span>
					{#if !item.is_folder && !isFaralDoc(item)}
						<button
							type="button"
							class="shrink-0 cursor-pointer rounded px-2 py-1 text-xs disabled:opacity-40"
							style="color: var(--color-text-secondary);"
							onclick={() => download(item)}
							disabled={opening === item.id}
							aria-label={$i18nText('dynamic.5a1fab8f04c4b8f1', { p0: String(item.name) })}
						>
							{$i18nText('web.routes.drive.SharedView.svelte.534be702e1')}
						</button>
					{/if}
					{#if canEdit}
						<div class="relative shrink-0">
							<button
								type="button"
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								aria-label={$i18nText('dynamic.b29ec3f61f456828', { p0: String(item.name) })}
								aria-haspopup="menu"
								aria-expanded={menuFor === item.id}
								onclick={() => (menuFor = menuFor === item.id ? null : item.id)}
							>
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									aria-hidden="true"
									><path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} /></svg
								>
							</button>
							{#if menuFor === item.id}
								<div
									role="menu"
									tabindex="-1"
									class="absolute right-0 top-full z-50 mt-1 w-36 rounded-lg border py-1 shadow-lg"
									style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary);"
									onkeydown={(e) => {
										if (e.key === 'Escape') menuFor = null;
									}}
								>
									<button
										type="button"
										role="menuitem"
										class="menu-item"
										onclick={() => {
											menuFor = null;
											naming = { kind: 'rename', item };
										}}>{$i18nText('web.routes.drive.SharedView.svelte.4a904c7d16')}</button
									>
									<button
										type="button"
										role="menuitem"
										class="menu-item"
										onclick={() => {
											menuFor = null;
											moving = item;
										}}>{$i18nText('web.routes.drive.SharedView.svelte.1e2bacd23d')}</button
									>
									<button
										type="button"
										role="menuitem"
										class="menu-item"
										style="color: var(--color-danger);"
										onclick={() => trash(item)}
										>{$i18nText('web.routes.drive.SharedView.svelte.b429e748b0')}</button
									>
								</div>
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

{#if naming?.kind === 'folder'}
	<NameDialog
		title={$i18nText('web.routes.drive.SharedView.svelte.1a52533dca')}
		confirmLabel={$i18nText('web.routes.drive.SharedView.svelte.5688da383b')}
		onsubmit={(name) => driveStore.createSharedFolder(name)}
		onclose={() => (naming = null)}
	/>
{:else if naming?.kind === 'rename'}
	{@const target = naming.item}
	<NameDialog
		title={$i18nText('dynamic.c2d10f020784a885', { p0: String(target.name) })}
		initial={target.name}
		confirmLabel={$i18nText('web.routes.drive.SharedView.svelte.a2ab20c914')}
		onsubmit={(name) => driveStore.renameSharedItem(target, name)}
		onclose={() => (naming = null)}
	/>
{/if}

{#if moving && driveStore.sharedPath[0]}
	{@const target = moving}
	<SharedMoveDialog
		item={target}
		root={driveStore.sharedPath[0]}
		onmove={(folderId) => driveStore.moveSharedItem(target, folderId)}
		onclose={() => (moving = null)}
	/>
{/if}

<style>
	.tool {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		border-radius: 6px;
		padding: 4px 8px;
		font-size: 12px;
		cursor: pointer;
		color: var(--color-text-secondary);
	}
	.tool:hover {
		background: var(--color-bg-secondary);
	}
	.menu-item {
		display: block;
		width: 100%;
		padding: 6px 12px;
		text-align: left;
		font-size: 13px;
		cursor: pointer;
		color: var(--color-text-primary);
	}
	.menu-item:hover {
		background: var(--color-bg-secondary);
	}
	.tool:focus-visible,
	.menu-item:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: -2px;
	}
</style>
