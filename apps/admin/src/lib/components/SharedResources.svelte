<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	let deleteTarget = $state<SharedResource | null>(null);
	import AccessManagement from './AccessManagement.svelte';
	import { onMount } from 'svelte';
	import Select from '@faral/ui/Select.svelte';
	import {
		createSharedResource,
		deleteSharedResource,
		getShareCandidates,
		listSharedResources,
		provisionSharedResource,
		type ShareCandidate,
		type SharedResource,
		type SharedResourceType
	} from '$lib/api/shared-resources.js';
	import { createResourceKeyMaterial } from '$lib/crypto/resource-crypto.js';
	import { listMailDomains } from '$lib/api/mail-domains.js';
	import { session } from '$lib/stores/session.svelte.js';
	import { calendarKeyNote, certifyMailboxKey, mailboxKeyNote } from '$lib/crypto/org-certify.js';
	import { replaceResourceKey } from '$lib/crypto/access.js';

	let resources = $state<SharedResource[]>([]);
	let candidates = $state<ShareCandidate[]>([]);
	let orgPublicKey = $state('');
	let loading = $state(true);
	let error = $state('');
	let notice = $state('');

	// Create form
	let showCreate = $state(false);
	let newType = $state<SharedResourceType>('mailbox');
	let newName = $state('');
	let newAddress = $state('');
	/**
	 * Domains this tenant may take an address on — the platform domain plus every verified
	 * custom one. A free-text address invited one on a domain the tenant does not own, which
	 * the server refuses; offering the list means the form can only produce a valid address.
	 */
	let domains = $state<string[]>([]);
	let newDomain = $state('');
	let newMembers = $state<Record<string, string>>({});
	let creating = $state(false);

	/** The access levels a resource type offers, lowest first. */
	function accessLevels(
		type: SharedResourceType
	): { value: string; label: string; permissions: string[] }[] {
		if (type === 'mailbox') {
			return [
				{
					value: 'none',
					label: $i18nText('admin.lib.components.SharedResources.svelte.82a658f778'),
					permissions: []
				},
				{
					value: 'read',
					label: $i18nText('admin.lib.components.SharedResources.svelte.aebeebdb26'),
					permissions: ['read']
				},
				{
					value: 'send_as',
					label: $i18nText('admin.lib.components.SharedResources.svelte.65a4e80ed0'),
					permissions: ['read', 'send_as']
				}
			];
		}
		return [
			{
				value: 'none',
				label: $i18nText('admin.lib.components.SharedResources.svelte.d5d69eaf08'),
				permissions: []
			},
			{
				value: 'view',
				label: $i18nText('admin.lib.components.SharedResources.svelte.5a69eb569f'),
				permissions: ['view']
			},
			{
				value: 'edit',
				label: $i18nText('admin.lib.components.SharedResources.svelte.3f27456885'),
				permissions: ['view', 'edit']
			}
		];
	}

	function permissionsFor(type: SharedResourceType, level: string): string[] {
		return accessLevels(type).find((l) => l.value === level)?.permissions ?? [];
	}

	/** How a grant's permissions read back to a person. */

	// Detail panel
	let openResourceId = $state<string | null>(null);
	let detailBusy = $state('');

	const STORAGE_KEY = 'faral:sharedCalendarOpen';

	onMount(async () => {
		// Restore the panel the user had open before a refresh.
		try {
			openResourceId = localStorage.getItem(STORAGE_KEY);
		} catch {
			// Private mode / blocked storage — the list still works.
		}
		await load();
		if (openResourceId) await openResource(openResourceId, false);
	});

	async function load() {
		loading = true;
		error = '';
		try {
			resources = (await listSharedResources()).filter(
				(r) => r.type === 'calendar' || r.type === 'mailbox'
			);
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.SharedResources.svelte.f6c5fbf3b0');
		}
		try {
			domains = await listMailDomains();
			if (!domains.includes(newDomain)) newDomain = domains[0] ?? '';
		} catch {
			domains = [];
		}

		try {
			// Candidates carry the key each member's copy is wrapped to, which differs by type:
			// a mailbox wraps to their Mail key, a calendar to their Content key.
			const c = await getShareCandidates(newType);
			candidates = c.members;
			orgPublicKey = c.org_public_key;
		} catch (e) {
			// A tenant with no org keypair cannot have shared resources at all — say so once.
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.SharedResources.svelte.0c74eae057');
		}
		loading = false;
	}

	function memberLabel(userId: string): string {
		const c = candidates.find((m) => m.user_id === userId);
		if (!c) return userId;
		const name = [c.first_name, c.last_name].filter(Boolean).join(' ');
		return name ? `${name} (${c.email})` : c.email;
	}

	function resetCreateForm() {
		newName = '';
		newAddress = '';
		newMembers = {};
		showCreate = false;
	}

	async function startCreate(type: SharedResourceType) {
		newType = type;
		showCreate = true;
		await handleTypeChange();
	}

	/** Switching type changes which member key the copies wrap to, so reload candidates. */
	async function handleTypeChange() {
		newMembers = {};
		await load();
	}

	async function handleCreate() {
		error = '';
		notice = '';
		const chosen = candidates.filter(
			(c) => newMembers[c.user_id] && newMembers[c.user_id] !== 'none' && c.wrapping_public_key
		);
		if (!newName.trim()) {
			error = $i18nText('dynamic.fe506bd92ced621b', { p0: String(newType) });
			return;
		}
		if (chosen.length === 0) {
			error = $i18nText('bound.69a557375a56f25c7290.9', {
				p0: String(
					newType === 'mailbox' ? $i18nText('fallback.context.6') : $i18nText('fallback.context.7')
				)
			});
			return;
		}

		if (newType === 'mailbox' && (!newAddress.trim() || !newDomain)) {
			error = $i18nText('admin.lib.components.SharedResources.svelte.c7571453c5');
			return;
		}

		creating = true;
		try {
			const permissions: Record<string, string[]> = {};
			for (const c of chosen) {
				permissions[c.user_id] = permissionsFor(newType, newMembers[c.user_id]);
			}
			const mailboxAddress =
				newType === 'mailbox' ? `${newAddress.trim().toLowerCase()}@${newDomain}` : undefined;
			const material = await createResourceKeyMaterial(
				newName.trim(),
				orgPublicKey,
				chosen.map((c) => ({
					user_id: c.user_id,
					email: c.email,
					wrapping_public_key: c.wrapping_public_key
				})),
				permissions,
				mailboxAddress,
				session.user?.tenantId
			);
			const created = await createSharedResource({
				type: newType,
				name: newName.trim(),
				address: mailboxAddress,
				public_key: material.public_key,
				org_encrypted_private_key: material.org_encrypted_private_key,
				members: material.members
			});
			// The organization signs for the new key: a mailbox by its address, a calendar by its
			// id. Members' apps refuse a key that is not signed, and people who write to a
			// mailbox check the same statement. No password is asked for this.
			const vouched = session.user?.tenantId
				? await certifyMailboxKey({
						orgId: session.user.tenantId,
						resourceId: created.id,
						address: mailboxAddress,
						publicKeyArmor: material.public_key
					})
				: null;
			notice =
				newType === 'mailbox'
					? $i18nText('shared.mailbox.created') +
						mailboxKeyNote(
							vouched ?? { status: 'failed', reason: 'your organization could not be read' }
						)
					: $i18nText('admin.lib.components.SharedResources.svelte.7af5c37f39') +
						calendarKeyNote(vouched);
			resetCreateForm();
			await load();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('dynamic.4e27eba88579030e', { p0: String(newType) });
		} finally {
			creating = false;
		}
	}

	async function openResource(id: string, persist = true) {
		if (openResourceId === id && persist) {
			closeResource();
			return;
		}
		openResourceId = id;
		if (persist) {
			try {
				localStorage.setItem(STORAGE_KEY, id);
			} catch {
				/* Storage is optional. */
			}
		}
	}
	function closeResource() {
		openResourceId = null;
		try {
			localStorage.removeItem(STORAGE_KEY);
		} catch {
			/* Storage is optional. */
		}
	}

	async function handleDelete(resource: SharedResource) {
		error = '';
		notice = '';
		detailBusy = 'deleting';
		try {
			await deleteSharedResource(resource.id);
			closeResource();
			await load();
			notice = $i18nText('dynamic.c78c4b330857d657', { p0: String(resource.type) });
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.SharedResources.svelte.c55eecc01a');
		} finally {
			detailBusy = '';
		}
	}

	async function handleRetryProvisioning(resource: SharedResource) {
		error = '';
		notice = '';
		detailBusy = 'provisioning';
		try {
			await provisionSharedResource(resource.id);
			notice = $i18nText('admin.lib.components.SharedResources.svelte.f7835a98cb');
			await load();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.SharedResources.svelte.afe8a61a44');
		} finally {
			detailBusy = '';
		}
	}

	/** Give the resource a new key that the organization signs. Access stays as it is. */
	async function handleReplaceKey(resource: SharedResource) {
		error = '';
		notice = '';
		if (!session.user?.tenantId) return;
		detailBusy = 'replace-key';
		try {
			const failure = await replaceResourceKey(session.user.tenantId, resource.id);
			// Read the list again first: it clears the messages, and the outcome must stay.
			await load();
			if (failure) error = `The key of ${resource.name} was not replaced: ${failure}`;
			else
				notice = `${resource.name} has a new key, signed by your organization. Members keep their access.`;
		} finally {
			detailBusy = '';
		}
	}

	function statusLabel(r: SharedResource): string {
		if (r.provisioning_status === 'ready')
			return $i18nText('admin.lib.components.SharedResources.svelte.1283dd42f8');
		if (r.provisioning_status === 'error')
			return $i18nText('admin.lib.components.SharedResources.svelte.7c8b8f3c09');
		return $i18nText('admin.lib.components.SharedResources.svelte.40c6959dcd');
	}
