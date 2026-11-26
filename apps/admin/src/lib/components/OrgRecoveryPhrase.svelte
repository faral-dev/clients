<!--
	The organization recovery phrase: 24 words that the owner stores on paper. The phrase
	opens the ownership key, and a copy of the organization key is encrypted to that key.

	The owner makes the phrase, tests it and makes a new one. Everything secret is made in this
	browser and proven before it is sent; the phrase is shown once, and it is stored only after
	the owner confirms that it was saved. An administrator sees whether there is a phrase and
	when it was made. Nothing is kept across a reload: an unfinished phrase is not stored.
-->
<script lang="ts">
	import { locale, t as i18nText } from '@faral/i18n';
	import { onMount } from 'svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import InputDialog from '@faral/ui/InputDialog.svelte';
	import MnemonicReveal from '@faral/ui/MnemonicReveal.svelte';
	import type { OwnershipKit } from '@faral/keys/ownership';
	import { putOrgOwnership, testOrgOwnership } from '$lib/api/org-ownership.js';
	import { buildOwnershipKit, isPhrase, phraseProof } from '$lib/crypto/org-ownership.js';
	import { vault } from '$lib/crypto/vault.svelte.js';
	import { orgOwnership } from '$lib/stores/org-ownership.svelte.js';
	import { session } from '$lib/stores/session.svelte.js';
	import UnlockKeys from './UnlockKeys.svelte';

	type Stage = 'idle' | 'making' | 'saving' | 'testing';

	let stage = $state<Stage>('idle');
	/** The new phrase and what will be uploaded for it. In memory only, until it is stored. */
	let pending = $state<OwnershipKit | null>(null);
	let error = $state('');
	let notice = $state('');
	let testResult = $state<'yes' | 'no' | null>(null);
	let confirmRenew = $state(false);
	let testOpen = $state(false);
	/** Set when the owner asked for a phrase while the keys were locked. */
	let wantsKeys = $state(false);

	let status = $derived(orgOwnership.status);
	let isOwner = $derived(session.isOwner);
	let madeOn = $derived(
		status?.created_at
			? new Date(status.created_at).toLocaleDateString($locale, {
					year: 'numeric',
					month: 'long',
					day: 'numeric'
				})
			: ''
	);

	onMount(() => {
		void orgOwnership.refresh();
	});

	function clearMessages() {
		error = '';
		notice = '';
		testResult = null;
	}

	/** Make a kit and show its phrase. Nothing is sent here. */
	async function makePhrase() {
		clearMessages();
		if (!vault.unlocked) {
			wantsKeys = true;
			return;
		}
		wantsKeys = false;
		const orgId = session.user?.tenantId;
		const owner = session.user?.email;
		if (!orgId || !owner) {
			error = $i18nText('admin.orgPhrase.makeFailed');
			return;
		}
		stage = 'making';
		try {
			pending = await buildOwnershipKit(orgId, session.user?.tenantSlug || 'Organization', owner);
		} catch {
			// The reason is a failed key check or a failed request; neither is shown as it is.
			error = $i18nText('admin.orgPhrase.makeFailed');
		} finally {
			stage = 'idle';
		}
	}

	/** The owner confirmed that the phrase was saved: now it is stored. */
	async function storePhrase() {
		if (!pending || stage !== 'idle') return;
		clearMessages();
		const renewal = status?.exists === true;
		stage = 'saving';
		try {
			await putOrgOwnership(pending.upload);
			pending = null;
			notice = renewal ? $i18nText('admin.orgPhrase.renewed') : $i18nText('admin.orgPhrase.stored');
			await orgOwnership.refresh();
		} catch (e) {
			if ((e as { status?: number }).status === 409) {
				// The copy in this kit is for an organization key that is no longer in use.
				pending = null;
				error = $i18nText('admin.orgPhrase.keyChanged');
			} else {
				// The kit stays, so that the words the owner saved can still be stored.
				error = $i18nText('admin.orgPhrase.storeFailed');
			}
		} finally {
			stage = 'idle';
		}
	}

	function discardPhrase() {
		pending = null;
		clearMessages();
	}

	async function testPhrase(typed: string) {
		clearMessages();
		if (!status) return;
		stage = 'testing';
		try {
			const { ok } = await testOrgOwnership(await phraseProof(typed, status));
			testResult = ok ? 'yes' : 'no';
		} catch (e) {
			error =
				(e as { code?: string }).code === 'too_many_attempts'
					? $i18nText('admin.orgPhrase.testTooMany')
					: $i18nText('admin.orgPhrase.testFailed');
		} finally {
			stage = 'idle';
		}
	}
</script>

