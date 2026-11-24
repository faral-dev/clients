<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	let deleteTarget = $state<Group | null>(null);
	import AccessManagement from './AccessManagement.svelte';
	/**
	 * Groups — admin management (shared-resources Phase 5).
	 *
	 * Group membership is not just a directory edit: everyone in a security group can open the
	 * resources it has access to, so joining means wrapping the resource key for the new member
	 * and leaving means rotating the keys they lose. The server computes what is needed
	 * (key-plan) and verifies what comes back, so this component's job is the crypto in between.
	 */
	import { onMount } from 'svelte';
	import Select from '@faral/ui/Select.svelte';
	import {
		createGroup,
		deleteGroup,
		getGroup,
		listGroups,
		type Group,
		type GroupType
	} from '$lib/api/groups.js';

	let groups = $state<Group[]>([]);
	let loading = $state(true);
	let error = $state('');
	let notice = $state('');
	let busy = $state('');

	// Create form
	let showCreate = $state(false);
	let newName = $state('');
	let newType = $state<GroupType>('security');
	let newEmail = $state('');

	// Detail panel
	let openGroupId = $state<string | null>(null);
	let openResources = $state<{ id: string; name: string; type: string }[]>([]);

	const STORAGE_KEY = 'faral:groupOpen';

	onMount(async () => {
		try {
			openGroupId = localStorage.getItem(STORAGE_KEY);
		} catch {
			// Blocked storage just means no restored panel.
		}
		await load();
		if (openGroupId) await openGroup(openGroupId, false);
	});

	async function load() {
		loading = true;
		error = '';
		try {
			groups = await listGroups();
		} catch (e) {
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.Groups.svelte.af1734339c');
		}
		loading = false;
	}

	async function handleCreate() {
		error = '';
		notice = '';
		if (!newName.trim()) {
			error = $i18nText('admin.lib.components.Groups.svelte.33c6ca7da4');
			return;
		}
		if (newType === 'distribution' && !newEmail.trim().includes('@')) {
			error = $i18nText('admin.lib.components.Groups.svelte.2e46468d7d');
			return;
		}

		busy = 'creating';
		try {
			await createGroup({
				name: newName.trim(),
				type: newType,
				email: newType === 'distribution' ? newEmail.trim().toLowerCase() : undefined
			});
			newName = '';
			newEmail = '';
			showCreate = false;
			await load();
			notice = $i18nText('admin.lib.components.Groups.svelte.6a352fd420');
		} catch (e) {
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.Groups.svelte.0df639a8f2');
		} finally {
			busy = '';
		}
	}

	async function openGroup(id: string, persist = true) {
		if (openGroupId === id && persist) {
			closeGroup();
			return;
		}
		openGroupId = id;
		if (persist) {
			try {
				localStorage.setItem(STORAGE_KEY, id);
			} catch {
				// Non-critical.
			}
		}
		try {
			const detail = await getGroup(id);
			openResources = detail.resources.map((r) => ({ id: r.id, name: r.name, type: r.type }));
		} catch (e) {
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.Groups.svelte.b5f186d5ca');
			openResources = [];
		}
	}

	function closeGroup() {
		openGroupId = null;
		openResources = [];
		try {
			localStorage.removeItem(STORAGE_KEY);
		} catch {
			// Non-critical.
		}
	}

	async function handleDelete(group: Group) {
		error = '';
		notice = '';
		busy = 'deleting';
		try {
			await deleteGroup(group.id);
			closeGroup();
			await load();
			notice = 'Group deleted.';
		} catch (e) {
			// The server refuses while the group still opens shared resources — that message is
			// the useful one, so show it as-is.
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.Groups.svelte.2cceda2dd4');
		} finally {
			busy = '';
		}
	}
</script>

