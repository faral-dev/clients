<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import { onMount } from 'svelte';
	import Select from '@faral/ui/Select.svelte';
	import { admin, type Invite } from '$lib/api.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_PLUS, ICON_COPY, ICON_TRASH } from '$lib/icons.js';
	import { inviteLink, orgKeyFingerprint } from '$lib/crypto/invite-link.js';
	import { session } from '$lib/stores/session.svelte.js';
	import { listMailDomains } from '$lib/api/mail-domains.js';

	let invites = $state<Invite[]>([]);
	let loading = $state(true);
	let loadError = $state('');
	let creating = $state(false);
	let newRole = $state('org_member');
	// The address of the invitation becomes the address of the account, so it is a name on
	// a domain this organization may use: the platform domain or one of its own.
	let newName = $state('');
	let domains = $state<string[]>([]);
	let newDomain = $state('');
	const NAME = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;
	const name = $derived(newName.trim().toLowerCase());
	const nameValid = $derived(NAME.test(name) && !name.includes('..'));
	let lastCreatedLink = $state('');
	// The fingerprint of the organization key this browser holds. It goes in every link, so
	// that the person who joins can tell the organization's key from one the server made.
	let orgFingerprint = $state<string | null>(null);

	async function loadInvites() {
		loading = true;
		loadError = '';
		try {
			invites = await admin.listInvites();
		} catch {
			loadError = $i18nText('admin.routes.invites.page.svelte.5bd43942af');
		} finally {
			loading = false;
		}
	}

	async function createInvite() {
		if (creating) return;
		if (!nameValid || !newDomain) {
			toast.error($i18nText('invite.nameInvalid'));
			return;
		}
		creating = true;
		try {
			// The join page makes no account from a link with no fingerprint, so no
			// invitation is made while this browser cannot name the organization key.
			orgFingerprint ??= await orgKeyFingerprint(session.user?.tenantId);
			if (!orgFingerprint) {
				toast.error($i18nText('invite.keysNeeded'));
				return;
			}
			const result = await admin.createInvite(newRole, `${name}@${newDomain}`);
			lastCreatedLink = inviteLink(result.link, orgFingerprint);
			toast.success($i18nText('admin.routes.invites.page.svelte.bf1660a43d'));
			newName = '';
			await loadInvites();
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('admin.routes.invites.page.svelte.35308bc45a')
			);
		} finally {
			creating = false;
		}
	}

	async function copyLink(link: string) {
		// A link with no fingerprint cannot be used to join: it is not handed out.
		orgFingerprint ??= await orgKeyFingerprint(session.user?.tenantId);
		if (!orgFingerprint) {
			toast.error($i18nText('invite.keysNeeded'));
			return;
		}
		link = inviteLink(link, orgFingerprint);
		try {
			await navigator.clipboard.writeText(link);
			toast.success($i18nText('admin.routes.invites.page.svelte.f66138e63f'));
		} catch {
			toast.error($i18nText('admin.routes.invites.page.svelte.8f15d5e8ec'));
		}
	}

	async function revokeInvite(id: string) {
		try {
			await admin.revokeInvite(id);
			toast.success($i18nText('admin.routes.invites.page.svelte.8725169e4e'));
			await loadInvites();
		} catch {
			toast.error($i18nText('admin.routes.invites.page.svelte.7caad482b0'));
		}
	}

	function formatDate(date: string): string {
		return new Date(date).toLocaleDateString('en-US', {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	function formatRole(role: string): string {
		return role.replace('org_', '').replace(/^\w/, (c) => c.toUpperCase());
	}

	onMount(() => {
		void loadInvites();
		void listMailDomains()
			.then((list) => {
				domains = list;
				if (!domains.includes(newDomain)) newDomain = domains[0] ?? '';
			})
			.catch(() => (domains = []));
		// For the links of invitations that were made before: copied with the fingerprint too.
		void orgKeyFingerprint(session.user?.tenantId).then((print) => (orgFingerprint = print));
	});
</script>

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.invites.page.svelte.b9c828f4d8')}
		description={$i18nText('admin.routes.invites.page.svelte.d13f0eaed5')}
	/>

	<!-- Create invite -->
	<div
		class="mt-6 rounded-xl border p-5"
		style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
	>
		<div class="text-sm font-medium" style="color: var(--color-text-primary);">
			{$i18nText('admin.routes.invites.page.svelte.cd28aea28d')}
		</div>
		<p class="admin-help">{$i18nText('admin.routes.invites.page.svelte.16c7ca1ca1')}</p>
		<!-- One grid: the labels on a row, the controls on a row of one height, the help under
		     them. The domain belongs to the address, so it stands next to the name. -->
		<div class="invite-form">
			<label for="invite-email" class="invite-label invite-label-address"
				>{$i18nText('admin.routes.invites.page.svelte.be49a2ad13')}</label
			>
			<label for="invite-role" class="invite-label invite-label-role"
				>{$i18nText('admin.routes.invites.page.svelte.332ccccde9')}</label
			>
			<input
				id="invite-email"
				type="text"
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
				aria-describedby="invite-email-help"
				bind:value={newName}
				placeholder={$i18nText('invite.namePlaceholder')}
				class="invite-name"
			/>
			{#if domains.length > 1}
				<Select
					id="invite-domain"
					bind:value={newDomain}
					ariaLabel={$i18nText('invite.domain')}
					class="invite-domain text-sm"
					options={domains.map((d) => ({ value: d, label: `@${d}` }))}
				/>
			{:else}
				<span id="invite-domain" class="invite-domain text-sm">@{newDomain}</span>
			{/if}
			<Select
				id="invite-role"
				ariaDescribedby="invite-role-help"
				bind:value={newRole}
				class="invite-role text-sm"
				options={[
					{
						value: 'org_member',
						label: $i18nText('admin.routes.invites.page.svelte.4d525b51b0')
					},
					{ value: 'org_admin', label: $i18nText('admin.routes.invites.page.svelte.d57ae581a1') }
				]}
			/>
			<button
				onclick={createInvite}
				disabled={creating || !newName.trim() || !newDomain}
				class="invite-create flex items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-medium disabled:opacity-50"
				style="background-color: var(--color-accent); color: var(--color-text-inverse);"
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
				</svg>
				{creating
					? $i18nText('admin.routes.invites.page.svelte.f47e8c4866')
					: $i18nText('admin.routes.invites.page.svelte.1ff59eda37')}
			</button>
		</div>

		<p id="invite-email-help" class="admin-help">
			{$i18nText('invite.addressHelp')}
		</p>
		<p id="invite-role-help" class="admin-help">
			{$i18nText('admin.routes.invites.page.svelte.8454bc31bf')}
		</p>

		{#if lastCreatedLink}
			<div
				class="mt-4 flex items-center gap-2 rounded-lg p-3"
				style="background-color: var(--color-accent-subtle);"
			>
				<span
					class="min-w-0 flex-1 break-all select-all font-mono text-sm"
					style="color: var(--color-accent);">{lastCreatedLink}</span
				>
				<button
					onclick={() => copyLink(lastCreatedLink)}
					class="shrink-0 rounded p-1 hover:opacity-70"
					style="color: var(--color-accent);"
					title={$i18nText('admin.routes.invites.page.svelte.060eae5140')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_COPY} />
					</svg>
				</button>
			</div>
		{/if}
	</div>

	<!-- Pending invites -->
	<div class="mt-6">
		<div class="text-sm font-medium" style="color: var(--color-text-primary);">
			{$i18nText('admin.routes.invites.page.svelte.27313987cf')}
		</div>
		{#if loading}
			<div class="mt-3 text-sm" style="color: var(--color-text-tertiary);">
				{$i18nText('admin.routes.invites.page.svelte.6403514fc9')}
			</div>
		{:else if loadError}
			<div class="msg msg--error mt-6" role="alert">
				{loadError}
				<button class="btn btn--ghost" onclick={loadInvites}
					>{$i18nText('admin.routes.invites.page.svelte.acb487d79a')}</button
				>
			</div>
		{:else if invites.length === 0}
			<div class="mt-3 text-sm" style="color: var(--color-text-tertiary);">
				{$i18nText('admin.routes.invites.page.svelte.e9153d4c16')}
			</div>
		{:else}
			<div class="mt-3 space-y-2">
				{#each invites as invite}
					<div
						class="flex items-center gap-3 rounded-lg border px-4 py-3"
						style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
					>
						<div class="flex-1">
							<div class="text-sm" style="color: var(--color-text-primary);">
								{invite.email}
								<span class="ml-2 text-xs" style="color: var(--color-text-tertiary);"
									>({formatRole(invite.role)})</span
								>
							</div>
							<div class="text-xs" style="color: var(--color-text-tertiary);">
								{$i18nText('dynamic.6e7c9eb8382662df', {
									p0: String(formatDate(invite.expires_at))
								})}
							</div>
						</div>
						<button
							onclick={() => copyLink(invite.link)}
							class="rounded p-1 hover:opacity-70"
							style="color: var(--color-text-secondary);"
							title={$i18nText('admin.routes.invites.page.svelte.d045efacfe')}
						>
							<svg
								class="h-4 w-4"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_COPY} />
							</svg>
						</button>
						<button
							onclick={() => revokeInvite(invite.id)}
							class="rounded p-1 hover:opacity-70"
							style="color: var(--color-danger);"
							title={$i18nText('admin.routes.invites.page.svelte.9c8311f2c7')}
						>
							<svg
								class="h-4 w-4"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
							</svg>
						</button>
					</div>
				{/each}
			</div>
		{/if}
	</div>
</div>

<style>
	.invite-form {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto auto;
		grid-template-areas:
			'address-label address-label role-label .'
			'name domain role create';
		column-gap: 12px;
		row-gap: 4px;
		align-items: stretch;
		margin-top: 16px;
		max-width: 800px;
	}
	.invite-label {
		font-size: 12px;
		font-weight: 500;
		line-height: 18px;
		margin: 0;
		color: var(--color-text-tertiary);
	}
	.invite-label-address {
		grid-area: address-label;
	}
	.invite-label-role {
		grid-area: role-label;
	}
	.invite-name {
		grid-area: name;
		width: 100%;
		min-width: 0;
		outline: none;
	}
	.invite-form :global(.invite-domain) {
		grid-area: domain;
		align-self: stretch;
		/* Next to the name it belongs to, not a field of its own. */
		margin-left: -6px;
		/* The whole domain is shown; the name field gives way. */
		min-width: max-content;
		max-width: none;
	}
	.invite-form span:global(.invite-domain) {
		display: flex;
		align-items: center;
		color: var(--color-text-tertiary);
	}
	.invite-form :global(.invite-role) {
		grid-area: role;
	}
	.invite-create {
		grid-area: create;
		white-space: nowrap;
	}
	@media (max-width: 640px) {
		.invite-form {
			grid-template-columns: minmax(0, 1fr) auto;
			grid-template-areas:
				'address-label address-label'
				'name domain'
				'role-label role-label'
				'role role'
				'create create';
		}
		.invite-create {
			min-height: 36px;
			margin-top: 8px;
		}
	}
</style>
