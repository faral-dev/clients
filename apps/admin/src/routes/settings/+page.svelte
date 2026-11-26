<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import OrgKey from '$lib/components/OrgKey.svelte';
	import OrgRecoveryPhrase from '$lib/components/OrgRecoveryPhrase.svelte';
	import { onMount } from 'svelte';
	import { admin, type TenantInfo } from '$lib/api.js';

	let tenant = $state<TenantInfo | null>(null);
	let loading = $state(true);

	function formatDate(date: string): string {
		return new Date(date).toLocaleDateString('en-US', {
			month: 'long',
			day: 'numeric',
			year: 'numeric'
		});
	}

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
		title={$i18nText('admin.routes.settings.page.svelte.e3aa62ac9f')}
		description={$i18nText('admin.routes.settings.page.svelte.357d7f2e23')}
	/>

	{#if loading}
		<div class="mt-6 text-sm" style="color: var(--color-text-tertiary);">
			{$i18nText('admin.routes.settings.page.svelte.5201f53046')}
		</div>
	{:else if tenant}
		<!-- Organization -->
		<div
			class="mt-6 rounded-xl border p-5"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<div class="text-sm font-medium" style="color: var(--color-text-primary);">
				{$i18nText('admin.routes.settings.page.svelte.9d19261681')}
			</div>
			<dl class="mt-4 space-y-4 text-sm">
				<div class="flex items-center justify-between">
					<dt style="color: var(--color-text-tertiary);">
						{$i18nText('admin.routes.settings.page.svelte.24a2bfdf1b')}
					</dt>
					<dd class="font-medium" style="color: var(--color-text-primary);">
						{tenant.display_name}
					</dd>
				</div>
				<div
					class="flex items-center justify-between border-t pt-4"
					style="border-color: var(--color-border-secondary);"
				>
					<dt style="color: var(--color-text-tertiary);">
						{$i18nText('admin.routes.settings.page.svelte.2e796cbadd')}
					</dt>
					<dd class="font-mono text-xs" style="color: var(--color-text-secondary);">
						{tenant.slug}
					</dd>
				</div>
				<div
					class="flex items-center justify-between border-t pt-4"
					style="border-color: var(--color-border-secondary);"
				>
					<dt style="color: var(--color-text-tertiary);">
						{$i18nText('admin.routes.settings.page.svelte.db407bd076')}
					</dt>
					<dd class="font-mono text-xs" style="color: var(--color-text-secondary);">{tenant.id}</dd>
				</div>
				<div
					class="flex items-center justify-between border-t pt-4"
					style="border-color: var(--color-border-secondary);"
				>
					<dt style="color: var(--color-text-tertiary);">
						{$i18nText('admin.routes.settings.page.svelte.8c929a9bad')}
					</dt>
					<dd class="capitalize" style="color: var(--color-text-primary);">{tenant.type}</dd>
				</div>
				<div
					class="flex items-center justify-between border-t pt-4"
					style="border-color: var(--color-border-secondary);"
				>
					<dt style="color: var(--color-text-tertiary);">
						{$i18nText('admin.routes.settings.page.svelte.c66ea706bb')}
					</dt>
					<dd style="color: var(--color-text-primary);">{formatDate(tenant.created_at)}</dd>
				</div>
			</dl>
		</div>

		<!-- Plan -->
		<div
			class="mt-6 rounded-xl border p-5"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<div class="text-sm font-medium" style="color: var(--color-text-primary);">
				{$i18nText('admin.routes.settings.page.svelte.3e8e095157')}
			</div>
			<div class="mt-4 flex items-center justify-between">
				<div>
					<div class="text-lg font-semibold capitalize" style="color: var(--color-text-primary);">
						{tenant.plan}
					</div>
					<div class="mt-1 text-xs" style="color: var(--color-text-tertiary);">
						{$i18nText('tenant.storageSummary', {
							members: $i18nText('count.members', { count: tenant.member_count }),
							storage: formatBytes(tenant.storage_pool_bytes)
						})}
					</div>
				</div>
				<button
					class="rounded-lg border px-4 py-2 text-sm font-medium"
					style="border-color: var(--color-accent); color: var(--color-accent);"
					disabled
					title={$i18nText('admin.routes.settings.page.svelte.75a5ff02d5')}
				>
					{$i18nText('admin.routes.settings.page.svelte.e810bd9fb8')}
				</button>
			</div>
			<p class="admin-help">{$i18nText('admin.routes.settings.page.svelte.45c01e186e')}</p>
		</div>

		<!-- Status -->
		<div
			class="mt-6 rounded-xl border p-5"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<div class="text-sm font-medium" style="color: var(--color-text-primary);">
				{$i18nText('admin.routes.settings.page.svelte.a44c3f4ba5')}
			</div>
			<div class="mt-4 flex items-center gap-2">
				<span
					class="inline-block h-2 w-2 rounded-full"
					style="background-color: {tenant.status === 'active'
						? 'var(--color-success)'
						: 'var(--color-danger)'};"
				></span>
				<span class="text-sm font-medium capitalize" style="color: var(--color-text-primary);"
					>{tenant.status}</span
				>
			</div>
		</div>
		<!-- Organization key: who can recover accounts here, and how to replace them. -->
		<div class="mt-6">
			<OrgKey />
		</div>
		<!-- Organization recovery phrase: the owner's way back to the organization key. -->
		<div class="mt-6">
			<OrgRecoveryPhrase />
		</div>
	{:else}
		<div class="mt-6 text-sm" style="color: var(--color-danger);">
			{$i18nText('admin.routes.settings.page.svelte.68733746d5')}
		</div>
	{/if}
</div>
