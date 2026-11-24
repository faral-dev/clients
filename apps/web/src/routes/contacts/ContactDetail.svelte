<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { contactChoiceLabel } from '$lib/utils/contact-helpers.js';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import {
		ICON_STAR,
		ICON_PHONE,
		ICON_BUILDING,
		ICON_MAIL,
		ICON_CLOSE,
		ICON_COMPOSE,
		ICON_TRASH,
		ICON_HOME,
		ICON_CAKE,
		ICON_LINK,
		ICON_AT_SIGN,
		ICON_KEY,
		ICON_HEART
	} from '$lib/icons.js';
	import { contactPhotoSrc } from '$lib/stores/contact-photos.svelte.js';
	import type { Contact } from '$lib/api/types.js';
	import Avatar from '$lib/components/Avatar.svelte';
	import SafetyCode from '$lib/components/SafetyCode.svelte';

	let { contact, onedit }: { contact: Contact; onedit: () => void } = $props();

	let confirmDeleteOpen = $state(false);

	function contactInitials(c: Contact): string {
		const f = c.firstName?.[0] || '';
		const l = c.lastName?.[0] || '';
		if (f || l) return (f + l).toUpperCase();
		if (c.displayName) return c.displayName[0].toUpperCase();
		return '?';
	}

	async function handleToggleFavorite() {
		await contacts.toggleFavorite(contact.id);
	}

	function handleDeleteClick() {
		confirmDeleteOpen = true;
	}

	async function handleDeleteConfirm() {
		await contacts.deleteContact(contact.id);
		toast.success($i18nText('web.routes.contacts.ContactDetail.svelte.7d6194e9c7'));
	}

	function handleClose() {
		contacts.selectContact(null);
	}

	function allEmails(): { label: string; address: string }[] {
		if (!contact.emails) {
			return contact.email ? [{ label: '', address: contact.email }] : [];
		}
		return Object.entries(contact.emails).map(([, e]) => ({
			label:
				e.label ||
				(e.contexts
					? contactChoiceLabel('context', Object.keys(e.contexts)[0] ?? '', $i18nText)
					: '') ||
				'',
			address: e.address
		}));
	}

	function allPhones(): { label: string; number: string }[] {
		if (!contact.phones) {
			return contact.phone ? [{ label: '', number: contact.phone }] : [];
		}
		return Object.entries(contact.phones).map(([, p]) => ({
			label:
				p.label ||
				(p.contexts
					? contactChoiceLabel('context', Object.keys(p.contexts)[0] ?? '', $i18nText)
					: '') ||
				'',
			number: p.number
		}));
	}

	function formatAddress(addr: {
		components?: { kind: string; value: string }[];
		full?: string;
	}): string {
		if (addr.full) return addr.full;
		if (!addr.components) return '';
		return addr.components
			.filter((c) => c.value)
			.map((c) => c.value)
			.join(', ');
	}

	// '' until the photo is fetched and decrypted.
	const photoUrl = $derived(contactPhotoSrc(contact));

	// A colleague from the tenant directory has no card of their own: nothing to favourite,
	// edit or delete. The actions are hidden rather than shown failing. Writing to them is
	// already covered by the address in the body, which is a mailto link like any other.
	let isDirectory = $derived(contacts.isDirectoryContact(contact.id));
</script>

