<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	/**
	 * Organization key (shared-resources Phase 6).
	 *
	 * The card answers two questions: who currently holds the key that can recover any account
	 * here, and how to replace it when one of them should not any more. Rotation is the only
	 * real remedy for a departing administrator — revoking their row does not un-know a key
	 * they already copied.
	 */
	import { onMount } from 'svelte';
	import { session } from '$lib/stores/session.svelte.js';
	import {
		getOrgKeyStatus,
		getOrgRotationBundle,
		provisionOrgKey,
		type OrgKeyStatus
	} from '$lib/api/org-key.js';
	import { buildInitialOrgKey, departingKeyHolders } from '$lib/crypto/org-rotation.js';
	import { replaceOrgKey } from '$lib/crypto/org-replace.js';
	import { vault } from '$lib/crypto/vault.svelte.js';
	import UnlockKeys from './UnlockKeys.svelte';
	import { certifyOrgKey, type OrgCertifyOutcome } from '$lib/crypto/org-certify.js';
	import { rekeyNote } from '$lib/crypto/access.js';

	let status = $state<OrgKeyStatus | null>(null);
	let loading = $state(true);
	let error = $state('');
	let notice = $state('');
	let stage = $state<'idle' | 'loading' | 'rewrapping' | 'saving'>('idle');

	/** Set once the bundle is loaded, so the operator sees what will change before confirming. */
	let pending = $state<{
		orgName: string;
		keeping: string[];
		losing: string[];
		members: number;
		resourceVersions: number;
	} | null>(null);
	let bundleCache: Awaited<ReturnType<typeof getOrgRotationBundle>> | null = null;

	let isOwner = $derived(session.isOwner);

	/** Set when the owner has asked to create the key, so the consequence is read first. */
	let confirmingCreate = $state(false);

	/**
	 * What to tell the administrator about vouching for the new key. Members' apps check the
	 * key against this statement, so a key without one is worth a sentence.
	 */
	function certificationNote(outcome: OrgCertifyOutcome): string {
		if (outcome.status === 'certified')
			return $i18nText('admin.lib.components.OrgKey.svelte.406d16ad42');
		return $i18nText('dynamic.c48d5a73d728d3f8', { p0: String(outcome.reason) });
	}

	async function createOrgKey() {
		error = '';
		notice = '';
		stage = 'rewrapping';
		try {
			const orgId = session.user?.tenantId;
			if (!orgId) throw new Error($i18nText('admin.lib.components.OrgKey.svelte.7d18a1ba87'));

			const payload = await buildInitialOrgKey(orgId, session.user?.tenantSlug || 'Organization');
			stage = 'saving';
			await provisionOrgKey(payload);

			notice =
				$i18nText('admin.orgKey.created') +
				certificationNote(await certifyOrgKey(orgId, payload.public_key));
			confirmingCreate = false;
			await load();
		} catch (e) {
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.OrgKey.svelte.2670bdc6fd');
		} finally {
			stage = 'idle';
		}
	}

	onMount(load);

	async function load() {
		loading = true;
		error = '';
		try {
			status = await getOrgKeyStatus();
		} catch (e) {
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.OrgKey.svelte.904ff6f4bd');
		}
		loading = false;
	}

	/** Step one: fetch what would be re-wrapped and show it, without changing anything. */
	async function prepareRotation() {
		error = '';
		notice = '';
		stage = 'loading';
		try {
			const bundle = await getOrgRotationBundle();
			bundleCache = bundle;
			pending = {
				orgName:
					session.user?.tenantSlug || $i18nText('admin.lib.components.OrgKey.svelte.889a42fe26'),
				keeping: bundle.new_admins.map((a: { email: string }) => a.email),
				losing: departingKeyHolders(bundle),
				members: bundle.recovery_keys.length,
				resourceVersions: bundle.resource_keys.length
			};
		} catch (e) {
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.OrgKey.svelte.fbf24c6da9');
		} finally {
			stage = 'idle';
		}
	}

	function cancelRotation() {
		pending = null;
		bundleCache = null;
	}

	async function confirmRotation() {
		if (!bundleCache || !pending) return;
		error = '';
		notice = '';

		try {
			// Re-wrapping happens here: every member's escrowed key and every shared-resource key
			// version moves from the old org key to a freshly generated one.
			stage = 'rewrapping';
			const { counts, certified, rekeyed, mailboxesUnconfirmed } = await replaceOrgKey(
				bundleCache,
				pending.orgName
			);
			const mailboxes = { failed: mailboxesUnconfirmed };

			notice = $i18nText('admin.orgKey.replaced', {
				adminCount: counts.admins,
				memberCount: counts.members,
				resourceCount: counts.resourceVersions,
				certificationNote: certificationNote(certified),
				rekeyNote: rekeyNote(rekeyed),
				mailboxWarning: mailboxes.failed
					? $i18nText('admin.orgKey.replaced.mailboxWarning', { failedCount: mailboxes.failed })
					: ''
			});
			cancelRotation();
			await load();
		} catch (e) {
			error =
				e instanceof Error ? e.message : $i18nText('admin.lib.components.OrgKey.svelte.7799faac38');
		} finally {
			stage = 'idle';
		}
	}
