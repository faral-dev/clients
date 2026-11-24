<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { isMobile } from '$lib/stores/mobile.svelte.js';
	import DriveToolbar from './DriveToolbar.svelte';
	import FileList from './FileList.svelte';
	import FileDetails from './FileDetails.svelte';
	import BottomSheet from '$lib/components/BottomSheet.svelte';
	import TrashView from './TrashView.svelte';
	import RecentView from './RecentView.svelte';
	import FavoritesView from './FavoritesView.svelte';
	import SharedView from './SharedView.svelte';

	const nav = $derived(driveStore.activeNav);
</script>

<svelte:head><title>{$i18nText('web.routes.drive.page.svelte.68296b7002')}</title></svelte:head>

<div class="flex flex-1 overflow-hidden" style="background-color: var(--color-pane-list);">
	{#if driveStore.searchQuery}
		<div class="flex flex-1 flex-col overflow-hidden">
			<div
				class="flex items-center gap-2 border-b px-4 py-2"
				style="border-color: var(--color-border-primary);"
			>
				<span class="text-xs font-medium" style="color: var(--color-text-secondary);">
					{driveStore.isSearching
						? $i18nText('web.routes.drive.page.svelte.14a62e1a8f')
						: $i18nText('drive.searchResults', {
								count: driveStore.searchResults.length,
								query: driveStore.searchQuery
							})}
				</span>
			</div>
			<FileList />
		</div>
	{:else if nav === 'trash'}
		<TrashView />
	{:else if nav === 'recent'}
		<RecentView />
	{:else if nav === 'favorites'}
		<FavoritesView />
	{:else if nav === 'shared'}
		<SharedView />
	{:else}
		<div class="flex flex-1 flex-col overflow-hidden">
			<DriveToolbar />
			<FileList />
		</div>
		{#if isMobile.value}
			<BottomSheet
				open={!!driveStore.focusedFileId}
				title={$i18nText('web.routes.drive.page.svelte.c0f0925cfc')}
				onclose={() => driveStore.focusFile(null)}
			>
				<FileDetails />
			</BottomSheet>
		{:else}
			<FileDetails />
		{/if}
	{/if}
</div>