</script>

{#if deleteTarget}
	<ConfirmDialog
		title={$i18nText('admin.lib.components.SharedResources.svelte.0bd9289ab0')}
		message={$i18nText('dynamic.a424c43ea723662a', { p0: String(deleteTarget.name) })}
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
				<rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
			</svg>
		</div>
		<div>
			<h2 class="card-title">
				{$i18nText('admin.lib.components.SharedResources.svelte.9e367285c1')}
			</h2>
			<p class="card-subtitle">
				{$i18nText('admin.lib.components.SharedResources.svelte.18f7c1f97b')}
			</p>
		</div>
	</div>

	{#if error}
		<div class="msg msg--error" role="alert">{error}</div>
	{/if}
	{#if notice}
		<div class="msg msg--success" role="status">{notice}</div>
	{/if}

	{#if loading}
		<p class="shared-empty">
			{$i18nText('admin.lib.components.SharedResources.svelte.35348d0fb8')}
		</p>
	{:else if resources.length === 0 && !error}
		<p class="shared-empty">
			{$i18nText('admin.lib.components.SharedResources.svelte.e5195fa88a')}
		</p>
	{:else}
		<ul class="shared-list">
			{#each resources as r (r.id)}
				<li class="shared-item">
					<button
						class="shared-row"
						onclick={() => openResource(r.id)}
						aria-expanded={openResourceId === r.id}
					>
						<span class="shared-name">
							{r.name}
							{#if r.address}<span class="shared-perm">{r.address}</span>{/if}
						</span>
						<span class="shared-perm"
							>{r.type === 'mailbox'
								? $i18nText('admin.lib.components.SharedResources.svelte.240f0df3c6')
								: $i18nText('admin.lib.components.SharedResources.svelte.9c511f64f5')}</span
						>
						<span class="shared-status shared-status--{r.provisioning_status}"
							>{statusLabel(r)}</span
						>
						<span class="shared-version"
							>{$i18nText('dynamic.15bb96e47e571672', { p0: String(r.current_key_version) })}</span
						>
					</button>

					{#if openResourceId === r.id}
						<div class="shared-detail">
							{#if r.provisioning_status === 'error'}
								<div class="msg msg--error">
									{$i18nText('bound.2c3e3052a973e4031b9a.19', { p0: String(r.provisioning_error) })}
									<button
										class="btn btn--ghost btn--sm"
										onclick={() => handleRetryProvisioning(r)}
										disabled={!!detailBusy}
									>
										{$i18nText('admin.lib.components.SharedResources.svelte.97d1c5d891')}
									</button>
								</div>
							{/if}

							<AccessManagement kind="resource" id={r.id} onchange={load} />
							<div class="card-actions">
								<!-- A new key, signed by the organization. For a key that was never signed, or after a doubt about it. -->
								<button
									class="btn btn--ghost btn--sm"
									onclick={() => handleReplaceKey(r)}
									disabled={!!detailBusy}
								>
									{detailBusy === 'replace-key' ? 'Replacing the key…' : 'Replace key'}
								</button>
								<button
									class="btn btn--danger-ghost btn--sm"
									onclick={() => (deleteTarget = r)}
									disabled={!!detailBusy}
								>
									{$i18nText('admin.lib.components.SharedResources.svelte.6d0263e6a8')}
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
				<label for="shared-type"
					>{$i18nText('admin.lib.components.SharedResources.svelte.2e9b95417c')}</label
				>
				<Select
					id="shared-type"
					bind:value={newType}
					onchange={handleTypeChange}
					disabled={creating || loading}
					options={[
						{
							value: 'calendar' as const,
							label: $i18nText('admin.lib.components.SharedResources.svelte.b71787a941')
						},
						{
							value: 'mailbox' as const,
							label: $i18nText('admin.lib.components.SharedResources.svelte.105e0d8b32')
						}
					]}
				/>
			</div>

			<div class="field">
				<label for="shared-cal-name"
					>{$i18nText('admin.lib.components.SharedResources.svelte.5bd0db87db')}</label
				>
				<input
					id="shared-cal-name"
					type="text"
					bind:value={newName}
					placeholder={newType === 'mailbox'
						? $i18nText('context.cad9bb4905fa1492')
						: $i18nText('context.1123f0feeb8b745c')}
					disabled={creating}
				/>
			</div>

			{#if newType === 'mailbox'}
				<div class="field">
					<label for="shared-address"
						>{$i18nText('admin.lib.components.SharedResources.svelte.4e5439b6ed')}</label
					>
					<div style="display: flex; gap: 4px; align-items: center;">
						<input
							id="shared-address"
							type="text"
							bind:value={newAddress}
							placeholder={$i18nText('admin.lib.components.SharedResources.svelte.4c59c932a8')}
							disabled={creating}
							style="flex: 1;"
						/>
						{#if domains.length > 1}
							<Select
								bind:value={newDomain}
								disabled={creating}
								ariaLabel={$i18nText('admin.lib.components.SharedResources.svelte.2e636e1ca0')}
								options={domains.map((d) => ({ value: d, label: `@${d}` }))}
							/>
						{:else}
							<span style="color: var(--color-text-tertiary); font-size: 13px;">@{newDomain}</span>
						{/if}
					</div>
					<p class="shared-empty">
						{$i18nText('admin.lib.components.SharedResources.svelte.102f0c9fcb')}
					</p>
				</div>
			{/if}

			<h3 class="shared-subtitle">
				{$i18nText('admin.lib.components.SharedResources.svelte.55c3141588')}
			</h3>
			<ul class="shared-members">
				{#each candidates as c (c.user_id)}
					<li>
						<span>{memberLabel(c.user_id)}</span>
						{#if c.wrapping_public_key}
							<Select
								bind:value={newMembers[c.user_id]}
								disabled={creating}
								ariaLabel={$i18nText('context.e39e02d3a177f136', { p0: String(c.email) })}
								options={accessLevels(newType)}
							/>
						{:else}
							<span class="shared-perm">{c.unavailable_reason}</span>
						{/if}
					</li>
				{/each}
			</ul>

			<div class="card-actions">
				<button
					class="btn btn--primary"
					onclick={handleCreate}
					disabled={creating || loading || !orgPublicKey}
				>
					{creating
						? $i18nText('admin.lib.components.SharedResources.svelte.3d4a29dafa')
						: newType === 'mailbox'
							? $i18nText('admin.lib.components.SharedResources.svelte.086d48d0d3')
							: $i18nText('admin.lib.components.SharedResources.svelte.f5159d8fed')}
				</button>
				<button class="btn btn--ghost" onclick={resetCreateForm} disabled={creating}
					>{$i18nText('admin.lib.components.SharedResources.svelte.3d2d380934')}</button
				>
			</div>
		</div>
	{:else}
		<div class="card-actions">
			<button
				class="btn btn--primary"
				onclick={() => startCreate('mailbox')}
				disabled={loading || !orgPublicKey}
			>
				{$i18nText('admin.lib.components.SharedResources.svelte.0fe2d6e5d5')}
			</button>
			<button
				class="btn btn--ghost"
				onclick={() => startCreate('calendar')}
				disabled={loading || !orgPublicKey}
				>{$i18nText('admin.lib.components.SharedResources.svelte.abc0fa41d8')}</button
			>
		</div>
	{/if}
</div>

<style>
	.shared-create > .field {
		max-width: 560px;
		margin-bottom: 16px;
	}
	.shared-row::after {
		content: '⌄';
		color: var(--color-text-secondary);
	}
	.shared-row[aria-expanded='true']::after {
		content: '⌃';
	}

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
		display: flex;
		flex-direction: column;
		gap: 3px;
		flex: 1;
		font-weight: 500;
	}

	.shared-status {
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 999px;
		border: 1px solid var(--color-border-primary);
		color: var(--color-text-secondary);
	}

	.shared-status--ready {
		color: var(--color-success);
		border-color: #86efac;
	}

	.shared-status--error {
		color: var(--color-danger);
		border-color: #fca5a5;
	}

	.shared-version {
		font-size: 12px;
		color: var(--color-text-secondary);
	}

	.shared-detail,
	.shared-create {
		padding: 16px;
		background: var(--color-bg-primary);
		border-radius: var(--radius-md);
		margin-bottom: 16px;
	}

	.shared-perm {
		font-size: 12px;
		color: var(--color-text-secondary);
	}

	.shared-create :global(.faral-select) {
		font-size: 13px;
	}
</style>
