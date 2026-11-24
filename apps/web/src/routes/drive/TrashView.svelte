<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import * as driveApi from '$lib/api/drive.js';
	import { ICON_TRASH, ICON_FOLDER, ICON_LOCK, ICON_MORE, getFileIcon } from '$lib/icons.js';
	import type { DriveItem, VaultFile } from '$lib/api/types.js';

	let regularTrashed = $state<DriveItem[]>([]);
	let vaultTrashed = $state<VaultFile[]>([]);
	let loading = $state(true);
	let selectedIds = $state<Set<string>>(new Set());

	type TrashEntry = {
		key: string;
		kind: 'regular' | 'vault';
		id: string;
		name: string;
		isFolder: boolean;
		mimeType?: string | null;
		size?: number;
		created?: string | null;
		modified?: string | null;
		isVault: boolean;
	};

	const allEntries = $derived.by((): TrashEntry[] => {
		const entries: TrashEntry[] = [];
		for (const item of regularTrashed) {
			entries.push({
				key: `r:${item.id}`,
				kind: 'regular',
				id: item.id,
				name: item.name,
				isFolder: item.is_folder,
				mimeType: item.is_folder ? undefined : item.mime_type,
				size: driveApi.shownSize(item),
				created: item.created_at,
				modified: item.updated_at,
				isVault: false
			});
		}
		for (const file of vaultTrashed) {
			entries.push({
				key: `v:${file.id}`,
				kind: 'vault',
				id: file.id,
				name: file.encrypted_name,
				isFolder: false,
				isVault: true,
				modified: file.deleted_at
			});
		}
		return entries;
	});

	const selectionCount = $derived(selectedIds.size);
	const isAllSelected = $derived(allEntries.length > 0 && selectionCount === allEntries.length);
	const isSomeSelected = $derived(selectionCount > 0 && !isAllSelected);

	$effect(() => {
		loadTrash();
	});

	async function loadTrash() {
		loading = true;
		try {
			const [regular, vault] = await Promise.all([
				driveApi.listTrash(),
				driveApi.listVaultTrash().catch(() => ({ files: [] }))
			]);
			regularTrashed = regular;
			vaultTrashed = vault.files;
		} catch {
			regularTrashed = [];
			vaultTrashed = [];
		} finally {
			loading = false;
			selectedIds = new Set();
		}
	}

	const isEmpty = $derived(regularTrashed.length === 0 && vaultTrashed.length === 0);
	let emptyingTrash = $state(false);

	async function handleEmptyTrash() {
		if (emptyingTrash || isEmpty) return;
		emptyingTrash = true;
		try {
			// Purge regular trash
			if (regularTrashed.length > 0) {
				await driveApi.emptyTrash();
			}
			// Purge vault trash items individually
			for (const f of vaultTrashed) {
				try {
					await driveStore.purgeVaultFile(f.id);
				} catch {
					/* continue */
				}
			}
			toast.success($i18nText('web.routes.drive.TrashView.svelte.4945c9b865'));
			await loadTrash();
		} catch {
			toast.error($i18nText('web.routes.drive.TrashView.svelte.e5155a8482'));
		} finally {
			emptyingTrash = false;
		}
	}

	function toggleSelect(key: string) {
		const next = new Set(selectedIds);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		selectedIds = next;
	}

	function selectAll() {
		selectedIds = new Set(allEntries.map((e) => e.key));
	}

	function clearSelection() {
		selectedIds = new Set();
	}

	function handleSelectAll(e: MouseEvent) {
		e.stopPropagation();
		if (isAllSelected) clearSelection();
		else selectAll();
	}

	function handleRowClick(e: MouseEvent, key: string) {
		if (e.metaKey || e.ctrlKey) {
			toggleSelect(key);
		} else {
			selectedIds = new Set([key]);
		}
	}

	let bulkBusy = $state(false);

	async function handleBulkRestore() {
		if (bulkBusy || selectionCount === 0) return;
		bulkBusy = true;
		const count = selectionCount;
		const entries = allEntries.filter((e) => selectedIds.has(e.key));
		let errors = 0;
		for (const entry of entries) {
			try {
				if (entry.kind === 'regular') await driveStore.restoreItem(entry.id);
				else await driveStore.restoreVaultFile(entry.id);
			} catch {
				errors++;
			}
		}
		bulkBusy = false;
		if (errors > 0) toast.error($i18nText('dynamic.b34ff958311bb2e8', { p0: String(errors) }));
		else
			toast.success(
				count === 1
					? $i18nText('context.8fec3ca00170deb7')
					: $i18nText('context.9e7952482075f2b2', { p0: String(count) })
			);
		await loadTrash();
	}

	async function handleBulkPurge() {
		if (bulkBusy || selectionCount === 0) return;
		bulkBusy = true;
		const count = selectionCount;
		const entries = allEntries.filter((e) => selectedIds.has(e.key));
		let errors = 0;
		for (const entry of entries) {
			try {
				if (entry.kind === 'regular') await driveApi.purgeTrashItem(entry.id);
				else await driveStore.purgeVaultFile(entry.id);
			} catch {
				errors++;
			}
		}
		bulkBusy = false;
		if (errors > 0) toast.error($i18nText('dynamic.a2f1663ff6bb02e6', { p0: String(errors) }));
		else
			toast.success(
				count === 1
					? $i18nText('context.a596c258f5dc22c8')
					: $i18nText('context.677dab5e9100e28c', { p0: String(count) })
			);
		await loadTrash();
	}

	async function handleRestore(entry: TrashEntry) {
		try {
			if (entry.kind === 'regular') await driveStore.restoreItem(entry.id);
			else await driveStore.restoreVaultFile(entry.id);
			toast.success($i18nText('web.routes.drive.TrashView.svelte.44f09f8a03'));
			await loadTrash();
		} catch {
			toast.error($i18nText('web.routes.drive.TrashView.svelte.bd5902ed7d'));
		}
	}

	async function handlePurge(entry: TrashEntry) {
		try {
			if (entry.kind === 'regular') await driveApi.purgeTrashItem(entry.id);
			else await driveStore.purgeVaultFile(entry.id);
			toast.success($i18nText('web.routes.drive.TrashView.svelte.50f1fb1087'));
			await loadTrash();
		} catch {
			toast.error($i18nText('web.routes.drive.TrashView.svelte.94ef032eca'));
		}
	}

	// Permanent deletion cannot be undone, so each way into it asks first and names what goes.
	let pendingPurge = $state<{ title: string; message: string; run: () => void } | null>(null);

	function namesOf(entries: TrashEntry[]): string {
		const names = entries
			.slice(0, 5)
			.map((e) => `“${e.name}”`)
			.join(', ');
		return entries.length > 5
			? $i18nText('dynamic.8e3224cb2ac43a6a', { p0: String(names), p1: String(entries.length - 5) })
			: names;
	}

	function askPurge(entry: TrashEntry) {
		pendingPurge = {
			title: $i18nText('web.routes.drive.TrashView.svelte.678c1ce5d1'),
			message: $i18nText('dynamic.efa144885abbf436', { p0: String(entry.name) }),
			run: () => void handlePurge(entry)
		};
	}

	function askBulkPurge() {
		if (bulkBusy || selectionCount === 0) return;
		const entries = allEntries.filter((e) => selectedIds.has(e.key));
		pendingPurge = {
			title:
				entries.length === 1
					? $i18nText('context.3c25877bd9bf3e65')
					: $i18nText('context.aa2650f749893ce9', { p0: String(entries.length) }),
			message: $i18nText('dynamic.77da0ed038bc5575', { p0: String(namesOf(entries)) }),
			run: () => void handleBulkPurge()
		};
	}

	function askEmptyTrash() {
		if (emptyingTrash || isEmpty) return;
		pendingPurge = {
			title: $i18nText('web.routes.drive.TrashView.svelte.c35cd3dda7'),
			message: $i18nText('web.routes.drive.TrashView.svelte.ba181dec61'),
			run: () => void handleEmptyTrash()
		};
	}

	// Per-row menu state
	let openMenuKey = $state<string | null>(null);

	function isInputFocused(): boolean {
		const el = document.activeElement;
		if (!el) return false;
		const tag = el.tagName;
		return tag === 'INPUT' || tag === 'TEXTAREA' || (el as HTMLElement).isContentEditable;
	}

	function handleKeydown(e: KeyboardEvent) {
		if (isInputFocused()) return;
		if ((e.metaKey || e.ctrlKey) && e.key === 'a') {
			e.preventDefault();
			selectAll();
		}
		if ((e.key === 'Delete' || e.key === 'Backspace') && selectionCount > 0) {
			e.preventDefault();
			askBulkPurge();
		}
		if (e.key === 'Escape' && openMenuKey) {
			openMenuKey = null;
			return;
		}
		if (e.key === 'Escape' && selectionCount > 0) {
			e.preventDefault();
			clearSelection();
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

	function formatDate(d?: string | null): string {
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
	onkeydown={handleKeydown}
	onclick={() => {
		openMenuKey = null;
	}}
/>

<div class="flex flex-1 flex-col overflow-hidden">
	<div
		class="flex h-11 shrink-0 items-center gap-2 border-b px-4"
		style="border-color: var(--color-border-primary);"
	>
		<svg
			class="h-4 w-4"
			style="color: var(--color-text-tertiary);"
			fill="none"
			stroke="currentColor"
			stroke-width="1.6"
			viewBox="0 0 24 24"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
		</svg>
		<span class="text-sm font-semibold" style="color: var(--color-text-primary);"
			>{$i18nText('web.routes.drive.TrashView.svelte.09e8b85082')}</span
		>
		<div class="flex-1"></div>
		{#if !isEmpty && !loading}
			<button
				onclick={askEmptyTrash}
				disabled={emptyingTrash}
				class="cursor-pointer text-xs font-medium disabled:opacity-50"
				style="color: var(--color-danger);"
			>
				{emptyingTrash
					? $i18nText('context.132cda3ed03bc12b')
					: $i18nText('context.efe6206c64e6035a')}
			</button>
		{/if}
	</div>

	<!-- Selection bar -->
	{#if selectionCount > 0}
		<div
			class="flex shrink-0 items-center gap-3 border-b px-4 py-1.5"
			style="border-color: var(--color-border-primary); background-color: var(--color-accent-subtle);"
		>
			<span class="text-sm font-medium" style="color: var(--color-text-primary);"
				>{$i18nText('dynamic.b8c0e67ac7b30648', { p0: String(selectionCount) })}</span
			>
			<button
				onclick={handleBulkRestore}
				disabled={bulkBusy}
				class="flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-sm hover:opacity-80 disabled:opacity-50"
				style="color: var(--color-accent);"
			>
				{$i18nText('web.routes.drive.TrashView.svelte.6536440c8b')}
			</button>
			<button
				onclick={askBulkPurge}
				disabled={bulkBusy}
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
				{$i18nText('web.routes.drive.TrashView.svelte.492b1faaab')}
			</button>
			<div class="flex-1"></div>
			<button
				onclick={clearSelection}
				class="cursor-pointer text-xs hover:opacity-80"
				style="color: var(--color-text-tertiary);"
			>
				{$i18nText('web.routes.drive.TrashView.svelte.9eb9752c93')}
			</button>
		</div>
	{/if}

	{#if loading}
		<div class="flex flex-1 items-center justify-center">
			<div
				class="h-6 w-6 animate-spin rounded-full border-2 border-t-transparent"
				style="border-color: var(--color-accent); border-top-color: transparent;"
			></div>
		</div>
	{:else if isEmpty}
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
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
			</svg>
			<p class="text-sm">{$i18nText('web.routes.drive.TrashView.svelte.9686dfb413')}</p>
		</div>
	{:else}
		<!-- Column header with select-all — matches FileList -->
		<div class="flex-1 overflow-y-auto px-2">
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
				<div class="min-w-0 flex-1">
					{$i18nText('web.routes.drive.TrashView.svelte.c7993c9a0d')}
				</div>
				<div class="w-20 shrink-0 text-right">
					{$i18nText('web.routes.drive.TrashView.svelte.24b9eb6364')}
				</div>
				<div class="w-28 shrink-0 text-right">
					{$i18nText('web.routes.drive.TrashView.svelte.4da83ea05c')}
				</div>
				<div class="w-28 shrink-0 text-right">
					{$i18nText('web.routes.drive.TrashView.svelte.dac40d7881')}
				</div>
				<div class="w-8 shrink-0"></div>
			</div>

			<div class="flex flex-col">
				{#each allEntries as entry, i (entry.key)}
					{@const checked = selectedIds.has(entry.key)}
					{@const fileIcon = entry.isFolder ? null : getFileIcon(entry.mimeType, entry.name)}
					{@const isMenuOpen = openMenuKey === entry.key}
					<div
						role="button"
						tabindex="0"
						aria-pressed={checked}
						onkeydown={(e) => {
							if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
								e.preventDefault();
								selectedIds = new Set([entry.key]);
							}
						}}
						class="group flex w-full cursor-pointer items-center gap-3 rounded-md px-4 py-2 text-left text-sm"
						style="
							background-color: {checked
							? 'var(--color-accent-subtle)'
							: i % 2 === 0
								? 'transparent'
								: 'color-mix(in srgb, var(--color-text-primary) 3%, transparent)'};
							color: var(--color-text-primary);
						"
						onclick={(e) => handleRowClick(e, entry.key)}
					>
						<!-- Checkbox / Icon — same swap pattern as FileRow -->
						<div class="flex h-8 w-8 shrink-0 items-center justify-center">
							{#if checked || selectedIds.size > 0}
								<button
									onclick={(e) => {
										e.stopPropagation();
										toggleSelect(entry.key);
									}}
									aria-label={$i18nText('context.8e4e23e21e6a09b3', { p0: String(entry.name) })}
									aria-pressed={checked}
									class="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border"
									style="
										border-color: {checked ? 'var(--color-accent)' : 'var(--color-checkbox-border)'};
										background-color: {checked ? 'var(--color-accent)' : 'transparent'};
									"
								>
									{#if checked}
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
								<div
									class="rounded"
									style="color: {entry.isVault
										? 'var(--color-text-tertiary)'
										: entry.isFolder
											? 'var(--color-accent)'
											: (fileIcon?.color ?? 'var(--color-text-tertiary)')};"
								>
									{#if entry.isVault}
										<svg
											class="h-5 w-5"
											fill="none"
											stroke="currentColor"
											stroke-width="1.6"
											viewBox="0 0 24 24"
										>
											<path stroke-linecap="round" stroke-linejoin="round" d={ICON_LOCK} />
										</svg>
									{:else if entry.isFolder}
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
											<path
												stroke-linecap="round"
												stroke-linejoin="round"
												d={fileIcon?.icon ?? ''}
											/>
										</svg>
									{/if}
								</div>
								<!-- Show checkbox on hover (replaces icon) -->
								<button
									onclick={(e) => {
										e.stopPropagation();
										toggleSelect(entry.key);
									}}
									aria-label={$i18nText('context.8e4e23e21e6a09b3', { p0: String(entry.name) })}
									aria-pressed={false}
									class="absolute flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
									style="
										border-color: var(--color-checkbox-border);
										background-color: transparent;
									"
								>
								</button>
							{/if}
						</div>

						<!-- Name -->
						<div class="flex min-w-0 flex-1 items-center gap-2">
							<span class="truncate">{entry.name}</span>
							{#if entry.isVault}
								<svg
									class="h-3.5 w-3.5 shrink-0"
									style="color: var(--color-text-tertiary);"
									fill="none"
									stroke="currentColor"
									stroke-width="1.6"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_LOCK} />
								</svg>
							{/if}
						</div>

						<!-- Size -->
						<span
							class="w-20 shrink-0 text-right text-xs"
							style="color: var(--color-text-tertiary);"
						>
							{entry.isFolder ? '' : formatSize(entry.size)}
						</span>

						<!-- Created -->
						<span
							class="w-28 shrink-0 text-right text-xs"
							style="color: var(--color-text-tertiary);"
						>
							{formatDate(entry.created)}
						</span>

						<!-- Modified -->
						<span
							class="w-28 shrink-0 text-right text-xs"
							style="color: var(--color-text-tertiary);"
						>
							{formatDate(entry.modified)}
						</span>

						<!-- Actions menu — same pattern as FileRow -->
						<div
							class="relative flex w-8 shrink-0 items-center justify-center opacity-0 group-hover:opacity-100"
						>
							<button
								onclick={(e) => {
									e.stopPropagation();
									openMenuKey = isMenuOpen ? null : entry.key;
								}}
								aria-label={$i18nText('context.5c8673a06933e863', { p0: String(entry.name) })}
								aria-haspopup="menu"
								aria-expanded={isMenuOpen}
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
							>
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} />
								</svg>
							</button>

							{#if isMenuOpen}
								<div
									class="absolute right-0 top-full z-50 mt-1 w-40 rounded-lg border py-1 shadow-lg"
									style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary);"
									role="menu"
									tabindex="-1"
									onclick={(e) => e.stopPropagation()}
									onkeydown={(e) => {
										if (e.key === 'Escape') {
											e.stopPropagation();
											openMenuKey = null;
										}
									}}
								>
									<button
										role="menuitem"
										onclick={() => {
											openMenuKey = null;
											handleRestore(entry);
										}}
										class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
										style="color: var(--color-text-primary);"
									>
										{$i18nText('web.routes.drive.TrashView.svelte.50676924b3')}
									</button>
									<div
										role="separator"
										class="my-1 border-t"
										style="border-color: var(--color-border-subtle);"
									></div>
									<button
										role="menuitem"
										onclick={() => {
											openMenuKey = null;
											askPurge(entry);
										}}
										class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:opacity-80"
										style="color: var(--color-danger);"
									>
										{$i18nText('web.routes.drive.TrashView.svelte.428813b0c2')}
									</button>
								</div>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

{#if pendingPurge}
	<ConfirmDialog
		title={pendingPurge.title}
		message={pendingPurge.message}
		confirmLabel={$i18nText('web.routes.drive.TrashView.svelte.3a0248f4bb')}
		danger
		onconfirm={() => {
			const run = pendingPurge?.run;
			pendingPurge = null;
			run?.();
		}}
		oncancel={() => (pendingPurge = null)}
	/>
{/if}