{#if deleteTarget}
	<ConfirmDialog
		title={$i18nText('admin.lib.components.Groups.svelte.ed8a338404')}
		message={$i18nText('dynamic.9563c95be2d76647', { p0: String(deleteTarget.name) })}
		oncancel={() => (deleteTarget = null)}
		onconfirm={() => {
			const target = deleteTarget;
			deleteTarget = null;
			if (target) void handleDelete(target);
		}}
	/>
{/if}

<div class="card">
	<div class="card-header">
		<div class="card-icon">
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path
					d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"
				/>
			</svg>
		</div>
		<div>
			<h2 class="card-title">{$i18nText('admin.lib.components.Groups.svelte.04a5bfb8f6')}</h2>
			<p class="card-subtitle">
				{$i18nText('admin.lib.components.Groups.svelte.389a4c80a4')}
			</p>
		</div>
	</div>

	{#if error}
		<div class="msg msg--error">{error}</div>
	{/if}
	{#if notice}
		<div class="msg msg--success">{notice}</div>
	{/if}

	{#if loading}
		<p class="shared-empty">{$i18nText('admin.lib.components.Groups.svelte.a2455a2251')}</p>
	{:else if groups.length === 0}
		<p class="shared-empty">{$i18nText('admin.lib.components.Groups.svelte.274ab8d2b6')}</p>
	{:else}
		<ul class="shared-list">
			{#each groups as g (g.id)}
				<li class="shared-item">
					<button
						class="shared-row"
						onclick={() => openGroup(g.id)}
						aria-expanded={openGroupId === g.id}
					>
						<span class="shared-name">
							{g.name}
							{#if g.email}<span class="shared-perm">{g.email}</span>{/if}
						</span>
						<span class="shared-perm"
							>{g.type === 'security'
								? $i18nText('admin.lib.components.Groups.svelte.60834c2bac')
								: $i18nText('admin.lib.components.Groups.svelte.c79b4e21ab')}</span
						>
						<span class="shared-perm"
							>{g.member_count}
							{g.member_count === 1
								? $i18nText('context.502d48e8be6dd187')
								: $i18nText('context.c4eaade0f1aa0ebe')}</span
						>
					</button>

					{#if openGroupId === g.id}
						<div class="shared-detail">
							{#if openResources.length > 0}
								<p class="shared-empty">
									{$i18nText('context.8a20046328fed930', {
										p0: String(openResources.map((r) => r.name).join(', '))
									})}
								</p>
							{/if}

							<AccessManagement kind="group" id={g.id} onchange={load} />
							<div class="card-actions">
								<button
									class="btn btn--ghost btn--sm"
									onclick={() => (deleteTarget = g)}
									disabled={!!busy}
								>
									{$i18nText('admin.lib.components.Groups.svelte.0cc2d36d2b')}
								</button>
							</div>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}

	{#if showCreate}
		<div class="shared-create">
			<div class="field">
				<label for="group-type">{$i18nText('admin.lib.components.Groups.svelte.e71d89bbb0')}</label>
				<Select
					id="group-type"
					bind:value={newType}
					disabled={!!busy}
					options={[
						{
							value: 'security' as const,
							label: $i18nText('admin.lib.components.Groups.svelte.d0c91722bd')
						},
						{
							value: 'distribution' as const,
							label: $i18nText('admin.lib.components.Groups.svelte.a14377dcad')
						}
					]}
				/>
			</div>

			<div class="field">
				<label for="group-name">{$i18nText('admin.lib.components.Groups.svelte.6bc11a9564')}</label>
				<input
					id="group-name"
					type="text"
					bind:value={newName}
					placeholder={$i18nText('admin.lib.components.Groups.svelte.3f83240baf')}
					disabled={!!busy}
				/>
			</div>

			{#if newType === 'distribution'}
				<div class="field">
					<label for="group-email"
						>{$i18nText('admin.lib.components.Groups.svelte.ac0399e8a2')}</label
					>
					<input
						id="group-email"
						type="email"
						bind:value={newEmail}
						placeholder={$i18nText('admin.lib.components.Groups.svelte.a7d051a86b')}
						disabled={!!busy}
					/>
				</div>
			{/if}

			<div class="card-actions">
				<button class="btn btn--primary" onclick={handleCreate} disabled={!!busy}>
					{busy === 'creating'
						? $i18nText('admin.lib.components.Groups.svelte.c5c59e819b')
						: $i18nText('admin.lib.components.Groups.svelte.b538992734')}
				</button>
				<button class="btn btn--ghost" onclick={() => (showCreate = false)} disabled={!!busy}
					>{$i18nText('admin.lib.components.Groups.svelte.edd8e7d441')}</button
				>
			</div>
		</div>
	{:else}
		<div class="card-actions">
			<button class="btn btn--primary" onclick={() => (showCreate = true)} disabled={loading}
				>{$i18nText('admin.lib.components.Groups.svelte.f64eecdcaa')}</button
			>
		</div>
	{/if}
</div>

<style>
	.shared-row::after {
		content: '⌄';
		color: var(--color-text-secondary);
	}
	.shared-row[aria-expanded='true']::after {
		content: '⌃';
	}
	/* Shares the shared-resource panel's vocabulary so the Organization section reads as one
	   surface rather than two. */
	.shared-empty {
		font-size: 13px;
		color: var(--color-text-secondary);
		margin: 4px 0 12px;
	}

	.shared-list {
		list-style: none;
		margin: 0 0 12px;
		padding: 0;
	}

	.shared-item {
		border-bottom: 1px solid var(--color-border-primary);
	}

	.shared-row {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 10px 2px;
		background: none;
		border: none;
		cursor: pointer;
		color: var(--color-text-primary);
		font-size: 14px;
		text-align: left;
	}

	.shared-name {
		flex: 1;
		font-weight: 500;
	}

	.shared-perm {
		font-size: 12px;
		color: var(--color-text-secondary);
	}

	.shared-detail,
	.shared-create {
		padding: 16px;
		margin-bottom: 16px;
		background: var(--color-bg-primary);
		border-radius: var(--radius-md);
	}

	.shared-create :global(.faral-select) {
		font-size: 13px;
	}
</style>
