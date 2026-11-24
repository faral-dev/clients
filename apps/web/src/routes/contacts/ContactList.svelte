<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_STAR, ICON_CLOSE, ICON_BUILDING } from '$lib/icons.js';
	import { contactPhotoSrc } from '$lib/stores/contact-photos.svelte.js';
	import type { Contact } from '$lib/api/types.js';
	import Avatar from '$lib/components/Avatar.svelte';

	let { selectedIds = $bindable(new Set<string>()) }: { selectedIds?: Set<string> } = $props();

	let headerTitle = $derived(
		contacts.selectedGroupFilter === 'all'
			? $i18nText('context.256499257c7d7d5c')
			: contacts.selectedGroupFilter === 'favorites'
				? $i18nText('context.47c77c57c6ddc001')
				: contacts.selectedGroupFilter === 'directory'
					? $i18nText('context.cb313254399c9709')
					: contacts.selectedGroupFilter
	);

	// Group views offer "remove from this group". The directory is not a group — nobody was
	// put in it and nobody can be taken out.
	let isGroupView = $derived(
		contacts.selectedGroupFilter !== 'all' &&
			contacts.selectedGroupFilter !== 'favorites' &&
			contacts.selectedGroupFilter !== 'directory'
	);

	function contactInitials(c: Contact): string {
		const f = c.firstName?.[0] || '';
		const l = c.lastName?.[0] || '';
		if (f || l) return (f + l).toUpperCase();
		if (c.displayName) return c.displayName[0].toUpperCase();
		return '?';
	}

	function getContactPhotoUrl(c: Contact): string | null {
		return contactPhotoSrc(c) || null;
	}

	function handleSelect(id: string) {
		contacts.selectContact(id);
	}

	function toggleCheck(e: Event, id: string) {
		e.stopPropagation();
		const next = new Set(selectedIds);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		selectedIds = next;
	}

	async function handleRemoveFromGroup(e: Event, contactId: string) {
		e.stopPropagation();
		const group = contacts.selectedGroupFilter;
		await contacts.removeContactFromGroup(contactId, group);
		toast.success($i18nText('dynamic.c2f0a31f3a9ef44c', { p0: String(group) }));
	}

	let draggingIds = $state<Set<string>>(new Set());

	function handleDragStart(e: DragEvent, contactId: string) {
		if (!e.dataTransfer) return;
		// If dragged contact is in selection, drag all selected; otherwise just this one
		const ids = selectedIds.has(contactId) ? [...selectedIds] : [contactId];
		e.dataTransfer.setData('application/x-faral-contact-id', ids.join(','));
		e.dataTransfer.effectAllowed = 'copy';
		draggingIds = new Set(ids);
	}

	function handleDragEnd() {
		draggingIds = new Set();
	}
</script>

