<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	/**
	 * Extra mailboxes — administrator management.
	 *
	 * A separate inbox for a member: its own address, its own folders, its own key. Not an
	 * alias, which is another address into the same inbox.
	 *
	 * Provisioning one is an administrative act, like creating an account, which is why it
	 * lives here rather than in the app ordinary users live in. What an administrator cannot
	 * do is read it: both copies of the key are wrapped to the owner, and this screen says so
	 * plainly rather than leaving anyone to assume otherwise.
	 */
	import { onMount } from 'svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import Select from '@faral/ui/Select.svelte';
	import {
		listPersonalMailboxes,
		createPersonalMailbox,
		deletePersonalMailbox,
		type PersonalMailbox
	} from '$lib/api/personal-mailboxes.js';
	import { listMailDomains } from '$lib/api/mail-domains.js';
	import { getShareCandidates, type ShareCandidate } from '$lib/api/shared-resources.js';
	import { createPersonalMailboxKeyMaterial } from '$lib/crypto/personal-mailbox-crypto.js';
	import { certifyMailboxKey, mailboxKeyNote } from '$lib/crypto/org-certify.js';
	import { session } from '$lib/stores/session.svelte.js';

	let mailboxes = $state<PersonalMailbox[]>([]);
	let candidates = $state<ShareCandidate[]>([]);
	let domains = $state<string[]>([]);
	let loading = $state(true);
	let error = $state('');
	let notice = $state('');

	let ownerId = $state('');
	let localPart = $state('');
	let name = $state('');
	let domain = $state('');
	let creating = $state(false);

	const MAX_PER_MEMBER = 3;

	onMount(load);

	async function load() {
		loading = true;
		error = '';
		try {
			mailboxes = await listPersonalMailboxes();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.PersonalMailboxes.svelte.5730216e39');
		}

		try {
			// A mailbox key wraps to the member's Mail key, which this endpoint serves.
			const result = await getShareCandidates('mailbox');
			candidates = result.members;
		} catch {
			candidates = [];
		}

		try {
			domains = await listMailDomains();
			if (!domains.includes(domain)) domain = domains[0] ?? '';
		} catch {
			domains = [];
		}
		loading = false;
	}

	function ownedBy(userId: string): number {
		return mailboxes.filter((m) => m.owner_user_id === userId).length;
	}

	function memberLabel(c: ShareCandidate): string {
		const full = [c.first_name, c.last_name].filter(Boolean).join(' ').trim();
		return full ? `${full} (${c.email})` : c.email;
	}

	/** Members who can still be given one — and who have a key to wrap it to. */
	function addableMembers(): ShareCandidate[] {
		return candidates.filter((c) => !!c.wrapping_public_key && ownedBy(c.user_id) < MAX_PER_MEMBER);
	}

	async function handleCreate() {
		error = '';
		notice = '';
		const local = localPart.trim().toLowerCase();
		const owner = candidates.find((c) => c.user_id === ownerId);
		if (!owner || !local || !domain) return;

		creating = true;
		try {
			// Generated here, wrapped to the owner. Nothing is kept.
			const material = await createPersonalMailboxKeyMaterial({
				ownerUserId: owner.user_id,
				ownerEmail: owner.email,
				ownerMailPublicKey: owner.wrapping_public_key,
				name: name.trim() || local,
				address: `${local}@${domain}`
			});

			const created = await createPersonalMailbox({
				owner_user_id: material.owner_user_id,
				name: material.name,
				address: material.address,
				public_key: material.public_key,
				owner_encrypted_private_key: material.owner_encrypted_private_key,
				encrypted_private_key: material.encrypted_private_key
			});
			// The organization vouches for the new mailbox's key; no password is asked for this.
			const vouched = session.user?.tenantId
				? await certifyMailboxKey({
						orgId: session.user.tenantId,
						resourceId: created.id,
						address: material.address,
						publicKeyArmor: material.public_key
					})
				: null;

			notice = `${material.address} created for ${owner.email}. It appears in their mailbox picker once the mail server has it.${mailboxKeyNote(vouched)}`;
			localPart = '';
			name = '';
			ownerId = '';
			await load();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.PersonalMailboxes.svelte.7c9cc0b67f');
		} finally {
			creating = false;
		}
	}

	// The mailbox waiting for the administrator to confirm its deletion.
	let pendingDelete = $state<PersonalMailbox | null>(null);

	function handleDelete(box: PersonalMailbox) {
		pendingDelete = box;
	}

	async function deleteConfirmed(box: PersonalMailbox) {
		error = '';
		notice = '';
		try {
			await deletePersonalMailbox(box.id);
			await load();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.PersonalMailboxes.svelte.d813f9c2eb');
		}
	}
</script>

