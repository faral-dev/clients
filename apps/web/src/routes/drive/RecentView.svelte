<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { ICON_CLOCK } from '$lib/icons.js';

	function formatDate(d: string): string {
		return new Date(d).toLocaleString($languageLocale, {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	function actionLabel(action: string): string {
		switch (action) {
			case 'created':
				return $i18nText('web.routes.drive.RecentView.svelte.3538bfd1a9');
			case 'updated':
				return $i18nText('web.routes.drive.RecentView.svelte.f7c864be86');
			case 'trashed':
				return $i18nText('web.routes.drive.RecentView.svelte.44d25cd764');
			case 'restored':
				return $i18nText('web.routes.drive.RecentView.svelte.a13061f781');
			case 'shared':
				return $i18nText('web.routes.drive.RecentView.svelte.16923bb49e');
			default:
				return action;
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
			style="color: var(--color-text-tertiary);"
			fill="none"
			stroke="currentColor"
			stroke-width="1.6"
			viewBox="0 0 24 24"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOCK} />
		</svg>
		<span class="text-sm font-semibold" style="color: var(--color-text-primary);"
			>{$i18nText('web.routes.drive.RecentView.svelte.5e1f34ea36')}</span
		>
	</div>

	{#if driveStore.recentActivity.length === 0}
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
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOCK} />
			</svg>
			<p class="text-sm">{$i18nText('web.routes.drive.RecentView.svelte.6be3255cb2')}</p>
		</div>
	{:else}
		<div class="flex-1 overflow-y-auto">
			{#each driveStore.recentActivity as activity (activity.id)}
				<div
					class="flex items-center gap-3 border-b px-4 py-2.5 text-sm"
					style="border-color: var(--color-border-subtle); color: var(--color-text-primary);"
				>
					<div class="min-w-0 flex-1">
						<span class="font-medium">{activity.name}</span>
						<span class="ml-1 text-xs" style="color: var(--color-text-tertiary);">
							{actionLabel(activity.action)}
						</span>
					</div>
					<span class="shrink-0 text-xs" style="color: var(--color-text-tertiary);">
						{formatDate(activity.created_at)}
					</span>
				</div>
			{/each}
		</div>
	{/if}
</div>
