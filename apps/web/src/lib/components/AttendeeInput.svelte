<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import EncryptionMark from './EncryptionMark.svelte';
	import { ICON_CLOSE } from '$lib/icons.js';
	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { checkFreeBusy } from '$lib/api/calendar.js';
	import type { Participant } from '$lib/api/types.js';

	import type { RecipientKeyStatus } from '$lib/vault/keys.js';

	let {
		attendees = [],
		placeholder: placeholderOverride,
		from = '',
		to = '',
		variant = 'boxed',
		keyStatus = {},
		postQuantum = {},
		id,
		onchange
	}: {
		attendees: Participant[];
		placeholder?: string;
		from?: string;
		to?: string;
		variant?: 'boxed' | 'underline';
		keyStatus?: Record<string, RecipientKeyStatus>;
		/** Addresses whose key supports post-quantum encryption (ML-KEM); the rest are ordinary PGP. */
		postQuantum?: Record<string, boolean>;
		/** id for the text input, so an outside <label for> can name it */
		id?: string;
		onchange: (attendees: Participant[]) => void;
	} = $props();
	const placeholder = $derived(placeholderOverride ?? $i18nText('default.06a167a3ea74205477f2.0'));

	let query = $state('');
	let showDropdown = $state(false);
	let highlightedIndex = $state(-1);
	let availability = $state<Record<string, 'free' | 'busy' | 'unknown'>>({});

	function attendeeEmail(p: Participant): string {
		return p.sendTo?.imip?.replace('mailto:', '') || p.email || '';
	}

	function existingEmails(): Set<string> {
		return new Set(attendees.map((a) => attendeeEmail(a).toLowerCase()));
	}

	let filteredContacts = $derived(() => {
		if (!query.trim()) return [];
		const q = query.toLowerCase();
		const existing = existingEmails();
		// Colleagues too: inviting someone you share a tenant with is the common case.
		return contacts.pickable
			.filter((c) => {
				if (existing.has(c.email.toLowerCase())) return false;
				return c.displayName.toLowerCase().includes(q) || c.email.toLowerCase().includes(q);
			})
			.slice(0, 8);
	});

	function availabilityColor(email: string): string {
		const status = availability[email.toLowerCase()];
		switch (status) {
			case 'free':
				return 'var(--color-success, #22c55e)';
			case 'busy':
				return 'var(--color-danger)';
			default:
				return 'var(--color-text-tertiary)';
		}
	}

	function availabilityTitle(email: string): string {
		const status = availability[email.toLowerCase()];
		switch (status) {
			case 'free':
				return $i18nText('web.lib.components.AttendeeInput.svelte.db673b9c62');
			case 'busy':
				return $i18nText('web.lib.components.AttendeeInput.svelte.f772e3d298');
			default:
				return $i18nText('web.lib.components.AttendeeInput.svelte.4f13cf2ed0');
		}
	}

	async function checkAttendeeAvailability(email: string) {
		if (!from || !to || !email) return;
		try {
			const result = await checkFreeBusy(email, from, to);
			availability = { ...availability, [email.toLowerCase()]: result.status };
		} catch {
			availability = { ...availability, [email.toLowerCase()]: 'unknown' };
		}
	}

	// Re-check availability when time changes
	$effect(() => {
		const _from = from;
		const _to = to;
		if (_from && _to) {
			for (const a of attendees) {
				const email = attendeeEmail(a);
				if (email) checkAttendeeAvailability(email);
			}
		}
	});

	function isEmail(str: string): boolean {
		return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
	}

	function addAttendeeFromContact(contact: { displayName: string; email: string }) {
		if (!contact.email || existingEmails().has(contact.email.toLowerCase())) return;
		const updated = [
			...attendees,
			{
				'@type': 'Participant' as const,
				name: contact.displayName,
				email: contact.email,
				sendTo: { imip: `mailto:${contact.email}` },
				roles: { attendee: true },
				participationStatus: 'needs-action'
			}
		];
		onchange(updated);
		checkAttendeeAvailability(contact.email);
		query = '';
		showDropdown = false;
		highlightedIndex = -1;
	}

	function addAttendeeFromEmail(email: string) {
		const trimmed = email.trim();
		if (!trimmed || !isEmail(trimmed) || existingEmails().has(trimmed.toLowerCase())) return;
		const updated = [
			...attendees,
			{
				'@type': 'Participant' as const,
				name: '',
				email: trimmed,
				sendTo: { imip: `mailto:${trimmed}` },
				roles: { attendee: true },
				participationStatus: 'needs-action'
			}
		];
		onchange(updated);
		checkAttendeeAvailability(trimmed);
		query = '';
		showDropdown = false;
		highlightedIndex = -1;
	}

	function removeAttendee(index: number) {
		const updated = attendees.filter((_, i) => i !== index);
		onchange(updated);
	}

	function handleKeydown(e: KeyboardEvent) {
		const matches = filteredContacts();
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			if (matches.length > 0) {
				highlightedIndex = Math.min(highlightedIndex + 1, matches.length - 1);
				showDropdown = true;
			}
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			highlightedIndex = Math.max(highlightedIndex - 1, -1);
		} else if (e.key === 'Enter' || e.key === 'Tab' || e.key === ',') {
			if (highlightedIndex >= 0 && highlightedIndex < matches.length) {
				e.preventDefault();
				addAttendeeFromContact(matches[highlightedIndex]);
			} else if (query.trim() && isEmail(query.trim())) {
				e.preventDefault();
				addAttendeeFromEmail(query);
			} else if (e.key === ',') {
				e.preventDefault();
			}
		} else if (e.key === 'Escape') {
			showDropdown = false;
			highlightedIndex = -1;
		} else if (e.key === 'Backspace' && !query && attendees.length > 0) {
			removeAttendee(attendees.length - 1);
		}
	}

	function handleInput() {
		showDropdown = query.trim().length > 0;
		highlightedIndex = -1;
	}

	function chipLabel(p: Participant): string {
		if (p.name) return p.name;
		return attendeeEmail(p);
	}

	const wrapperClass = $derived(() =>
		variant === 'underline'
			? 'flex flex-wrap items-center gap-1.5 border-b px-0 py-1.5'
			: 'flex flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5'
	);

	const wrapperStyle = $derived(() =>
		variant === 'underline'
			? 'border-color: var(--color-border-secondary); min-height: 36px;'
			: 'border-color: var(--color-border-primary); min-height: 36px;'
	);
