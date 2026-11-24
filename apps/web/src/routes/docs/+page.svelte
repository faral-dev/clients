<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { browser } from '$app/env';
	import { docsStore } from '$lib/stores/docs.svelte.js';
	import {
		ICON_DOCS,
		ICON_SHEETS,
		ICON_TRASH,
		ICON_MORE,
		ICON_VIEW_LIST,
		ICON_VIEW_GRID
	} from '$lib/icons.js';
	import { openWindow } from '$lib/utils/platform.js';

	function docIcon(doc: DocumentListItem): string {
		return doc.doc_type === 'spreadsheet' ? ICON_SHEETS : ICON_DOCS;
	}

	function docIconFill(doc: DocumentListItem): boolean {
		return doc.doc_type === 'spreadsheet';
	}

	function docIconColor(doc: DocumentListItem): string {
		return doc.doc_type === 'spreadsheet' ? '#38a169' : 'var(--color-accent)';
	}
	import type { DocumentListItem } from '$lib/api/types.js';

	const STORAGE_VIEW = 'faral:docs:viewMode';
	let viewMode = $state<'grid' | 'list'>(
		(browser ? (localStorage.getItem(STORAGE_VIEW) as 'grid' | 'list') : null) ?? 'grid'
	);

	function setViewMode(mode: 'grid' | 'list') {
		viewMode = mode;
		if (browser)
			try {
				localStorage.setItem(STORAGE_VIEW, mode);
			} catch {
				/* */
			}
	}

	function openDoc(doc: DocumentListItem) {
		openWindow(`/docs/${doc.id}`, { title: doc.title });
	}

	function formatDate(iso: string): string {
		const d = new Date(iso);
		const now = new Date();
		const diff = now.getTime() - d.getTime();
		if (diff < 60_000) return $i18nText('web.routes.docs.page.svelte.8ee9016930');
		if (diff < 3_600_000)
			return $i18nText('dynamic.a2307af18b72429d', { p0: String(Math.floor(diff / 60_000)) });
		if (diff < 86_400_000)
			return $i18nText('dynamic.e2e57c00264edb40', { p0: String(Math.floor(diff / 3_600_000)) });
		if (diff < 604_800_000)
			return $i18nText('dynamic.3bf182dc0acf1606', { p0: String(Math.floor(diff / 86_400_000)) });
		return d.toLocaleDateString($languageLocale);
	}

	let menuDocId = $state<string | null>(null);

	async function handleTrash(doc: DocumentListItem) {
		menuDocId = null;
		await docsStore.trashDocument(doc.id);
	}

	async function handleRestore(doc: DocumentListItem) {
		menuDocId = null;
		await docsStore.restoreDocument(doc.id);
	}

	// Permanent deletion cannot be undone: it asks first and names the document.
	let pendingDelete = $state<DocumentListItem | null>(null);

	function handlePermanentDelete(doc: DocumentListItem) {
		menuDocId = null;
		pendingDelete = doc;
	}

	async function confirmPermanentDelete() {
		const doc = pendingDelete;
		pendingDelete = null;
		if (doc) await docsStore.permanentlyDeleteDocument(doc.id);
	}
</script>

<svelte:head><title>{$i18nText('web.routes.docs.page.svelte.b2bf8722f9')}</title></svelte:head>

