<script lang="ts">
	import AISetting from '@faral/ui/AISetting.svelte';
	import { api } from '$lib/api.js';
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import { onMount } from 'svelte';
	import { admin, type TenantInfo } from '$lib/api.js';

	let tenant = $state<TenantInfo | null>(null);
	let loading = $state(true);

	let storagePct = $derived(
		tenant && tenant.storage_pool_bytes > 0
			? Math.round((tenant.drive_used_bytes / tenant.storage_pool_bytes) * 100)
			: 0
	);

	function formatBytes(bytes: number): string {
		if (bytes === 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
	}

	onMount(async () => {
		try {
			tenant = await admin.getTenant();
		} catch (err) {
			console.error('Failed to load tenant:', err);
		} finally {
			loading = false;
		}
	});
</script>

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.page.svelte.23769d7649')}
		description={$i18nText('admin.routes.page.svelte.abb3fce73f')}
	/>

	{#if loading}
		<div class="mt-6 text-sm" style="color: var(--color-text-tertiary);">
			{$i18nText('admin.routes.page.svelte.7266cf1d03')}
		</div>
	{:else if tenant}
		<div class="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
			<!-- Plan -->
			<div
				class="rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<div
					class="text-xs font-medium uppercase tracking-wide"
					style="color: var(--color-text-tertiary);"
				>
					{$i18nText('admin.routes.page.svelte.fcc68ce38d')}
				</div>
				<div
					class="mt-1 text-xl font-semibold capitalize"
					style="color: var(--color-text-primary);"
				>
					{tenant.plan}
				</div>
			</div>

			<!-- Members -->
			<div
				class="rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<div
					class="text-xs font-medium uppercase tracking-wide"
					style="color: var(--color-text-tertiary);"
				>
					{$i18nText('admin.routes.page.svelte.75b40c4af6')}
				</div>
				<div class="mt-1 text-xl font-semibold" style="color: var(--color-text-primary);">
					{tenant.member_count}
				</div>
			</div>

			<!-- Storage Used -->
			<div
				class="rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<div
					class="text-xs font-medium uppercase tracking-wide"
					style="color: var(--color-text-tertiary);"
				>
					{$i18nText('admin.routes.page.svelte.eecc330633')}
				</div>
				<div class="mt-1 text-xl font-semibold" style="color: var(--color-text-primary);">
					{formatBytes(tenant.drive_used_bytes)}
				</div>
				<div class="mt-1 text-xs" style="color: var(--color-text-tertiary);">
					{$i18nText('dynamic.2cc9581454f84106', {
						p0: String(formatBytes(tenant.storage_pool_bytes))
					})}
				</div>
			</div>

			<!-- Status -->
			<div
				class="rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<div
					class="text-xs font-medium uppercase tracking-wide"
					style="color: var(--color-text-tertiary);"
				>
					{$i18nText('admin.routes.page.svelte.696facf94c')}
				</div>
				<div class="mt-1 flex items-center gap-2">
					<span
						class="inline-block h-2 w-2 rounded-full"
						style="background-color: var(--color-success);"
					></span>
					<span class="text-xl font-semibold capitalize" style="color: var(--color-text-primary);"
						>{tenant.status}</span
					>
				</div>
			</div>
		</div>

		<div
			class="mt-6 rounded-xl border"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<AISetting
				organization
				load={() => api.get<{ enabled: boolean }>('/admin/ai-policy')}
				save={(enabled) => api.put<{ enabled: boolean }>('/admin/ai-policy', { enabled })}
			/>
		</div>
		<!-- Storage bar -->
		<div
			class="mt-6 rounded-xl border p-5"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<div class="text-sm font-medium" style="color: var(--color-text-primary);">
				{$i18nText('admin.routes.page.svelte.0eb05e6b7f')}
			</div>
			<div
				class="mt-3 h-2 w-full overflow-hidden rounded-full"
				style="background-color: var(--color-border-primary);"
			>
				<div
					class="h-full rounded-full transition-all"
					style="width: {storagePct}%; background-color: {storagePct > 90
						? 'var(--color-danger)'
						: storagePct > 75
							? 'var(--color-warning)'
							: 'var(--color-accent)'};"
				></div>
			</div>
			<div class="mt-1.5 text-xs" style="color: var(--color-text-tertiary);">
				{$i18nText('dynamic.9764f4a916a91385', {
					p0: String(formatBytes(tenant.drive_used_bytes)),
					p1: String(formatBytes(tenant.storage_pool_bytes)),
					p2: String(storagePct)
				})}
			</div>
		</div>
	{:else}
		<div class="mt-6 text-sm" style="color: var(--color-danger);">
			{$i18nText('admin.routes.page.svelte.63aa7631cb')}
		</div>
	{/if}
</div>
