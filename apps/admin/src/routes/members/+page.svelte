<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import { onMount } from 'svelte';
	import { needsKeyReplacement } from '$lib/crypto/org-replace.js';
	import { admin, type Member } from '$lib/api.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_PLUS, ICON_PAUSE, ICON_PLAY } from '$lib/icons.js';

	let members = $state<Member[]>([]);
	let loading = $state(true);
	let loadError = $state('');

	function formatBytes(bytes: number): string {
		if (bytes === 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB', 'GB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
	}

	function formatRole(role: string): string {
		return role.replace('org_', '').replace(/^\w/, (c) => c.toUpperCase());
	}

	function formatDate(date?: string): string {
		if (!date) return '\u2014';
		return new Date(date).toLocaleDateString('en-US', {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
	}

	async function loadMembers() {
		loading = true;
		loadError = '';
		try {
			members = await admin.listMembers();
		} catch {
			loadError = $i18nText('admin.routes.members.page.svelte.66bb32b916');
		} finally {
			loading = false;
		}
	}

	async function handleSuspend(id: string) {
		try {
			await admin.suspendMember(id);
			// Say what actually happens now: they are signed out and cannot sign back in.
			toast.success($i18nText('admin.routes.members.page.svelte.a66d69452e'));
			await loadMembers();
		} catch (err) {
			// An administrator holds the organization key: that is handled on their own page,
			// where the key is replaced first.
			toast.error(
				needsKeyReplacement(err)
					? $i18nText('admin.routes.members.page.svelte.83c4b9c8e9')
					: err instanceof Error
						? err.message
						: $i18nText('admin.routes.members.page.svelte.2236a6498d')
			);
		}
	}

	async function handleReactivate(id: string) {
		try {
			await admin.reactivateMember(id);
			toast.success($i18nText('admin.routes.members.page.svelte.e2a8b31290'));
			await loadMembers();
		} catch {
			toast.error($i18nText('admin.routes.members.page.svelte.fbfc29f942'));
		}
	}

	onMount(loadMembers);
</script>

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.members.page.svelte.5fe4aea230')}
		description={$i18nText('admin.routes.members.page.svelte.4ce5a9f605')}
	>
		<a
			href="/invites"
			class="flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium"
			style="background-color: var(--color-accent); color: var(--color-text-inverse);"
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
			</svg>
			{$i18nText('admin.routes.members.page.svelte.b3d0167b94')}
		</a>
	</PageHeader>

	{#if loading}
		<div class="mt-6 text-sm" style="color: var(--color-text-tertiary);">
			{$i18nText('admin.routes.members.page.svelte.ed0cbf8de8')}
		</div>
	{:else if loadError}
		<div class="msg msg--error mt-6" role="alert">
			{loadError}
			<button class="btn btn--ghost" onclick={loadMembers}
				>{$i18nText('admin.routes.members.page.svelte.3e37f8fb14')}</button
			>
		</div>
	{:else}
		<div
			class="mt-6 overflow-x-auto rounded-xl border"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<table class="w-full text-left text-sm">
				<thead>
					<tr
						style="background-color: var(--color-bg-secondary); color: var(--color-text-tertiary);"
					>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.members.page.svelte.e94ef2a703')}</th
						>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.members.page.svelte.c773b412e6')}</th
						>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.members.page.svelte.d041b0cd6c')}</th
						>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.members.page.svelte.765bb34514')}</th
						>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.members.page.svelte.9b461d65cf')}</th
						>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.members.page.svelte.926c62fbb8')}</th
						>
						<th class="px-4 py-3 font-medium"></th>
					</tr>
				</thead>
				<tbody>
					{#each members as member}
						<tr class="border-t" style="border-color: var(--color-border-secondary);">
							<td class="px-4 py-3 font-medium" style="color: var(--color-text-primary);">
								<a
									href="/members/{member.user_id}"
									class="hover:underline"
									style="color: var(--color-accent);"
								>
									{member.first_name}
									{member.last_name}
								</a>
							</td>
							<td class="px-4 py-3" style="color: var(--color-text-secondary);">{member.email}</td>
							<td class="px-4 py-3">
								<span
									class="inline-flex rounded-full px-2 py-0.5 text-xs font-medium"
									style="
                                        background-color: {member.role === 'org_owner'
										? 'var(--color-accent-subtle)'
										: member.role === 'org_admin'
											? 'var(--color-warning-subtle)'
											: 'var(--color-bg-tertiary)'};
                                        color: {member.role === 'org_owner'
										? 'var(--color-accent)'
										: member.role === 'org_admin'
											? 'var(--color-warning)'
											: 'var(--color-text-secondary)'};
                                    "
								>
									{formatRole(member.role)}
								</span>
							</td>
							<td class="px-4 py-3">
								<span class="flex items-center gap-1.5 text-xs">
									<span
										class="inline-block h-1.5 w-1.5 rounded-full"
										style="background-color: {member.status === 'active'
											? 'var(--color-success)'
											: member.status === 'suspended'
												? 'var(--color-danger)'
												: 'var(--color-warning)'};"
									></span>
									<span style="color: var(--color-text-secondary);">{member.status}</span>
								</span>
							</td>
							<td class="px-4 py-3 tabular-nums" style="color: var(--color-text-secondary);">
								{formatBytes(member.drive_used_bytes)}
							</td>
							<td class="px-4 py-3" style="color: var(--color-text-tertiary);">
								{formatDate(member.last_login_at)}
							</td>
							<td class="px-4 py-3">
								{#if member.role !== 'org_owner'}
									<div class="flex gap-1">
										{#if member.status === 'active'}
											<button
												onclick={() => handleSuspend(member.user_id)}
												class="rounded p-1 hover:opacity-70"
												style="color: var(--color-warning);"
												title={$i18nText('admin.routes.members.page.svelte.72e9171215')}
											>
												<svg
													class="h-4 w-4"
													fill="none"
													stroke="currentColor"
													stroke-width="1.5"
													viewBox="0 0 24 24"
												>
													<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PAUSE} />
												</svg>
											</button>
										{:else if member.status === 'suspended'}
											<button
												onclick={() => handleReactivate(member.user_id)}
												class="rounded p-1 hover:opacity-70"
												style="color: var(--color-success);"
												title={$i18nText('admin.routes.members.page.svelte.3ed7dbb301')}
											>
												<svg
													class="h-4 w-4"
													fill="none"
													stroke="currentColor"
													stroke-width="1.5"
													viewBox="0 0 24 24"
												>
													<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLAY} />
												</svg>
											</button>
										{/if}
									</div>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>

			{#if members.length === 0}
				<div class="px-4 py-8 text-center text-sm" style="color: var(--color-text-tertiary);">
					{$i18nText('admin.routes.members.page.svelte.5ee69070a5')}
				</div>
			{/if}
		</div>
	{/if}
</div>