{#snippet docMenu(doc: DocumentListItem)}
	<div class="opacity-0 group-hover:opacity-100">
		<button
			onclick={(e) => {
				e.stopPropagation();
				menuDocId = menuDocId === doc.id ? null : doc.id;
			}}
			aria-label={$i18nText('doc.moreActions', {
				p0: String(doc.title || $i18nText('web.lib.components.AgentPanel.svelte.8b73df93a0'))
			})}
			aria-haspopup="menu"
			aria-expanded={menuDocId === doc.id}
			class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10"
			style="color: var(--color-text-tertiary);"
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} />
			</svg>
		</button>
		{#if menuDocId === doc.id}
			<div
				class="absolute right-0 top-full z-50 mt-1 min-w-[140px] rounded-lg border py-1 shadow-lg"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
				role="menu"
				tabindex="-1"
				onclick={(e) => e.stopPropagation()}
				onkeydown={(e) => {
					if (e.key === 'Escape') {
						e.stopPropagation();
						menuDocId = null;
					}
				}}
			>
				<button
					role="menuitem"
					onclick={() => {
						menuDocId = null;
						openDoc(doc);
					}}
					class="flex w-full cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
					style="color: var(--color-text-primary);"
					>{$i18nText('web.routes.docs.page.svelte.34239fe8e1')}</button
				>
				{#if docsStore.activeNav === 'trash'}
					<button
						role="menuitem"
						onclick={() => handleRestore(doc)}
						class="flex w-full cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
						style="color: var(--color-text-primary);"
						>{$i18nText('web.routes.docs.page.svelte.b01c515ca9')}</button
					>
					<button
						role="menuitem"
						onclick={() => handlePermanentDelete(doc)}
						class="flex w-full cursor-pointer px-3 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
						style="color: var(--color-danger);"
						>{$i18nText('web.routes.docs.page.svelte.7bfac1a17d')}</button
					>
				{:else}
					<div
						role="separator"
						class="my-1 border-t"
						style="border-color: var(--color-border-subtle);"
					></div>
					<button
						role="menuitem"
						onclick={() => handleTrash(doc)}
						class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
						style="color: var(--color-danger);"
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="1.8"
							viewBox="0 0 24 24"
							><path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} /></svg
						>
						{$i18nText('web.routes.docs.page.svelte.f05953c4bc')}
					</button>
				{/if}
			</div>
		{/if}
	</div>
{/snippet}

<svelte:window
	onclick={() => (menuDocId = null)}
	onkeydown={(e) => {
		if (menuDocId && e.key === 'Escape') menuDocId = null;
	}}
/>

<div
	class="flex h-full min-w-0 flex-1 flex-col overflow-hidden"
	style="color: var(--color-text-primary);"
>
	<!-- Header -->
	<div
		class="flex items-center gap-3 border-b px-6 py-4"
		style="border-color: var(--color-border-primary);"
	>
		<svg
			class="h-5 w-5 shrink-0"
			fill="none"
			stroke="currentColor"
			stroke-width="1.6"
			viewBox="0 0 24 24"
			style="color: var(--color-accent);"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DOCS} />
		</svg>
		<h1 class="text-base font-semibold">
			{docsStore.searchQuery
				? $i18nText('dynamic.25678b029e0e4497', { p0: String(docsStore.searchQuery) })
				: docsStore.activeNav === 'all'
					? $i18nText('web.routes.docs.page.svelte.7a51e7aec1')
					: docsStore.activeNav === 'owned'
						? $i18nText('web.routes.docs.page.svelte.5462d6d8d2')
						: $i18nText('web.routes.docs.page.svelte.aa03547662')}
		</h1>
		<span class="text-xs" style="color: var(--color-text-tertiary);">
			{docsStore.filteredDocuments.length}
			{docsStore.filteredDocuments.length === 1
				? $i18nText('context.a25f52b00e412921')
				: $i18nText('context.4148c3d2ae526914')}
		</span>

		<div class="ml-auto flex items-center gap-1">
			<button
				onclick={() => setViewMode('grid')}
				class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
				style="color: {viewMode === 'grid' ? 'var(--color-accent)' : 'var(--color-text-tertiary)'};"
				title={$i18nText('web.routes.docs.page.svelte.0728e00f79')}
			>
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_VIEW_GRID} />
				</svg>
			</button>
			<button
				onclick={() => setViewMode('list')}
				class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
				style="color: {viewMode === 'list' ? 'var(--color-accent)' : 'var(--color-text-tertiary)'};"
				title={$i18nText('web.routes.docs.page.svelte.8b4a81b370')}
			>
				<svg
					class="h-4 w-4"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_VIEW_LIST} />
				</svg>
			</button>
		</div>
	</div>

	<!-- Document grid -->
	<div class="flex-1 overflow-y-auto px-6 py-5">
		{#if docsStore.loading}
			<div
				class="flex items-center justify-center py-16"
				style="color: var(--color-text-tertiary);"
			>
				<div
					class="h-6 w-6 animate-spin rounded-full border-2 border-t-transparent"
					style="border-color: var(--color-accent); border-top-color: transparent;"
				></div>
			</div>
		{:else if docsStore.filteredDocuments.length === 0}
			<div
				class="flex flex-col items-center justify-center gap-3 py-16"
				style="color: var(--color-text-tertiary);"
			>
				<svg
					class="h-12 w-12 opacity-30"
					fill="none"
					stroke="currentColor"
					stroke-width="1"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DOCS} />
				</svg>
				<p class="text-sm">{$i18nText('web.routes.docs.page.svelte.006e55b05b')}</p>
				<p class="text-xs">{$i18nText('web.routes.docs.page.svelte.f356183d02')}</p>
			</div>
		{:else if viewMode === 'grid'}
			<!-- Grid view -->
			<div class="grid gap-4" style="grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));">
				{#each docsStore.filteredDocuments as doc (doc.id)}
					<div class="group relative">
						<button
							onclick={() => openDoc(doc)}
							class="flex w-full cursor-pointer flex-col rounded-lg border transition-all hover:shadow-md"
							style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
						>
							<div
								class="flex h-28 items-center justify-center rounded-t-lg"
								style="background-color: var(--color-bg-secondary);"
							>
								<svg
									class="h-10 w-10 opacity-20"
									fill={docIconFill(doc) ? 'currentColor' : 'none'}
									stroke={docIconFill(doc) ? 'none' : 'currentColor'}
									stroke-width="1"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={docIcon(doc)} />
								</svg>
							</div>
							<div class="flex flex-col gap-1 px-3 py-2.5">
								<span
									class="truncate text-left text-sm font-medium"
									style="color: var(--color-text-primary);">{doc.title}</span
								>
								<div
									class="flex items-center gap-1.5 text-xs"
									style="color: var(--color-text-tertiary);"
								>
									<svg
										class="h-3.5 w-3.5 shrink-0"
										fill={docIconFill(doc) ? 'currentColor' : 'none'}
										stroke={docIconFill(doc) ? 'none' : 'currentColor'}
										stroke-width="1.6"
										viewBox="0 0 24 24"
										style="color: {docIconColor(doc)};"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={docIcon(doc)} />
									</svg>
									<span>{formatDate(doc.updated_at)}</span>
									{#if doc.is_vault}
										<span
											class="ml-auto rounded px-1 py-0.5 text-[10px] font-medium"
											style="background-color: var(--color-warning-subtle); color: var(--color-warning);"
											>{$i18nText('web.routes.docs.page.svelte.d69a944393')}</span
										>
									{/if}
								</div>
							</div>
						</button>
						{@render docMenu(doc)}
					</div>
				{/each}
			</div>
		{:else}
			<!-- List view -->
			<div class="flex flex-col">
				{#each docsStore.filteredDocuments as doc, i (doc.id)}
					<div
						class="group flex items-center gap-3 rounded-md px-3 py-2 hover:bg-black/5 dark:hover:bg-white/5"
						style={i % 2 === 1
							? 'background-color: color-mix(in srgb, var(--color-text-primary) 2%, transparent);'
							: ''}
					>
						<button
							onclick={() => openDoc(doc)}
							class="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
						>
							<svg
								class="h-5 w-5 shrink-0"
								fill={docIconFill(doc) ? 'currentColor' : 'none'}
								stroke={docIconFill(doc) ? 'none' : 'currentColor'}
								stroke-width="1.6"
								viewBox="0 0 24 24"
								style="color: {docIconColor(doc)};"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={docIcon(doc)} />
							</svg>
							<span
								class="min-w-0 flex-1 truncate text-sm font-medium"
								style="color: var(--color-text-primary);">{doc.title}</span
							>
							{#if doc.is_vault}
								<span
									class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
									style="background-color: var(--color-warning-subtle); color: var(--color-warning);"
									>{$i18nText('web.routes.docs.page.svelte.93875bf34d')}</span
								>
							{/if}
							<span
								class="w-24 shrink-0 text-right text-xs"
								style="color: var(--color-text-tertiary);">{formatDate(doc.updated_at)}</span
							>
						</button>
						<div class="relative shrink-0">
							{@render docMenu(doc)}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</div>
</div>

{#if pendingDelete}
	<ConfirmDialog
		title={$i18nText('web.routes.docs.page.svelte.b5c5dc8a58')}
		message={$i18nText('docs.delete.message', {
			title: pendingDelete.title || $i18nText('docs.delete.message.untitled')
		})}
		confirmLabel={$i18nText('web.routes.docs.page.svelte.176d19c8df')}
		danger
		onconfirm={confirmPermanentDelete}
		oncancel={() => (pendingDelete = null)}
	/>
{/if}