</script>

<div class="relative">
	<div class={wrapperClass()} style={wrapperStyle()}>
		{#each attendees as attendee, i}
			{@const email = attendeeEmail(attendee)}
			<span
				class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
				style="background-color: var(--color-bg-secondary); color: var(--color-text-secondary);"
			>
				<!-- Availability dot (only for known statuses) -->
				{#if availability[email.toLowerCase()] === 'free' || availability[email.toLowerCase()] === 'busy'}
					<span
						class="inline-block h-2 w-2 rounded-full"
						style="background-color: {availabilityColor(email)};"
						title={availabilityTitle(email)}
					></span>
				{/if}
				<!-- Vault key status icon -->
				{#if keyStatus[email.toLowerCase()] === 'verified'}
					<!-- Purple shield: post-quantum. Green shield: ordinary PGP. -->
					<EncryptionMark
						level={postQuantum[email.toLowerCase()] ? 'post-quantum' : 'pgp'}
						size={12}
					/>
				{:else if keyStatus[email.toLowerCase()] === 'warning'}
					<span title={$i18nText('web.lib.components.AttendeeInput.svelte.45a314d5b1')}>
						<svg
							class="h-3 w-3 shrink-0"
							viewBox="0 0 24 24"
							fill="none"
							stroke="var(--color-warning, #f59e0b)"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path
								d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
							/><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
						</svg>
					</span>
				{:else if keyStatus[email.toLowerCase()] === 'portal'}
					<span title={$i18nText('web.lib.components.AttendeeInput.svelte.73882d6d15')}>
						<svg
							class="h-3 w-3 shrink-0"
							viewBox="0 0 24 24"
							fill="none"
							stroke="var(--color-warning, #f97316)"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
							<path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
						</svg>
					</span>
				{:else if keyStatus[email.toLowerCase()] === 'blocked'}
					<span title={$i18nText('web.lib.components.AttendeeInput.svelte.0fe9854d24')}>
						<svg
							class="h-3 w-3 shrink-0"
							viewBox="0 0 24 24"
							fill="none"
							stroke="var(--color-danger, #ef4444)"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<circle cx="12" cy="12" r="10" /><line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
						</svg>
					</span>
				{:else if keyStatus[email.toLowerCase()] === 'loading'}
					<span
						class="inline-block h-2.5 w-2.5 shrink-0 animate-spin rounded-full border border-current border-t-transparent"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.lib.components.AttendeeInput.svelte.aba8a9cd61')}
					></span>
				{:else if keyStatus[email.toLowerCase()] === 'error'}
					<span title={$i18nText('web.lib.components.AttendeeInput.svelte.555331f87d')}>
						<svg
							class="h-3 w-3 shrink-0"
							viewBox="0 0 24 24"
							fill="none"
							stroke="var(--color-warning, #f59e0b)"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path
								d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
							/><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
						</svg>
					</span>
				{/if}
				{chipLabel(attendee)}
				<button
					type="button"
					onclick={() => removeAttendee(i)}
					aria-label={$i18nText('context.e2512c27e6b4110f', { p0: String(chipLabel(attendee)) })}
					class="flex h-3.5 w-3.5 cursor-pointer items-center justify-center rounded-full"
					style="color: var(--color-text-tertiary);"
				>
					<svg
						class="h-2.5 w-2.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2.5"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
					</svg>
				</button>
			</span>
		{/each}
		<input
			{id}
			type="text"
			bind:value={query}
			oninput={handleInput}
			onfocus={() => {
				if (query.trim()) showDropdown = true;
			}}
			onblur={() =>
				setTimeout(() => {
					if (query.trim() && isEmail(query.trim())) addAttendeeFromEmail(query);
					showDropdown = false;
					highlightedIndex = -1;
				}, 150)}
			onkeydown={handleKeydown}
			class="min-w-[120px] flex-1 bg-transparent text-sm outline-none"
			style="color: var(--color-text-primary);"
			{placeholder}
		/>
	</div>

	{#if showDropdown && filteredContacts().length > 0}
		<div
			class="absolute left-0 right-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded-md border py-1"
			style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
		>
			{#each filteredContacts() as contact, i}
				<button
					type="button"
					onmousedown={(e) => {
						e.preventDefault();
						addAttendeeFromContact(contact);
					}}
					class="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left text-sm"
					style="background-color: {i === highlightedIndex
						? 'var(--color-bg-secondary)'
						: 'transparent'}; color: var(--color-text-primary);"
				>
					<!-- Avatar circle -->
					<span
						class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold uppercase"
						style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
					>
						{(contact.displayName || contact.email || '?').charAt(0)}
					</span>
					<div class="min-w-0 flex-1">
						<div class="truncate text-sm font-medium" style="color: var(--color-text-primary);">
							{contact.displayName}
						</div>
						<div class="truncate text-xs" style="color: var(--color-text-tertiary);">
							{contact.email}
						</div>
					</div>
				</button>
			{/each}
		</div>
	{/if}
</div>
