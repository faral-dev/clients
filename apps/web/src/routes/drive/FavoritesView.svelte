<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_STAR } from '$lib/icons.js';

	async function handleRemove(fileType: 'regular' | 'vault', fileRef: string) {
		try {
			await driveStore.toggleFavorite(fileType, fileRef);
		} catch {
			toast.error($i18nText('web.routes.drive.FavoritesView.svelte.817161968a'));
		}
	}
</script>

<div class="flex flex-1 flex-col overflow-hidden">
	<div
		class="flex h-11 shrink-0 items-center gap-2 border-b px-4"
		style="border-color: var(--color-border-primary);"
	>
		<svg
			class="h-4 w-4"
			style="color: var(--color-warning);"
			fill="currentColor"
			stroke="currentColor"
			stroke-width="1"
			viewBox="0 0 24 24"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
		</svg>
		<span class="text-sm font-semibold" style="color: var(--color-text-primary);"
			>{$i18nText('web.routes.drive.FavoritesView.svelte.0c2c6d7cf8')}</span
		>
	</div>

	{#if driveStore.favorites.length === 0}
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
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
			</svg>
			<p class="text-sm">{$i18nText('web.routes.drive.FavoritesView.svelte.98db5efd67')}</p>
			<p class="mt-1 text-xs">{$i18nText('web.routes.drive.FavoritesView.svelte.d3298a575d')}</p>
		</div>
	{:else}
		<div class="flex-1 overflow-y-auto">
			{#each driveStore.favorites as fav (`${fav.file_type}:${fav.file_ref}`)}
				<div
					class="flex items-center gap-3 border-b px-4 py-2.5 text-sm"
					style="border-color: var(--color-border-subtle); color: var(--color-text-primary);"
				>
					<svg
						class="h-4 w-4 shrink-0"
						style="color: var(--color-warning);"
						fill="currentColor"
						stroke="currentColor"
						stroke-width="1"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
					</svg>
					<span class="min-w-0 flex-1 truncate">{fav.name}</span>
					<span
						class="shrink-0 rounded px-1.5 py-0.5 text-xs"
						style="background-color: var(--color-bg-secondary); color: var(--color-text-tertiary);"
					>
						{fav.file_type}
					</span>
					<button
						onclick={() => handleRemove(fav.file_type, fav.file_ref)}
						class="shrink-0 cursor-pointer text-xs"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.drive.FavoritesView.svelte.86aeea2d23')}
					</button>
				</div>
			{/each}
		</div>
	{/if}
</div>