<div class="card">
	<div class="card-header">
		<div>
			<h2 class="card-title">
				{$i18nText('admin.lib.components.PersonalMailboxes.svelte.cbfbf3fe25')}
			</h2>
			<p class="card-subtitle">
				{$i18nText('admin.lib.components.PersonalMailboxes.svelte.df3bb38edb')}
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
		<p class="pm-text">Loading…</p>
	{:else}
		{#if mailboxes.length > 0}
			<div class="pm-list">
				{#each mailboxes as box (box.id)}
					<div class="pm-row">
						<div class="min-w-0">
							<span class="pm-address">{box.address}</span>
							<span class="pm-owner">{box.owner_email}</span>
							{#if box.provisioning_status !== 'ready'}
								<span class="pm-status">
									{box.provisioning_status === 'error'
										? $i18nText('admin.lib.components.PersonalMailboxes.svelte.93d39ced4f')
										: $i18nText('admin.lib.components.PersonalMailboxes.svelte.04824dc0d7')}
								</span>
							{/if}
						</div>
						<button class="btn btn--danger-ghost btn--sm" onclick={() => handleDelete(box)}>
							{$i18nText('admin.lib.components.PersonalMailboxes.svelte.a717d9e11a')}
						</button>
					</div>
				{/each}
			</div>
		{:else}
			<p class="pm-text">{$i18nText('admin.lib.components.PersonalMailboxes.svelte.e85a4416e4')}</p>
		{/if}

		{#if addableMembers().length > 0 && domains.length > 0}
			<div class="field-grid">
				<div class="field">
					<label for="pm-owner"
						>{$i18nText('admin.lib.components.PersonalMailboxes.svelte.bced35e725')}</label
					>
					<Select
						id="pm-owner"
						bind:value={ownerId}
						disabled={creating}
						options={[
							{
								value: '',
								label: $i18nText('admin.lib.components.PersonalMailboxes.svelte.79c1c14168')
							},
							...addableMembers().map((c) => ({ value: c.user_id, label: memberLabel(c) }))
						]}
					/>
				</div>
				<div class="field">
					<label for="pm-address"
						>{$i18nText('admin.lib.components.PersonalMailboxes.svelte.a37201926a')}</label
					>
					<div style="display: flex; gap: 4px; align-items: center;">
						<input
							id="pm-address"
							type="text"
							bind:value={localPart}
							placeholder={$i18nText('admin.lib.components.PersonalMailboxes.svelte.5bf0de0606')}
							style="flex: 1;"
						/>
						{#if domains.length > 1}
							<Select
								bind:value={domain}
								ariaLabel={$i18nText('admin.lib.components.PersonalMailboxes.svelte.b754040055')}
								options={domains.map((d) => ({ value: d, label: `@${d}` }))}
							/>
						{:else}
							<span style="color: var(--color-text-tertiary); font-size: 13px;">@{domain}</span>
						{/if}
					</div>
				</div>
				<div class="field">
					<label for="pm-name"
						>{$i18nText('admin.lib.components.PersonalMailboxes.svelte.8340160305')}</label
					>
					<input
						id="pm-name"
						type="text"
						bind:value={name}
						placeholder={$i18nText('admin.lib.components.PersonalMailboxes.svelte.3f1bea5514')}
					/>
				</div>
			</div>
			<button
				class="btn btn--primary"
				onclick={handleCreate}
				disabled={creating || !ownerId || !localPart.trim() || !domain}
				>{creating
					? $i18nText('admin.lib.components.PersonalMailboxes.svelte.b9b1c82ede')
					: $i18nText('admin.lib.components.PersonalMailboxes.svelte.8bd829b6ba')}</button
			>
		{:else if candidates.length > 0}
			<p class="pm-text">{$i18nText('dynamic.4dc0d245a78adf1b', { p0: String(MAX_PER_MEMBER) })}</p>
		{/if}
	{/if}
</div>

{#if pendingDelete}
	{@const box = pendingDelete}
	<ConfirmDialog
		title={$i18nText('context.16801203fd8cbd5a', { p0: String(box.address ?? box.name) })}
		message={$i18nText('admin.lib.components.PersonalMailboxes.svelte.bbca01370d')}
		onconfirm={() => {
			// Read the target before clearing it: {@const} values follow the state they come from.
			const target = box;
			pendingDelete = null;
			void deleteConfirmed(target);
		}}
		oncancel={() => (pendingDelete = null)}
	/>
{/if}

<style>
	.pm-text {
		font-size: 13px;
		color: var(--color-text-secondary);
		line-height: 1.6;
		margin: 0 0 10px;
	}

	.pm-list {
		margin-bottom: 12px;
	}

	.pm-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 8px 0;
		border-bottom: 1px solid var(--color-border-secondary);
	}

	.pm-row:last-child {
		border-bottom: none;
	}

	.pm-address {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-primary);
	}

	.pm-owner,
	.pm-status {
		font-size: 12px;
		color: var(--color-text-tertiary);
		margin-left: 8px;
	}
</style>
