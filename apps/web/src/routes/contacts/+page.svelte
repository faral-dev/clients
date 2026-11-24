<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, onDestroy } from 'svelte';
	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import ContactList from './ContactList.svelte';
	import ContactDetail from './ContactDetail.svelte';
	import ContactForm from './ContactForm.svelte';
	import ResizeHandle from '$lib/components/ResizeHandle.svelte';
	import MobileStack from '$lib/components/MobileStack.svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { isMobile } from '$lib/stores/mobile.svelte.js';

	let panelSize = $state(380);
	const MIN_PANEL = 280;
	const MAX_PANEL = 600;

	let editing = $state(false);
	let selectedIds = $state(new Set<string>());
	let confirmDeleteOpen = $state(false);
	let pendingDeleteIds = $state<string[]>([]);

	function handleResize(delta: number) {
		panelSize = Math.max(MIN_PANEL, Math.min(MAX_PANEL, panelSize + delta));
	}

	// Detect "new contact" sentinel
	let isNewContact = $derived(contacts.selectedContactId === '__new__');
	let showDetail = $derived(contacts.selectedContact !== null && !editing);
	let showForm = $derived(isNewContact || editing);
	let showPanel = $derived(showDetail || showForm);

	function handleEdit() {
		editing = true;
	}

	function handleFormClose() {
		editing = false;
		if (isNewContact) {
			contacts.selectContact(null);
		}
	}

	// Colleagues from the tenant directory have no card behind them, so the shortcuts that act
	// on a card — edit, delete, check, group — have to skip them. The buttons for these are
	// already hidden; this is the keyboard reaching the same actions.
	const editableIds = (ids: string[]) => ids.filter((id) => !contacts.isDirectoryContact(id));

	// Keyboard shortcut command handler
	async function handleCommand(e: Event) {
		const { command } = (e as CustomEvent).detail;
		switch (command) {
			case 'escape':
				if (editing || isNewContact) {
					handleFormClose();
				} else if (selectedIds.size > 0) {
					selectedIds = new Set();
				} else if (contacts.selectedContactId) {
					contacts.selectContact(null);
				}
				break;
			case 'open':
				// Already selected, just ensure we're not in edit mode
				editing = false;
				break;
			case 'toggle-check': {
				const id = contacts.selectedContactId;
				if (id && id !== '__new__' && !contacts.isDirectoryContact(id)) {
					const next = new Set(selectedIds);
					if (next.has(id)) next.delete(id);
					else next.add(id);
					selectedIds = next;
				}
				break;
			}
			case 'select-all': {
				selectedIds = new Set(editableIds(contacts.filteredContacts.map((c) => c.id)));
				break;
			}
			case 'edit':
				if (contacts.selectedContact && !contacts.isDirectoryContact(contacts.selectedContactId)) {
					editing = true;
				}
				break;
			case 'save':
				window.dispatchEvent(new CustomEvent('contact-save'));
				break;
			case 'delete': {
				const ids = editableIds(
					selectedIds.size > 0
						? [...selectedIds]
						: contacts.selectedContactId && contacts.selectedContactId !== '__new__'
							? [contacts.selectedContactId]
							: []
				);
				if (ids.length > 0) {
					pendingDeleteIds = ids;
					confirmDeleteOpen = true;
				}
				break;
			}
			case 'remove-from-group': {
				const group = contacts.selectedGroupFilter;
				const ids = editableIds(
					selectedIds.size > 0
						? [...selectedIds]
						: contacts.selectedContactId && contacts.selectedContactId !== '__new__'
							? [contacts.selectedContactId]
							: []
				);
				if (ids.length > 0 && group !== 'all' && group !== 'favorites' && group !== 'directory') {
					for (const id of ids) {
						await contacts.removeContactFromGroup(id, group);
					}
					selectedIds = new Set();
					toast.success(
						ids.length === 1
							? $i18nText('context.5e6023d08597459d', { p0: String(group) })
							: $i18nText('context.a5989ae1bb4ff9cd', { p0: String(ids.length), p1: String(group) })
					);
				}
				break;
			}
		}
	}

	function handleDeleteConfirm() {
		contacts.batchDelete(pendingDeleteIds);
		toast.success(
			pendingDeleteIds.length === 1
				? $i18nText('context.35c758b53696540c')
				: $i18nText('context.8d126300c2cf1454', { p0: String(pendingDeleteIds.length) })
		);
		selectedIds = new Set();
		pendingDeleteIds = [];
	}

	let deleteMessage = $derived(
		pendingDeleteIds.length === 1
			? $i18nText('label.cd76ed3411c8a7edbbe6.2')
			: $i18nText('dynamic.c3a77b67a9b89715', { p0: String(pendingDeleteIds.length) })
	);

	onMount(() => {
		window.addEventListener('contact-command', handleCommand);
	});

	onDestroy(() => {
		window.removeEventListener('contact-command', handleCommand);
	});
</script>

<svelte:head><title>{$i18nText('web.routes.contacts.page.svelte.5e78632841')}</title></svelte:head>

{#if isMobile.value}
	<MobileStack
		showDetail={showPanel}
		onback={() => {
			editing = false;
			contacts.selectContact(null);
		}}
	>
		{#snippet list()}
			<div
				class="flex h-full flex-col overflow-hidden"
				style="background-color: var(--color-pane-list);"
			>
				<ContactList bind:selectedIds />
			</div>
		{/snippet}
		{#snippet detail()}
			{#if showForm}
				<div
					class="flex flex-1 flex-col overflow-hidden"
					style="background-color: var(--color-pane-reader);"
				>
					<ContactForm
						contact={isNewContact ? null : contacts.selectedContact}
						onclose={handleFormClose}
					/>
				</div>
			{:else if showDetail && contacts.selectedContact}
				<div
					class="flex flex-1 flex-col overflow-hidden"
					style="background-color: var(--color-pane-reader);"
				>
					<ContactDetail contact={contacts.selectedContact} onedit={handleEdit} />
				</div>
			{/if}
		{/snippet}
	</MobileStack>
{:else}
	<div class="flex flex-1 overflow-hidden" class:has-checked={selectedIds.size > 0}>
		<div
			class="flex h-full flex-col overflow-hidden"
			style="width: {showPanel ? panelSize + 'px' : '100%'}; min-width: {showPanel
				? MIN_PANEL + 'px'
				: 'auto'};"
		>
			<ContactList bind:selectedIds />
		</div>

		{#if showForm}
			<ResizeHandle direction="horizontal" onresize={handleResize} />
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: fadeIn 120ms ease;"
			>
				<ContactForm
					contact={isNewContact ? null : contacts.selectedContact}
					onclose={handleFormClose}
				/>
			</div>
		{:else if showDetail && contacts.selectedContact}
			<ResizeHandle direction="horizontal" onresize={handleResize} />
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: fadeIn 120ms ease;"
			>
				<ContactDetail contact={contacts.selectedContact} onedit={handleEdit} />
			</div>
		{/if}
	</div>
{/if}

<ConfirmDialog
	bind:open={confirmDeleteOpen}
	title={$i18nText('contacts.deleteTitle', { count: pendingDeleteIds.length })}
	message={deleteMessage}
	confirmLabel={$i18nText('web.routes.contacts.page.svelte.aee8cd5e5e')}
	onconfirm={handleDeleteConfirm}
/>