<div class="flex h-full flex-col" style="background-color: var(--color-pane-list);">
	<!-- Header (matches mail's mailbox title bar) -->
	<div
		class="flex h-11 shrink-0 items-center border-b px-3"
		style="border-color: var(--color-border-primary);"
	>
		<h2 class="flex-1 truncate text-sm font-semibold" style="color: var(--color-text-primary);">
			{headerTitle}
		</h2>
		{#if contacts.searchQuery}
			<span class="ml-2 text-xs" style="color: var(--color-text-tertiary);"
				>{contacts.filteredContacts.length}</span
			>
			<button
				onclick={() => contacts.setSearchQuery('')}
				class="ml-2 flex h-5 w-5 cursor-pointer items-center justify-center rounded"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.contacts.ContactList.svelte.bd98c8cb88')}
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

	<!-- Batch actions bar (only when items selected) -->
	{#if selectedIds.size > 0}
		<div
			class="flex h-9 shrink-0 items-center justify-between border-b px-3"
			style="border-color: var(--color-border-primary);"
		>
			<span class="text-xs" style="color: var(--color-text-tertiary);"
				>{$i18nText('dynamic.0913030367201d83', { p0: String(selectedIds.size) })}</span
			>
			<button
				onclick={() => {
					contacts.batchDelete([...selectedIds]);
					selectedIds = new Set();
				}}
				class="cursor-pointer rounded px-2 py-0.5 text-xs"
				style="background-color: var(--color-danger-subtle); color: var(--color-danger);"
				>{$i18nText('web.routes.contacts.ContactList.svelte.0a761ce51c')}</button
			>
		</div>
	{/if}

	<!-- List -->
	<div class="flex-1 overflow-y-auto">
		{#if contacts.loading}
			<div class="flex items-center justify-center py-16">
				<span class="text-sm" style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.contacts.ContactList.svelte.0dabc68e78')}</span
				>
			</div>
		{:else if contacts.filteredContacts.length === 0}
			<div class="flex flex-col items-center justify-center py-16">
				<p class="text-sm" style="color: var(--color-text-tertiary);">
					{contacts.searchQuery
						? $i18nText('context.75341c26a1ffb8ab')
						: $i18nText('context.1182afb066708d8a')}
				</p>
			</div>
		{:else}
			{#each contacts.filteredContacts as contact (contact.id)}
				{@const isSelected = contacts.selectedContactId === contact.id}
				{@const isChecked = selectedIds.has(contact.id)}
				{@const isDragging = draggingIds.has(contact.id)}
				{@const photo = getContactPhotoUrl(contact)}
				{@const isDirectoryRow = contacts.isDirectoryContact(contact.id)}
				<!-- The remove button sits beside the row button, not inside it: a button cannot contain a button. -->
				<div class="contact-row-wrap relative">
					<button
						data-contact-id={contact.id}
						onclick={() => handleSelect(contact.id)}
						draggable={!isDirectoryRow}
						ondragstart={(e) => handleDragStart(e, contact.id)}
						ondragend={handleDragEnd}
						class="contact-row flex w-full cursor-pointer items-center gap-3 border-b px-3 py-2.5 text-left"
						class:pr-12={isGroupView}
						style="
						border-color: var(--color-border-secondary);
						background-color: {isSelected ? 'var(--color-accent-subtle)' : 'transparent'};
						opacity: {isDragging ? '0.5' : '1'};
					"
					>
						<!-- Checkbox / Avatar -->
						<div class="relative flex h-9 w-9 shrink-0 items-center justify-center">
							{#if !isDirectoryRow}
								<input
									type="checkbox"
									checked={isChecked}
									onclick={(e) => toggleCheck(e, contact.id)}
									class="contact-check absolute inset-0 h-full w-full cursor-pointer opacity-0"
								/>
							{/if}
							<div class="contact-avatar">
								<Avatar
									email={contact.email || ''}
									name={contact.displayName || ''}
									size={36}
									photoUrl={photo || ''}
									initials={contactInitials(contact)}
								/>
							</div>
							<div
								class="contact-check-box absolute inset-0 z-10 hidden h-9 w-9 items-center justify-center rounded-full border-2"
								style="border-color: {isChecked
									? 'var(--color-accent)'
									: 'var(--color-checkbox-border)'}; background-color: {isChecked
									? 'var(--color-accent)'
									: 'transparent'};"
							>
								{#if isChecked}
									<svg
										class="h-4 w-4"
										fill="none"
										stroke="white"
										stroke-width="2.5"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
									</svg>
								{/if}
							</div>
						</div>

						<!-- Contact info -->
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-1.5">
								<span
									class="truncate text-sm font-medium"
									style="color: var(--color-text-primary);"
								>
									{contact.displayName ||
										$i18nText('web.routes.contacts.ContactList.svelte.4689413bb6')}
								</span>
								{#if contact.isFavorite}
									<svg
										class="h-3.5 w-3.5 shrink-0"
										fill="var(--color-warning)"
										stroke="var(--color-warning)"
										stroke-width="1"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
									</svg>
								{/if}
								{#if isDirectoryRow}
									<svg
										class="h-3.5 w-3.5 shrink-0"
										fill="none"
										stroke="currentColor"
										stroke-width="1.8"
										viewBox="0 0 24 24"
										style="color: var(--color-text-tertiary);"
										role="img"
										aria-label={$i18nText('web.routes.contacts.ContactList.svelte.8874e7d469')}
									>
										<title>{$i18nText('web.routes.contacts.ContactList.svelte.4cf39b4360')}</title>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_BUILDING} />
									</svg>
								{/if}
							</div>
							{#if contact.email}
								<p class="truncate text-xs" style="color: var(--color-text-tertiary);">
									{contact.email}
								</p>
							{/if}
						</div>
					</button>

					<!-- Remove from group button (only in group view) -->
					{#if isGroupView}
						<button
							onclick={(e) => handleRemoveFromGroup(e, contact.id)}
							class="remove-btn absolute top-1/2 right-3 flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded"
							style="color: var(--color-text-tertiary);"
							title={$i18nText('context.26d649c14d78c82a', {
								p0: String(contacts.selectedGroupFilter)
							})}
							aria-label={$i18nText('bound.a369e066a76907d94f6a.4', {
								p0: String(contact.displayName || $i18nText('fallback.context.5')),
								p1: String(contacts.selectedGroupFilter)
							})}
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
							</svg>
						</button>
					{/if}
				</div>
			{/each}
		{/if}
	</div>
</div>

<style>
	.contact-row-wrap:hover .contact-row {
		background-color: var(--color-bg-secondary) !important;
	}
	.contact-row-wrap:hover .contact-check-box {
		display: flex !important;
	}
	/* When any checkbox is checked, always show checkboxes */
	:global(.has-checked) .contact-check-box {
		display: flex !important;
	}
	/* Show remove button only on hover */
	.remove-btn {
		opacity: 0;
		transition: opacity 80ms ease;
	}
	.contact-row-wrap:hover .remove-btn,
	.remove-btn:focus-visible {
		opacity: 1;
	}
	.remove-btn:hover {
		color: var(--color-danger) !important;
	}

	@media (max-width: 768px) {
		.contact-row {
			min-height: var(--mobile-touch-target);
		}
		.contact-row-wrap:hover .contact-row {
			background-color: transparent !important;
		}
	}
</style>