<div class="flex h-full flex-col" style="background-color: var(--color-pane-reader);">
	<!-- Header -->
	<div
		class="flex h-11 shrink-0 items-center justify-between border-b px-4"
		style="border-color: var(--color-border-primary);"
	>
		<span class="truncate text-sm font-medium" style="color: var(--color-text-primary);"
			>{contact.displayName ||
				$i18nText('web.routes.contacts.ContactDetail.svelte.5701cf1398')}</span
		>
		<div class="flex items-center gap-1">
			{#if !isDirectory}
				<button
					onclick={handleToggleFavorite}
					class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
					style="color: {contact.isFavorite
						? 'var(--color-warning)'
						: 'var(--color-text-tertiary)'};"
					title={contact.isFavorite
						? $i18nText('context.6176902d95bd5ce8')
						: $i18nText('context.87a12f9ec46abfa1')}
				>
					<svg
						class="h-4 w-4"
						fill={contact.isFavorite ? 'currentColor' : 'none'}
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
					</svg>
				</button>
				<button
					onclick={onedit}
					class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
					style="color: var(--color-text-tertiary);"
					title={$i18nText('web.routes.contacts.ContactDetail.svelte.2dda3ef121')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_COMPOSE} />
					</svg>
				</button>
				<button
					onclick={handleDeleteClick}
					class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
					style="color: var(--color-text-tertiary);"
					title={$i18nText('web.routes.contacts.ContactDetail.svelte.8818b4f03b')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
					</svg>
				</button>
			{/if}
			<button
				onclick={handleClose}
				class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.contacts.ContactDetail.svelte.ca07fcb2e5')}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
				</svg>
			</button>
		</div>
	</div>

	<!-- Content -->
	<div class="flex-1 overflow-y-auto px-6 py-6">
		<!-- Avatar + Name -->
		<div class="mb-6 flex items-center gap-4">
			<Avatar
				email={contact.email || ''}
				name={contact.displayName || ''}
				size={64}
				photoUrl={photoUrl || ''}
				initials={contactInitials(contact)}
			/>
			<div class="min-w-0">
				<h2 class="text-xl font-semibold" style="color: var(--color-text-primary);">
					{contact.displayName || $i18nText('web.routes.contacts.ContactDetail.svelte.c145cbeb7b')}
				</h2>
				{#if contact.jobTitle || contact.company}
					<p class="text-sm" style="color: var(--color-text-secondary);">
						{contact.jobTitle}{contact.jobTitle && contact.company
							? $i18nText('context.5a0b29c0f93a5b17')
							: ''}{contact.company}
					</p>
				{/if}
				{#if isDirectory}
					<p class="text-xs" style="color: var(--color-text-tertiary);">
						{$i18nText('web.routes.contacts.ContactDetail.svelte.e543d8c431')}
					</p>
				{/if}
			</div>
		</div>

		<!-- Contact details -->
		<div class="space-y-5">
			<!-- Emails -->
			{#if allEmails().length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.b72201791d')}
					</h3>
					<div class="space-y-1.5">
						{#each allEmails() as email}
							<div class="flex items-center gap-3">
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MAIL} />
								</svg>
								<a href="mailto:{email.address}" class="text-sm" style="color: var(--color-accent);"
									>{email.address}</a
								>
								{#if email.label}
									<span class="text-xs" style="color: var(--color-text-tertiary);"
										>{email.label}</span
									>
								{/if}
							</div>
							<!-- Out of the way: a small link, nothing shown or looked up until it is used. -->
							<SafetyCode email={email.address} />
						{/each}
					</div>
				</div>
			{/if}

			<!-- Phones -->
			{#if allPhones().length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.fc344bd2ff')}
					</h3>
					<div class="space-y-1.5">
						{#each allPhones() as phone}
							<div class="flex items-center gap-3">
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PHONE} />
								</svg>
								<span class="text-sm" style="color: var(--color-text-primary);">{phone.number}</span
								>
								{#if phone.label}
									<span class="text-xs" style="color: var(--color-text-tertiary);"
										>{phone.label}</span
									>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Company -->
			{#if contact.company}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.9a36286872')}
					</h3>
					<div class="flex items-center gap-3">
						<svg
							class="h-4 w-4 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="1.8"
							viewBox="0 0 24 24"
							style="color: var(--color-text-tertiary);"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_BUILDING} />
						</svg>
						<span class="text-sm" style="color: var(--color-text-primary);">{contact.company}</span>
					</div>
				</div>
			{/if}

			<!-- Addresses -->
			{#if contact.addresses && Object.keys(contact.addresses).length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.06a99ef91a')}
					</h3>
					<div class="space-y-2">
						{#each Object.values(contact.addresses) as addr}
							<div class="flex items-start gap-3">
								<svg
									class="mt-0.5 h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_HOME} />
								</svg>
								<div>
									<span class="text-sm" style="color: var(--color-text-primary);"
										>{formatAddress(addr)}</span
									>
									{#if addr.contexts}
										<span class="ml-2 text-xs" style="color: var(--color-text-tertiary);"
											>{Object.keys(addr.contexts)
												.map((context) => contactChoiceLabel('context', context, $i18nText))
												.join(', ')}</span
										>
									{/if}
								</div>
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Anniversaries -->
			{#if contact.anniversaries && Object.keys(contact.anniversaries).length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.9073438933')}
					</h3>
					<div class="space-y-1.5">
						{#each Object.values(contact.anniversaries) as ann}
							<div class="flex items-center gap-3">
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CAKE} />
								</svg>
								<span class="text-sm" style="color: var(--color-text-primary);">{ann.date}</span>
								<span class="text-xs" style="color: var(--color-text-tertiary);"
									>{ann.kind
										? contactChoiceLabel('anniversary', ann.kind, $i18nText)
										: ann.label || ''}</span
								>
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Links -->
			{#if contact.links && Object.keys(contact.links).length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.ec81909956')}
					</h3>
					<div class="space-y-1.5">
						{#each Object.values(contact.links) as lnk}
							<div class="flex items-center gap-3">
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_LINK} />
								</svg>
								<a
									href={lnk.uri}
									target="_blank"
									rel="noopener noreferrer"
									class="text-sm"
									style="color: var(--color-accent);">{lnk.label || lnk.uri}</a
								>
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Online Services -->
			{#if contact.onlineServices && Object.keys(contact.onlineServices).length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.f2e958fed6')}
					</h3>
					<div class="space-y-1.5">
						{#each Object.values(contact.onlineServices) as svc}
							<div class="flex items-center gap-3">
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_AT_SIGN} />
								</svg>
								<span class="text-sm" style="color: var(--color-text-primary);"
									>{svc.user || svc.uri}</span
								>
								{#if svc.service}
									<span class="text-xs" style="color: var(--color-text-tertiary);"
										>{svc.service}</span
									>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Related Contacts -->
			{#if contact.relatedTo && Object.keys(contact.relatedTo).length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.af6b14bbf3')}
					</h3>
					<div class="space-y-1.5">
						{#each Object.entries(contact.relatedTo) as [key, rel]}
							<div class="flex items-center gap-3">
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_HEART} />
								</svg>
								<span class="text-sm" style="color: var(--color-text-primary);">{key}</span>
								{#if rel.relation}
									<span class="text-xs" style="color: var(--color-text-tertiary);"
										>{Object.keys(rel.relation)
											.map((type) => contactChoiceLabel('relation', type, $i18nText))
											.join(', ')}</span
									>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Crypto Keys -->
			{#if contact.cryptoKeys && Object.keys(contact.cryptoKeys).length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.4dfa8932ec')}
					</h3>
					<div class="space-y-1.5">
						{#each Object.values(contact.cryptoKeys) as ck}
							<div class="flex items-center gap-3">
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.8"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_KEY} />
								</svg>
								<span class="text-sm font-mono break-all" style="color: var(--color-text-primary);"
									>{ck.uri}</span
								>
							</div>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Groups -->
			{#if contact.categories?.length > 0}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.80cb985281')}
					</h3>
					<div class="flex flex-wrap gap-1.5">
						{#each contact.categories as cat}
							<span
								class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
								style="background-color: var(--color-bg-secondary); color: var(--color-text-secondary);"
							>
								<span
									class="inline-block h-2 w-2 rounded-full"
									style="background-color: {contacts.groupColor(cat)};"
								></span>
								{cat}
							</span>
						{/each}
					</div>
				</div>
			{/if}

			<!-- Notes -->
			{#if contact.notes}
				<div>
					<h3
						class="mb-2 text-xs font-semibold uppercase tracking-wide"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.contacts.ContactDetail.svelte.de3792cb80')}
					</h3>
					<p class="whitespace-pre-wrap text-sm" style="color: var(--color-text-secondary);">
						{contact.notes}
					</p>
				</div>
			{/if}
		</div>
	</div>
</div>

<ConfirmDialog
	bind:open={confirmDeleteOpen}
	title={$i18nText('web.routes.contacts.ContactDetail.svelte.42f9d7eb87')}
	message={$i18nText('bound.93d886e549ad581cc02e.3', {
		p0: String(contact.displayName || $i18nText('fallback.context.4'))
	})}
	confirmLabel={$i18nText('web.routes.contacts.ContactDetail.svelte.aee8cd5e5e')}
	onconfirm={handleDeleteConfirm}
/>
