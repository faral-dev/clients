<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, onDestroy, untrack } from 'svelte';
	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import {
		ICON_CLOSE,
		ICON_PLUS,
		ICON_STAR,
		ICON_CAKE,
		ICON_LINK,
		ICON_AT_SIGN,
		ICON_KEY,
		ICON_CAMERA,
		ICON_HOME,
		ICON_CHEVRON_UP,
		ICON_CHEVRON_DOWN,
		ICON_HEART
	} from '$lib/icons.js';
	import type {
		Contact,
		ContactEmail,
		ContactPhone,
		ContactOrganization,
		ContactTitle,
		ContactAddress,
		ContactAnniversary,
		ContactLink,
		ContactOnlineService,
		ContactRelation,
		ContactCryptoKey,
		ContactMedia
	} from '$lib/api/types.js';
	import { uploadContactPhoto } from '$lib/api/contacts.js';
	import { encryptContactPhoto } from '$lib/vault/contact-crypto.js';
	import { contactPhotoSrc } from '$lib/stores/contact-photos.svelte.js';
	import {
		nextMapKey,
		resizeImage,
		EMAIL_CONTEXTS,
		PHONE_CONTEXTS,
		ADDRESS_CONTEXTS,
		RELATION_TYPES,
		ANNIVERSARY_KINDS,
		ONLINE_SERVICES,
		contactChoiceLabel,
		type ContactChoiceKind
	} from '$lib/utils/contact-helpers.js';
	import ChipInput from '$lib/components/ChipInput.svelte';
	import Select from '@faral/ui/Select.svelte';
	import { COUNTRIES } from '$lib/utils/countries.js';

	let {
		contact = null,
		onclose
	}: {
		contact?: Contact | null;
		onclose: () => void;
	} = $props();

	let saving = $state(false);

	// The form edits a snapshot of the contact taken when it opens. Later
	// changes to the prop must not reset fields the user is editing.
	const initial = untrack(() => contact);
	const isEdit = !!initial;
	const uid = $props.id();

	// Deep-copy helper that works with Svelte 5 proxied $state objects
	function clone<T>(obj: T): T {
		return JSON.parse(JSON.stringify(obj));
	}

	// Listen for Ctrl+Enter save command from keyboard shortcuts
	function handleSaveCommand() {
		handleSave();
	}
	onMount(() => {
		window.addEventListener('contact-save', handleSaveCommand);
	});
	onDestroy(() => {
		window.removeEventListener('contact-save', handleSaveCommand);
	});

	// Name fields
	let firstName = $state(initial?.firstName ?? '');
	let lastName = $state(initial?.lastName ?? '');

	// Multi-value maps (initialize from contact or empty)
	let emails = $state<Record<string, ContactEmail>>(
		initial?.emails && Object.keys(initial.emails).length > 0
			? clone(initial.emails)
			: initial?.email
				? { e1: { address: initial.email, pref: 1 } }
				: { e1: { address: '', pref: 1 } }
	);
	let phones = $state<Record<string, ContactPhone>>(
		initial?.phones && Object.keys(initial.phones).length > 0
			? clone(initial.phones)
			: initial?.phone
				? { p1: { number: initial.phone } }
				: {}
	);
	let organizations = $state<Record<string, ContactOrganization>>(
		initial?.organizations && Object.keys(initial.organizations).length > 0
			? clone(initial.organizations)
			: initial?.company
				? { o1: { name: initial.company } }
				: {}
	);
	let titles = $state<Record<string, ContactTitle>>(
		initial?.titles && Object.keys(initial.titles).length > 0
			? clone(initial.titles)
			: initial?.jobTitle
				? { t1: { name: initial.jobTitle } }
				: {}
	);
	let addresses = $state<Record<string, ContactAddress>>(
		initial?.addresses ? clone(initial.addresses) : {}
	);
	let anniversaries = $state<Record<string, ContactAnniversary>>(
		initial?.anniversaries ? clone(initial.anniversaries) : {}
	);
	let links = $state<Record<string, ContactLink>>(initial?.links ? clone(initial.links) : {});
	let onlineServices = $state<Record<string, ContactOnlineService>>(
		initial?.onlineServices ? clone(initial.onlineServices) : {}
	);
	let relatedTo = $state<Record<string, ContactRelation>>(
		initial?.relatedTo ? clone(initial.relatedTo) : {}
	);
	let cryptoKeys = $state<Record<string, ContactCryptoKey>>(
		initial?.cryptoKeys ? clone(initial.cryptoKeys) : {}
	);
	let media = $state<Record<string, ContactMedia>>(initial?.media ? clone(initial.media) : {});

	// Categories / groups
	let categories = $state<string[]>(initial?.categories?.filter((c) => c !== 'Favorites') ?? []);
	let isFavorite = $state(initial?.isFavorite ?? false);

	// Notes
	let notes = $state(initial?.notes ?? '');

	// Photo
	// The photo the contact already has, once it is decrypted. A newly chosen photo replaces it.
	const existingPhotoUrl = $derived(contactPhotoSrc(initial));
	let chosenPhoto = $state<string | null>(null);
	const photoPreview = $derived(chosenPhoto ?? (existingPhotoUrl || null));
	let photoBlobId = $state<string | null>(null);

	// Progressive disclosure
	let showMore = $state(
		untrack(
			() =>
				Object.keys(addresses).length > 0 ||
				Object.keys(anniversaries).length > 0 ||
				Object.keys(links).length > 0 ||
				Object.keys(onlineServices).length > 0 ||
				Object.keys(relatedTo).length > 0 ||
				Object.keys(cryptoKeys).length > 0
		)
	);

	// All existing group names for ChipInput suggestions
	let allGroupNames = $derived(contacts.groups.map((g) => g.name));

	// --- Add/remove helpers ---
	function addEmail() {
		emails = { ...emails, [nextMapKey('e', emails)]: { address: '' } };
	}
	function removeEmail(key: string) {
		const { [key]: _, ...rest } = emails;
		emails = rest;
	}
	function addPhone() {
		phones = { ...phones, [nextMapKey('p', phones)]: { number: '' } };
	}
	function removePhone(key: string) {
		const { [key]: _, ...rest } = phones;
		phones = rest;
	}
	function addAddress() {
		addresses = {
			...addresses,
			[nextMapKey('a', addresses)]: {
				components: [
					{ kind: 'name', value: '' },
					{ kind: 'number', value: '' },
					{ kind: 'locality', value: '' },
					{ kind: 'postcode', value: '' },
					{ kind: 'country', value: '' }
				]
			}
		};
	}
	function removeAddress(key: string) {
		const { [key]: _, ...rest } = addresses;
		addresses = rest;
	}
	function addAnniversary() {
		anniversaries = {
			...anniversaries,
			[nextMapKey('an', anniversaries)]: { kind: 'birth', date: '' }
		};
	}
	function removeAnniversary(key: string) {
		const { [key]: _, ...rest } = anniversaries;
		anniversaries = rest;
	}
	function addLink() {
		links = { ...links, [nextMapKey('l', links)]: { uri: '' } };
	}
	function removeLink(key: string) {
		const { [key]: _, ...rest } = links;
		links = rest;
	}
	function addOnlineService() {
		onlineServices = {
			...onlineServices,
			[nextMapKey('os', onlineServices)]: { service: '', user: '' }
		};
	}
	function removeOnlineService(key: string) {
		const { [key]: _, ...rest } = onlineServices;
		onlineServices = rest;
	}
	function addRelation() {
		relatedTo = { ...relatedTo, [nextMapKey('r', relatedTo)]: { relation: { friend: true } } };
	}
	function removeRelation(key: string) {
		const { [key]: _, ...rest } = relatedTo;
		relatedTo = rest;
	}
	function addCryptoKey() {
		cryptoKeys = { ...cryptoKeys, [nextMapKey('ck', cryptoKeys)]: { uri: '' } };
	}
	function removeCryptoKey(key: string) {
		const { [key]: _, ...rest } = cryptoKeys;
		cryptoKeys = rest;
	}

	// --- Photo upload ---
	let fileInput: HTMLInputElement;
	async function handlePhotoSelect(e: Event) {
		const input = e.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		try {
			const resized = await resizeImage(file, 500, 500);
			// Encrypted before it is uploaded. Without the key this throws and nothing is sent.
			const sealed = await encryptContactPhoto(new Uint8Array(await resized.arrayBuffer()));
			const result = await uploadContactPhoto(
				new File([sealed], 'photo', { type: 'application/octet-stream' })
			);
			photoBlobId = result.blobId;
			chosenPhoto = URL.createObjectURL(resized);
		} catch {
			toast.error($i18nText('web.routes.contacts.ContactForm.svelte.4f0fa70508'));
		}
	}

	// --- Clean empty entries from maps ---
	// Returns cleaned map, empty map {}, or null (for clearing on update).

	function cleanMap<T>(
		map: Record<string, T>,
		isEmpty: (v: T) => boolean
	): Record<string, T> | null {
		const cleaned: Record<string, T> = {};
		for (const [k, v] of Object.entries(map)) {
			if (!isEmpty(v)) cleaned[k] = v;
		}
		return Object.keys(cleaned).length > 0 ? cleaned : null;
	}

	// --- Save ---
	async function handleSave() {
		if (
			!firstName.trim() &&
			!lastName.trim() &&
			!Object.values(emails).some((e) => e.address?.trim())
		) {
			toast.error($i18nText('web.routes.contacts.ContactForm.svelte.1894f32284'));
			return;
		}
		saving = true;
		try {
			const cats = [...categories];
			if (isFavorite) cats.push('Favorites');

			// Build media map with photo if uploaded
			let mediaMap = cleanMap(media, (m) => !m.uri);
			if (photoBlobId) {
				mediaMap = {
					...mediaMap,
					photo: { uri: `blob:${photoBlobId}`, kind: 'photo', mediaType: 'image/jpeg' }
				};
			}

			const cleanedEmails = cleanMap(emails, (e) => !e.address?.trim());
			const cleanedPhones = cleanMap(phones, (p) => !p.number?.trim());
			const cleanedOrgs = cleanMap(organizations, (o) => !o.name?.trim());
			const cleanedTitles = cleanMap(titles, (t) => !t.name?.trim());
			const cleanedAddresses = cleanMap(
				addresses,
				(a) => !a.full && (!a.components || a.components.every((c) => !c.value?.trim()))
			);
			const cleanedAnniversaries = cleanMap(anniversaries, (a) => !a.date?.trim());
			const cleanedLinks = cleanMap(links, (l) => !l.uri?.trim());
			const cleanedOnline = cleanMap(onlineServices, (s) => !s.user?.trim() && !s.uri?.trim());
			const cleanedRelated = cleanMap(relatedTo, () => false);
			const cleanedCrypto = cleanMap(cryptoKeys, (k) => !k.uri?.trim());

			// For creates, omit null fields. For edits, include them to clear values.
			const payload: Record<string, any> = {
				firstName: firstName.trim(),
				lastName: lastName.trim(),
				notes: notes.trim(),
				categories: cats,
				isFavorite
			};
			if (cleanedEmails || isEdit) payload.emails = cleanedEmails;
			if (cleanedPhones || isEdit) payload.phones = cleanedPhones;
			if (cleanedOrgs || isEdit) payload.organizations = cleanedOrgs;
			if (cleanedTitles || isEdit) payload.titles = cleanedTitles;
			if (cleanedAddresses || isEdit) payload.addresses = cleanedAddresses;
			if (cleanedAnniversaries || isEdit) payload.anniversaries = cleanedAnniversaries;
			if (cleanedLinks || isEdit) payload.links = cleanedLinks;
			if (cleanedOnline || isEdit) payload.onlineServices = cleanedOnline;
			if (cleanedRelated || isEdit) payload.relatedTo = cleanedRelated;
			if (cleanedCrypto || isEdit) payload.cryptoKeys = cleanedCrypto;
			if (mediaMap || isEdit) payload.media = mediaMap;

			if (isEdit && contact) {
				await contacts.updateContact(contact.id, payload);
				toast.success($i18nText('web.routes.contacts.ContactForm.svelte.2724a6ad10'));
			} else {
				await contacts.createContact(payload);
				toast.success($i18nText('web.routes.contacts.ContactForm.svelte.81ee6931f5'));
			}
			onclose();
		} catch {
			toast.error($i18nText('web.routes.contacts.ContactForm.svelte.4563a96f76'));
		} finally {
			saving = false;
		}
	}

	// Helper to get first relation type from a relation map
	/**
	 * Options for a dropdown, after an optional empty first choice. The value is what is stored;
	 * the label is its translated name, or the value itself when it has none (a product name).
	 */
	function choices(
		values: readonly string[],
		empty?: string,
		kind?: ContactChoiceKind
	): { value: string; label: string }[] {
		const list = values.map((value) => ({
			value,
			label: kind ? contactChoiceLabel(kind, value, $i18nText) : value
		}));
		return empty === undefined ? list : [{ value: '', label: empty }, ...list];
	}

	function firstRelationType(rel: ContactRelation): string {
		if (!rel.relation) return 'friend';
		return Object.keys(rel.relation)[0] || 'friend';
	}