</script>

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
				<path
					d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"
				/>
			</svg>
		</div>
		<div>
			<h2 class="card-title">{$i18nText('admin.lib.components.OrgKey.svelte.7c1dc9cde5')}</h2>
			<p class="card-subtitle">
				{$i18nText('admin.lib.components.OrgKey.svelte.7a68d93568')}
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
		<p class="org-text">{$i18nText('admin.lib.components.OrgKey.svelte.461724a107')}</p>
	{:else if !status?.has_org_key}
		<p class="org-text">
			{$i18nText('admin.lib.components.OrgKey.svelte.b072cb2b70')}
		</p>

		{#if isOwner}
			{#if !vault.unlocked}
				<!-- The key is generated here and wrapped to this owner's own keys, so it
				     cannot be made without them. -->
				<UnlockKeys />
			{:else if confirmingCreate}
				<div class="org-confirm">
					<h3 class="org-subtitle">{$i18nText('admin.lib.components.OrgKey.svelte.97a1a131f1')}</h3>
					<p class="org-text">
						{$i18nText('admin.orgKey.createExplanation')}
					</p>
					<p class="org-text">
						{$i18nText('admin.lib.components.OrgKey.svelte.a363f53ce4')}
					</p>
					<div class="card-actions">
						<button class="btn btn--primary" onclick={createOrgKey} disabled={stage !== 'idle'}>
							{#if stage === 'rewrapping'}
								{$i18nText('admin.lib.components.OrgKey.svelte.ebbf9f2698')}
							{:else if stage === 'saving'}
								{$i18nText('admin.lib.components.OrgKey.svelte.86d4efbcf2')}
							{:else}
								{$i18nText('admin.lib.components.OrgKey.svelte.b44d862522')}
							{/if}
						</button>
						<button
							class="btn btn--ghost"
							onclick={() => (confirmingCreate = false)}
							disabled={stage !== 'idle'}
						>
							{$i18nText('admin.lib.components.OrgKey.svelte.0edbf66d32')}
						</button>
					</div>
				</div>
			{:else}
				<div class="card-actions">
					<button class="btn btn--primary" onclick={() => (confirmingCreate = true)}>
						{$i18nText('admin.lib.components.OrgKey.svelte.79a50bc450')}
					</button>
				</div>
			{/if}
		{:else}
			<p class="org-text">{$i18nText('admin.lib.components.OrgKey.svelte.2aca9f53c2')}</p>
		{/if}
	{:else}
		<p class="org-text">
			{$i18nText('org.keyStatus', {
				holders: status.key_holders?.join(', ') || $i18nText('fallback.context.2'),
				accounts: $i18nText('org.accountCount', { count: status.escrowed_users ?? 0 }),
				rotation: status.rotation_count
					? $i18nText('org.rotationCount', { count: status.rotation_count })
					: ''
			})}
		</p>

		{#if isOwner}
			{#if pending}
				<div class="org-confirm">
					<h3 class="org-subtitle">{$i18nText('admin.lib.components.OrgKey.svelte.cda21ce700')}</h3>
					{#if !vault.unlocked}
						<!-- Rotation re-encrypts every escrowed key with the OLD org key, which only
						     this owner can open. -->
						<UnlockKeys />
					{/if}
					<p class="org-text">
						{$i18nText('bound.70e36a220d4e43136b79.13', { p0: String(pending.keeping.join(', ')) })}
					</p>
					{#if pending.losing.length > 0}
						<p class="org-text">
							{$i18nText('bound.70e36a220d4e43136b79.14', {
								p0: String(pending.losing.join(', '))
							})}
						</p>
					{:else}
						<p class="org-text">
							{$i18nText('admin.lib.components.OrgKey.svelte.b9863fe415')}
						</p>
					{/if}
					<p class="org-text">
						{$i18nText('admin.orgKey.reencrypt', {
							memberCount: pending.members,
							resourceCount: pending.resourceVersions
						})}
					</p>

					<div class="card-actions">
						<button class="btn btn--primary" onclick={confirmRotation} disabled={stage !== 'idle'}>
							{#if stage === 'rewrapping'}
								{$i18nText('admin.lib.components.OrgKey.svelte.b7cbe96b49')}
							{:else if stage === 'saving'}
								{$i18nText('admin.lib.components.OrgKey.svelte.83a63fb01b')}
							{:else}
								{$i18nText('admin.lib.components.OrgKey.svelte.99a2b3500b')}
							{/if}
						</button>
						<button class="btn btn--ghost" onclick={cancelRotation} disabled={stage !== 'idle'}>
							{$i18nText('admin.lib.components.OrgKey.svelte.43a4e140fb')}
						</button>
					</div>
				</div>
			{:else}
				<div class="card-actions">
					<button class="btn btn--ghost" onclick={prepareRotation} disabled={stage !== 'idle'}>
						{stage === 'loading'
							? $i18nText('admin.lib.components.OrgKey.svelte.33fb3d848d')
							: $i18nText('admin.lib.components.OrgKey.svelte.4f441d5ef2')}
					</button>
				</div>
			{/if}
		{:else}
			<p class="org-text">{$i18nText('admin.lib.components.OrgKey.svelte.9ae367d37e')}</p>
		{/if}
	{/if}
</div>

<style>
	.org-text {
		font-size: 13px;
		color: var(--color-text-secondary);
		line-height: 1.6;
		margin: 0 0 10px;
	}

	.org-subtitle {
		font-size: 13px;
		font-weight: 600;
		margin: 10px 0 6px;
		color: var(--color-text-primary);
	}

	.org-confirm {
		border-left: 2px solid var(--color-border-primary);
		padding-left: 12px;
		margin: 8px 0 4px;
	}
</style>
