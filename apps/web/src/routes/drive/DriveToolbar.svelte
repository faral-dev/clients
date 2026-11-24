<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { ICON_CHEVRON_RIGHT, ICON_DRIVE, ICON_LOCK } from '$lib/icons.js';
</script>

<div
	class="flex h-11 shrink-0 items-center gap-1 border-b px-4"
	style="border-color: var(--color-border-primary);"
>
	<!-- Root -->
	<button
		onclick={() => driveStore.navigateToFolder(null)}
		class="flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-sm hover:opacity-70"
		style="color: {driveStore.breadcrumbs.length === 0
			? 'var(--color-text-primary)'
			: 'var(--color-text-tertiary)'};"
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 24 24">
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DRIVE} />
		</svg>
		{$i18nText('web.routes.drive.DriveToolbar.svelte.0ce52b3b3b')}
	</button>

	{#each driveStore.breadcrumbs as crumb, i}
		<svg
			class="h-3 w-3 shrink-0"
			style="color: var(--color-text-tertiary);"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			viewBox="0 0 24 24"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
		</svg>
		{@const isLast = i === driveStore.breadcrumbs.length - 1}
		<button
			onclick={() => driveStore.navigateToFolder(crumb.id, crumb.name)}
			class="shrink-0 cursor-pointer truncate rounded px-1.5 py-0.5 text-sm hover:opacity-70"
			style="color: {isLast
				? 'var(--color-text-primary)'
				: 'var(--color-text-tertiary)'}; max-width: 160px;"
		>
			{crumb.name}
		</button>
	{/each}

	<!-- Spacer -->
	<div class="flex-1"></div>

	<!-- Always-encrypted indicator -->
	<div
		class="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs"
		style="color: var(--color-accent);"
		title={$i18nText('web.routes.drive.DriveToolbar.svelte.26ec34d290')}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 24 24">
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_LOCK} />
		</svg>
	</div>
</div>

<style>
	@media (max-width: 768px) {
		:global(.flex.h-11 button) {
			min-height: var(--mobile-touch-target-sm, 36px);
			min-width: var(--mobile-touch-target-sm, 36px);
		}
	}
</style>