<div class="card" id="org-recovery-phrase">
	<div class="card-header">
		<div class="card-icon">
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7M9 9h2" />
			</svg>
		</div>
		<div>
			<h2 class="card-title">{$i18nText('admin.orgPhrase.title')}</h2>
			<p class="card-subtitle">{$i18nText('admin.orgPhrase.subtitle')}</p>
		</div>
	</div>

	{#if error}
		<div class="msg msg--error" role="alert">{error}</div>
	{/if}
	{#if notice}
		<div class="msg msg--success" role="status">{notice}</div>
	{/if}
	{#if testResult === 'yes'}
		<div class="msg msg--success" role="status" data-phrase-test="yes">
			{$i18nText('admin.orgPhrase.testYes')}
		</div>
	{:else if testResult === 'no'}
		<div class="msg msg--error" role="status" data-phrase-test="no">
			{$i18nText('admin.orgPhrase.testNo')}
		</div>
	{/if}

	{#if !orgOwnership.loaded}
		<p class="phrase-text">{$i18nText('admin.orgPhrase.loading')}</p>
	{:else if !status}
		<p class="phrase-text">{$i18nText('admin.orgPhrase.loadFailed')}</p>
	{:else if pending}
		<MnemonicReveal
			phrase={pending.phrase}
			title={$i18nText('admin.orgPhrase.revealTitle')}
			description={$i18nText('admin.orgPhrase.revealDescription')}
			continueLabel={stage === 'saving'
				? $i18nText('admin.orgPhrase.saving')
				: $i18nText('admin.orgPhrase.revealContinue')}
			onContinue={storePhrase}
		/>
		<div class="card-actions phrase-discard">
			<button class="btn btn--ghost" onclick={discardPhrase} disabled={stage !== 'idle'}>
				{$i18nText('admin.orgPhrase.discard')}
			</button>
		</div>
	{:else}
		{#if status.exists}
			<p class="phrase-text" data-phrase-state="exists">
				{$i18nText('admin.orgPhrase.made', { date: madeOn, person: status.created_by })}
			</p>
			{#if status.copy_current}
				<p class="phrase-text" data-phrase-copy="current">
					{$i18nText('admin.orgPhrase.copyCurrent')}
				</p>
			{:else}
				<!-- An organization key that was replaced before the recovery copy moved with it. -->
				<div class="msg msg--error" data-phrase-copy="stale">
					{$i18nText('admin.orgPhrase.copyStale')}
				</div>
			{/if}
		{:else if status.key_holders === 0}
			<p class="phrase-text" data-phrase-state="no-key">
				{$i18nText('admin.orgPhrase.noOrgKey')}
			</p>
		{:else}
			<p class="phrase-text" data-phrase-state="none">{$i18nText('admin.orgPhrase.none')}</p>
			{#if isOwner}
				<p class="phrase-text">{$i18nText('admin.orgPhrase.explain')}</p>
			{/if}
		{/if}

		{#if !isOwner}
			<p class="phrase-text">{$i18nText('admin.orgPhrase.ownerOnly')}</p>
		{:else if status.exists || status.key_holders > 0}
			{#if wantsKeys && !vault.unlocked}
				<!-- The phrase is made from this owner's own keys, so it cannot be made without them. -->
				<p class="phrase-text">{$i18nText('admin.orgPhrase.unlockFirst')}</p>
				<UnlockKeys onunlocked={makePhrase} />
			{/if}
			<div class="card-actions">
				{#if status.exists}
					<button
						class="btn btn--primary"
						onclick={() => {
							clearMessages();
							testOpen = true;
						}}
						disabled={stage !== 'idle'}
					>
						{stage === 'testing'
							? $i18nText('admin.orgPhrase.testing')
							: $i18nText('admin.orgPhrase.test')}
					</button>
					<button
						class="btn btn--ghost"
						onclick={() => (confirmRenew = true)}
						disabled={stage !== 'idle'}
					>
						{stage === 'making'
							? $i18nText('admin.orgPhrase.making')
							: $i18nText('admin.orgPhrase.renew')}
					</button>
				{:else}
					<button class="btn btn--primary" onclick={makePhrase} disabled={stage !== 'idle'}>
						{stage === 'making'
							? $i18nText('admin.orgPhrase.making')
							: $i18nText('admin.orgPhrase.make')}
					</button>
				{/if}
			</div>
		{/if}
	{/if}
</div>

<ConfirmDialog
	bind:open={confirmRenew}
	title={$i18nText('admin.orgPhrase.renewConfirmTitle')}
	message={$i18nText('admin.orgPhrase.renewConfirmMessage')}
	confirmLabel={$i18nText('admin.orgPhrase.renew')}
	onconfirm={makePhrase}
/>

<InputDialog
	bind:open={testOpen}
	title={$i18nText('admin.orgPhrase.testTitle')}
	label={$i18nText('admin.orgPhrase.testLabel')}
	confirmLabel={$i18nText('admin.orgPhrase.testAction')}
	validate={(typed) => (isPhrase(typed) ? null : $i18nText('admin.orgPhrase.testInvalid'))}
	onconfirm={testPhrase}
/>

<style>
	.phrase-text {
		font-size: 13px;
		color: var(--color-text-secondary);
		line-height: 1.6;
		margin: 0 0 10px;
	}

	.phrase-discard {
		margin-top: 12px;
	}
</style>