</script>

<div class="flex h-full flex-col" style="background-color: var(--color-pane-reader);">
	<!-- Header -->
	<div
		class="flex h-11 shrink-0 items-center justify-between border-b px-4"
		style="border-color: var(--color-border-primary);"
	>
		<span class="text-sm font-medium" style="color: var(--color-text-primary);">
			{isEdit ? $i18nText('context.c49b2475905b5565') : $i18nText('context.238db33162039221')}
		</span>
		<div class="flex items-center gap-1">
			<button
				type="button"
				onclick={() => (isFavorite = !isFavorite)}
				class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
				style="color: {isFavorite ? 'var(--color-warning)' : 'var(--color-text-tertiary)'};"
				title={isFavorite
					? $i18nText('context.eef1002c09e45a88')
					: $i18nText('context.9bbf18dd7a268a2a')}
			>
				<svg
					class="h-4 w-4"
					fill={isFavorite ? 'currentColor' : 'none'}
					stroke="currentColor"
					stroke-width="1.8"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
				</svg>
			</button>
			<button
				onclick={onclose}
				class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.contacts.ContactForm.svelte.7b3d2200ec')}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
				</svg>
			</button>
		</div>
	</div>

	<!-- Form -->
	<div class="flex-1 overflow-y-auto px-6 py-5">
		<div class="mx-auto max-w-xl space-y-5">
			<!-- Photo + Name row -->
			<div class="flex items-start gap-4">
				<!-- Clickable avatar -->
				<button
					type="button"
					onclick={() => fileInput.click()}
					class="group relative flex h-16 w-16 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full"
					style="background-color: var(--color-bg-tertiary);"
					title={$i18nText('web.routes.contacts.ContactForm.svelte.6d8ce7897d')}
					aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.cdcd3a566b')}
				>
					{#if photoPreview}
						<img src={photoPreview} alt="" class="h-full w-full object-cover" />
					{:else}
						<svg
							class="h-6 w-6"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							viewBox="0 0 24 24"
							style="color: var(--color-text-tertiary);"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CAMERA} />
						</svg>
					{/if}
					<div
						class="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 opacity-0 transition-opacity group-hover:opacity-100"
					>
						<svg
							class="h-5 w-5 text-white"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CAMERA} />
						</svg>
					</div>
				</button>
				<input
					type="file"
					accept="image/*"
					class="hidden"
					bind:this={fileInput}
					onchange={handlePhotoSelect}
				/>

				<div class="grid flex-1 grid-cols-2 gap-3">
					<div>
						<label
							class="mb-1 block text-xs font-medium"
							style="color: var(--color-text-tertiary);"
							for="{uid}-first"
							>{$i18nText('web.routes.contacts.ContactForm.svelte.8a81a44a13')}</label
						>
						<input
							id="{uid}-first"
							type="text"
							bind:value={firstName}
							class="w-full rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
							style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
							placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.3cd9fb3636')}
						/>
					</div>
					<div>
						<label
							class="mb-1 block text-xs font-medium"
							style="color: var(--color-text-tertiary);"
							for="{uid}-last"
							>{$i18nText('web.routes.contacts.ContactForm.svelte.cd6276efbd')}</label
						>
						<input
							id="{uid}-last"
							type="text"
							bind:value={lastName}
							class="w-full rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
							style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
							placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.af34c623bc')}
						/>
					</div>
				</div>
			</div>

			<!-- Company + Job Title -->
			<div class="grid grid-cols-2 gap-3">
				<div>
					<label
						class="mb-1 block text-xs font-medium"
						style="color: var(--color-text-tertiary);"
						for="{uid}-company"
						>{$i18nText('web.routes.contacts.ContactForm.svelte.394a66370d')}</label
					>
					<input
						id="{uid}-company"
						type="text"
						value={Object.values(organizations)[0]?.name ?? ''}
						oninput={(e) => {
							const key = Object.keys(organizations)[0] || 'o1';
							organizations = {
								...organizations,
								[key]: { ...organizations[key], name: (e.target as HTMLInputElement).value }
							};
						}}
						class="w-full rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
						style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
						placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.cc912549e6')}
					/>
				</div>
				<div>
					<label
						class="mb-1 block text-xs font-medium"
						style="color: var(--color-text-tertiary);"
						for="{uid}-title"
						>{$i18nText('web.routes.contacts.ContactForm.svelte.3972970a1f')}</label
					>
					<input
						id="{uid}-title"
						type="text"
						value={Object.values(titles)[0]?.name ?? ''}
						oninput={(e) => {
							const key = Object.keys(titles)[0] || 't1';
							titles = {
								...titles,
								[key]: { ...titles[key], name: (e.target as HTMLInputElement).value }
							};
						}}
						class="w-full rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
						style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
						placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.18b511c663')}
					/>
				</div>
			</div>

			<!-- Emails (multi-value) -->
			<div>
				<div class="mb-1.5 flex items-center justify-between">
					<span
						id="{uid}-emails"
						class="text-xs font-medium"
						style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.contacts.ContactForm.svelte.725f9bc6ec')}</span
					>
					<button
						type="button"
						onclick={addEmail}
						class="flex cursor-pointer items-center gap-1 text-xs"
						style="color: var(--color-accent);"
					>
						<svg
							class="h-3 w-3"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
						>
						{$i18nText('web.routes.contacts.ContactForm.svelte.ca7310fc56')}
					</button>
				</div>
				<div class="space-y-2" role="group" aria-labelledby="{uid}-emails">
					{#each Object.entries(emails) as [key, em] (key)}
						<div class="flex items-center gap-2">
							<input
								type="email"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.a425dea79f')}
								value={em.address}
								oninput={(e) => {
									emails = {
										...emails,
										[key]: { ...em, address: (e.target as HTMLInputElement).value }
									};
								}}
								class="flex-1 rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
								placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.1a1ca54b7d')}
							/>
							<Select
								ariaLabel={$i18nText('web.routes.contacts.ContactForm.svelte.24d57e17fe')}
								value={Object.keys(em.contexts ?? {})[0] ?? ''}
								onchange={(ctx) => {
									emails = {
										...emails,
										[key]: { ...em, contexts: ctx ? { [ctx]: true } : undefined }
									};
								}}
								class="text-xs"
								options={choices(
									EMAIL_CONTEXTS,
									$i18nText('web.routes.contacts.ContactForm.svelte.0c9af8074a'),
									'context'
								)}
							/>
							{#if Object.keys(emails).length > 1}
								<button
									type="button"
									onclick={() => removeEmail(key)}
									class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
									style="color: var(--color-text-tertiary);"
									title={$i18nText('web.routes.contacts.ContactForm.svelte.6291fc5e09')}
									aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.06bed0d116')}
								>
									<svg
										class="h-3.5 w-3.5"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
										><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
									>
								</button>
							{/if}
						</div>
					{/each}
				</div>
			</div>

			<!-- Phones (multi-value) -->
			<div>
				<div class="mb-1.5 flex items-center justify-between">
					<span
						id="{uid}-phones"
						class="text-xs font-medium"
						style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.contacts.ContactForm.svelte.a854ab450c')}</span
					>
					<button
						type="button"
						onclick={addPhone}
						class="flex cursor-pointer items-center gap-1 text-xs"
						style="color: var(--color-accent);"
					>
						<svg
							class="h-3 w-3"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
						>
						{$i18nText('web.routes.contacts.ContactForm.svelte.fcc624012c')}
					</button>
				</div>
				<div class="space-y-2" role="group" aria-labelledby="{uid}-phones">
					{#each Object.entries(phones) as [key, ph] (key)}
						<div class="flex items-center gap-2">
							<input
								type="tel"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.51ede03d30')}
								value={ph.number}
								oninput={(e) => {
									phones = {
										...phones,
										[key]: { ...ph, number: (e.target as HTMLInputElement).value }
									};
								}}
								class="flex-1 rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
								placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.0e041f49eb')}
							/>
							<Select
								ariaLabel={$i18nText('web.routes.contacts.ContactForm.svelte.e55b72b6e8')}
								value={Object.keys(ph.contexts ?? {})[0] ?? ''}
								onchange={(ctx) => {
									phones = {
										...phones,
										[key]: { ...ph, contexts: ctx ? { [ctx]: true } : undefined }
									};
								}}
								class="text-xs"
								options={choices(
									PHONE_CONTEXTS,
									$i18nText('web.routes.contacts.ContactForm.svelte.e0d2e494c7'),
									'context'
								)}
							/>
							<button
								type="button"
								onclick={() => removePhone(key)}
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.contacts.ContactForm.svelte.5f0f3d8887')}
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.5b552b6351')}
							>
								<svg
									class="h-3.5 w-3.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
								>
							</button>
						</div>
					{/each}
				</div>
			</div>

			<!-- Groups (ChipInput) -->
			<div role="group" aria-labelledby="{uid}-groups">
				<span
					id="{uid}-groups"
					class="mb-1.5 block text-xs font-medium"
					style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.contacts.ContactForm.svelte.7bd8adee97')}</span
				>
				<ChipInput
					values={categories}
					options={allGroupNames}
					placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.b6c9ef292e')}
					allowCreate={true}
					onchange={(v) => (categories = v)}
				/>
			</div>

			<!-- Notes -->
			<div>
				<label
					class="mb-1 block text-xs font-medium"
					style="color: var(--color-text-tertiary);"
					for="{uid}-notes">{$i18nText('web.routes.contacts.ContactForm.svelte.89d3b445dd')}</label
				>
				<textarea
					id="{uid}-notes"
					bind:value={notes}
					class="min-h-16 w-full rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
					style="border-color: var(--color-border-primary); color: var(--color-text-primary); resize: vertical;"
					placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.fe22f358f0')}
				></textarea>
			</div>

			<!-- Show more toggle -->
			<button
				type="button"
				onclick={() => (showMore = !showMore)}
				class="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border py-2 text-xs font-medium"
				style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
			>
				{showMore ? $i18nText('context.c2241adaa0f29350') : $i18nText('context.c6111351f71342f2')}
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d={showMore ? ICON_CHEVRON_UP : ICON_CHEVRON_DOWN}
					/>
				</svg>
			</button>

			{#if showMore}
				<!-- Addresses -->
				<div role="group" aria-labelledby="{uid}-addresses">
					<div class="mb-1.5 flex items-center justify-between">
						<span
							id="{uid}-addresses"
							class="flex items-center gap-1.5 text-xs font-medium"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_HOME} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.3586d414a0')}
						</span>
						<button
							type="button"
							onclick={addAddress}
							class="flex cursor-pointer items-center gap-1 text-xs"
							style="color: var(--color-accent);"
						>
							<svg
								class="h-3 w-3"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.c2fde3b629')}
						</button>
					</div>
					{#each Object.entries(addresses) as [key, addr] (key)}
						<div
							class="mb-3 rounded-md border p-3"
							style="border-color: var(--color-border-primary);"
						>
							<div class="mb-2 flex items-center justify-between">
								<Select
									ariaLabel={$i18nText('web.routes.contacts.ContactForm.svelte.c4cec98217')}
									value={Object.keys(addr.contexts ?? {})[0] ?? ''}
									onchange={(ctx) => {
										addresses = {
											...addresses,
											[key]: { ...addr, contexts: ctx ? { [ctx]: true } : undefined }
										};
									}}
									class="text-xs"
									options={choices(
										ADDRESS_CONTEXTS,
										$i18nText('web.routes.contacts.ContactForm.svelte.d68a23165f'),
										'context'
									)}
								/>
								<button
									type="button"
									onclick={() => removeAddress(key)}
									class="flex h-6 w-6 cursor-pointer items-center justify-center rounded"
									style="color: var(--color-text-tertiary);"
									title={$i18nText('web.routes.contacts.ContactForm.svelte.b7756fbabe')}
									aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.a657d22bbc')}
								>
									<svg
										class="h-3.5 w-3.5"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
										><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
									>
								</button>
							</div>
							<div class="space-y-2">
								{#each addr.components ?? [] as comp, ci}
									{@const label =
										{
											name: $i18nText('address.part.name'),
											number: $i18nText('address.part.number'),
											block: $i18nText('address.part.block'),
											locality: $i18nText('address.part.locality'),
											district: $i18nText('address.part.district'),
											region: $i18nText('address.part.region'),
											postcode: $i18nText('address.part.postcode'),
											country: $i18nText('address.part.country'),
											building: $i18nText('address.part.building'),
											floor: $i18nText('address.part.floor'),
											apartment: $i18nText('address.part.apartment'),
											room: $i18nText('address.part.room')
										}[comp.kind] || comp.kind}
									<div class="flex items-center gap-2">
										<span class="w-16 text-right text-xs" style="color: var(--color-text-tertiary);"
											>{label}</span
										>
										{#if comp.kind === 'country'}
											<Select
												ariaLabel={label}
												value={comp.value}
												onchange={(country) => {
													const comps = [...(addr.components ?? [])];
													comps[ci] = { ...comps[ci], value: country };
													addresses = { ...addresses, [key]: { ...addr, components: comps } };
												}}
												class="flex-1 text-sm"
												options={[
													{
														value: '',
														label: $i18nText('web.routes.contacts.ContactForm.svelte.13497dc3ff')
													},
													...COUNTRIES.map((c) => ({ value: c.name, label: c.name, icon: c.flag }))
												]}
											/>
										{:else}
											<input
												type="text"
												aria-label={label}
												value={comp.value}
												oninput={(e) => {
													const comps = [...(addr.components ?? [])];
													comps[ci] = { ...comps[ci], value: (e.target as HTMLInputElement).value };
													addresses = { ...addresses, [key]: { ...addr, components: comps } };
												}}
												class="flex-1 rounded-md border bg-transparent px-2 py-1.5 text-sm outline-none"
												style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
												placeholder={label}
											/>
										{/if}
									</div>
								{/each}
							</div>
						</div>
					{/each}
				</div>

				<!-- Anniversaries -->
				<div role="group" aria-labelledby="{uid}-anniversaries">
					<div class="mb-1.5 flex items-center justify-between">
						<span
							id="{uid}-anniversaries"
							class="flex items-center gap-1.5 text-xs font-medium"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CAKE} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.37d0680f89')}
						</span>
						<button
							type="button"
							onclick={addAnniversary}
							class="flex cursor-pointer items-center gap-1 text-xs"
							style="color: var(--color-accent);"
						>
							<svg
								class="h-3 w-3"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.e003e96193')}
						</button>
					</div>
					{#each Object.entries(anniversaries) as [key, ann] (key)}
						<div class="mb-2 flex items-center gap-2">
							<Select
								ariaLabel={$i18nText('web.routes.contacts.ContactForm.svelte.19eb9d04d3')}
								value={ann.kind ?? 'birth'}
								onchange={(kind) => {
									anniversaries = { ...anniversaries, [key]: { ...ann, kind } };
								}}
								class="text-xs"
								options={choices(ANNIVERSARY_KINDS, undefined, 'anniversary')}
							/>
							<input
								type="date"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.735b7fb0fe')}
								value={ann.date ?? ''}
								oninput={(e) => {
									anniversaries = {
										...anniversaries,
										[key]: { ...ann, date: (e.target as HTMLInputElement).value }
									};
								}}
								class="flex-1 rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
							/>
							<button
								type="button"
								onclick={() => removeAnniversary(key)}
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.contacts.ContactForm.svelte.88f4642cb8')}
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.c74fe2c726')}
							>
								<svg
									class="h-3.5 w-3.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
								>
							</button>
						</div>
					{/each}
				</div>

				<!-- Links -->
				<div role="group" aria-labelledby="{uid}-links">
					<div class="mb-1.5 flex items-center justify-between">
						<span
							id="{uid}-links"
							class="flex items-center gap-1.5 text-xs font-medium"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_LINK} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.be06569eba')}
						</span>
						<button
							type="button"
							onclick={addLink}
							class="flex cursor-pointer items-center gap-1 text-xs"
							style="color: var(--color-accent);"
						>
							<svg
								class="h-3 w-3"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.85c4718a5e')}
						</button>
					</div>
					{#each Object.entries(links) as [key, lnk] (key)}
						<div class="mb-2 flex items-center gap-2">
							<input
								type="url"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.d7c8d3e7a0')}
								value={lnk.uri ?? ''}
								oninput={(e) => {
									links = {
										...links,
										[key]: { ...lnk, uri: (e.target as HTMLInputElement).value }
									};
								}}
								class="flex-1 rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
								placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.ff45b89896')}
							/>
							<input
								type="text"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.b9a9d243f4')}
								value={lnk.label ?? ''}
								oninput={(e) => {
									links = {
										...links,
										[key]: { ...lnk, label: (e.target as HTMLInputElement).value }
									};
								}}
								class="w-24 rounded-md border bg-transparent px-2 py-2 text-xs outline-none"
								style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
								placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.404056fc70')}
							/>
							<button
								type="button"
								onclick={() => removeLink(key)}
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.contacts.ContactForm.svelte.12a7faf2f8')}
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.0ae206bcaa')}
							>
								<svg
									class="h-3.5 w-3.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
								>
							</button>
						</div>
					{/each}
				</div>

				<!-- Online Services -->
				<div role="group" aria-labelledby="{uid}-online">
					<div class="mb-1.5 flex items-center justify-between">
						<span
							id="{uid}-online"
							class="flex items-center gap-1.5 text-xs font-medium"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_AT_SIGN} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.643afa1a1e')}
						</span>
						<button
							type="button"
							onclick={addOnlineService}
							class="flex cursor-pointer items-center gap-1 text-xs"
							style="color: var(--color-accent);"
						>
							<svg
								class="h-3 w-3"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.b710b63047')}
						</button>
					</div>
					{#each Object.entries(onlineServices) as [key, svc] (key)}
						<div class="mb-2 flex items-center gap-2">
							<Select
								ariaLabel={$i18nText('web.routes.contacts.ContactForm.svelte.9c26fb58a3')}
								value={svc.service ?? ''}
								onchange={(service) => {
									onlineServices = { ...onlineServices, [key]: { ...svc, service } };
								}}
								class="w-28 text-xs"
								options={choices(
									ONLINE_SERVICES,
									$i18nText('web.routes.contacts.ContactForm.svelte.48533d24e1')
								)}
							/>
							<input
								type="text"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.c74b73cfb6')}
								value={svc.user ?? ''}
								oninput={(e) => {
									onlineServices = {
										...onlineServices,
										[key]: { ...svc, user: (e.target as HTMLInputElement).value }
									};
								}}
								class="flex-1 rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
								placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.0d49345a7d')}
							/>
							<button
								type="button"
								onclick={() => removeOnlineService(key)}
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.contacts.ContactForm.svelte.f1414fa44e')}
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.2a2c75a512')}
							>
								<svg
									class="h-3.5 w-3.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
								>
							</button>
						</div>
					{/each}
				</div>

				<!-- Related contacts -->
				<div role="group" aria-labelledby="{uid}-related">
					<div class="mb-1.5 flex items-center justify-between">
						<span
							id="{uid}-related"
							class="flex items-center gap-1.5 text-xs font-medium"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_HEART} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.7352a33ce0')}
						</span>
						<button
							type="button"
							onclick={addRelation}
							class="flex cursor-pointer items-center gap-1 text-xs"
							style="color: var(--color-accent);"
						>
							<svg
								class="h-3 w-3"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.50d9fc9d50')}
						</button>
					</div>
					{#each Object.entries(relatedTo) as [key, rel] (key)}
						<div class="mb-2 flex items-center gap-2">
							<input
								type="text"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.516b0461ae')}
								value={key}
								disabled
								class="w-32 rounded-md border bg-transparent px-2 py-2 text-xs outline-none opacity-50"
								style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
								placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.516b0461ae')}
							/>
							<Select
								ariaLabel={$i18nText('web.routes.contacts.ContactForm.svelte.d355866221')}
								value={firstRelationType(rel)}
								onchange={(type) => {
									relatedTo = { ...relatedTo, [key]: { relation: { [type]: true } } };
								}}
								class="flex-1 text-xs"
								options={choices(RELATION_TYPES, undefined, 'relation')}
							/>
							<button
								type="button"
								onclick={() => removeRelation(key)}
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.contacts.ContactForm.svelte.9ffdeb6b41')}
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.3600f13fd6')}
							>
								<svg
									class="h-3.5 w-3.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
								>
							</button>
						</div>
					{/each}
				</div>

				<!-- Crypto Keys -->
				<div role="group" aria-labelledby="{uid}-keys">
					<div class="mb-1.5 flex items-center justify-between">
						<span
							id="{uid}-keys"
							class="flex items-center gap-1.5 text-xs font-medium"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_KEY} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.288107610d')}
						</span>
						<button
							type="button"
							onclick={addCryptoKey}
							class="flex cursor-pointer items-center gap-1 text-xs"
							style="color: var(--color-accent);"
						>
							<svg
								class="h-3 w-3"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} /></svg
							>
							{$i18nText('web.routes.contacts.ContactForm.svelte.e776e216d3')}
						</button>
					</div>
					{#each Object.entries(cryptoKeys) as [key, ck] (key)}
						<div class="mb-2 flex items-center gap-2">
							<input
								type="text"
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.c280c21344')}
								value={ck.uri ?? ''}
								oninput={(e) => {
									cryptoKeys = {
										...cryptoKeys,
										[key]: { ...ck, uri: (e.target as HTMLInputElement).value }
									};
								}}
								class="flex-1 rounded-md border bg-transparent px-3 py-2 text-sm outline-none"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
								placeholder={$i18nText('web.routes.contacts.ContactForm.svelte.73de906986')}
							/>
							<button
								type="button"
								onclick={() => removeCryptoKey(key)}
								class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.contacts.ContactForm.svelte.a1989630e1')}
								aria-label={$i18nText('web.routes.contacts.ContactForm.svelte.ff2e5f2bcb')}
							>
								<svg
									class="h-3.5 w-3.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
								>
							</button>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</div>

	<!-- Footer -->
	<div
		class="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-3"
		style="border-color: var(--color-border-primary);"
	>
		<button
			type="button"
			onclick={onclose}
			class="cursor-pointer rounded-md border px-4 py-1.5 text-sm"
			style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
			disabled={saving}>{$i18nText('web.routes.contacts.ContactForm.svelte.31e072454a')}</button
		>
		<button
			type="button"
			onclick={handleSave}
			class="cursor-pointer rounded-md px-4 py-1.5 text-sm font-medium"
			style="background-color: var(--color-accent); color: var(--color-text-inverse);"
			disabled={saving}
			>{saving
				? $i18nText('context.46561f8c70de6dbf')
				: isEdit
					? $i18nText('context.e5c4c176a7985239')
					: $i18nText('context.4b6715a7363f4a53')}</button
		>
	</div>
</div>

<style>
	@media (max-width: 768px) {
		/* Full-width form buttons on mobile */
		:global(.flex.shrink-0.items-center.justify-end.gap-2.border-t) {
			position: sticky;
			bottom: 0;
			background-color: var(--color-bg-primary);
		}

		:global(.flex.shrink-0.items-center.justify-end.gap-2.border-t button) {
			flex: 1;
			min-height: var(--mobile-touch-target);
		}
	}
</style>
