<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_PLUS, ICON_STAR, ICON_CONTACTS, ICON_BUILDING } from '$lib/icons.js';

	const CONTACT_MIME = 'application/x-faral-contact-id';

	let showGroupInput = $state(false);
	let newGroupName = $state('');
	let dropTargetGroup = $state<string | null>(null);

	function handleSelectAll() {
		contacts.setGroupFilter('all');
	}

	function handleSelectFavorites() {
		contacts.setGroupFilter('favorites');
	}

	function handleSelectDirectory() {
		contacts.setGroupFilter('directory');
	}

	function handleSelectGroup(name: string) {
		contacts.setGroupFilter(name);
	}

	function handleNewContact() {
		contacts.selectContact('__new__');
	}

	function handleAddGroup() {
		showGroupInput = true;
		newGroupName = '';
	}

	function commitGroup() {
		const name = newGroupName.trim();
		if (name) {
			contacts.addGroup(name);
			contacts.setGroupFilter(name);
		}
		showGroupInput = false;
		newGroupName = '';
	}

	function cancelGroup() {
		showGroupInput = false;
		newGroupName = '';
	}

	function hasContactData(e: DragEvent): boolean {
		return e.dataTransfer?.types.includes(CONTACT_MIME) ?? false;
	}

	function handleDragOver(e: DragEvent, target: string) {
		if (!hasContactData(e)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey ? 'copy' : 'move';
		dropTargetGroup = target;
	}

	function handleDragLeave(e: DragEvent, target: string) {
		const related = e.relatedTarget as Node | null;
		if (related && (e.currentTarget as Node).contains(related)) return;
		if (dropTargetGroup === target) dropTargetGroup = null;
	}

	/** The current group filter acts as the source group for move operations */
	function getSourceGroup(): string | null {
		const f = contacts.selectedGroupFilter;
		// Only treat named groups as a move source; "all" and "favorites" are not groups
		if (f === 'all' || f === 'favorites') return null;
		return f;
	}

	async function handleDrop(e: DragEvent, target: string) {
		e.preventDefault();
		const isCopy = e.altKey;
		dropTargetGroup = null;
		const data = e.dataTransfer?.getData(CONTACT_MIME);
		if (!data) return;

		const ids = data.split(',').filter(Boolean);
		if (ids.length === 0) return;

		if (target === '__favorites__') {
			for (const id of ids) {
				const c = contacts.contacts.find((ct) => ct.id === id);
				if (c && !c.isFavorite) {
					await contacts.toggleFavorite(id);
				}
			}
			toast.success(
				ids.length === 1
					? $i18nText('context.ec417a2209d7fe64')
					: $i18nText('context.49c47ba573ce310b', { p0: String(ids.length) })
			);
		} else {
			const sourceGroup = getSourceGroup();
			const shouldMove = !isCopy && sourceGroup !== null && sourceGroup !== target;

			for (const id of ids) {
				if (shouldMove) {
					await contacts.moveContactToGroup(id, target, sourceGroup);
				} else {
					await contacts.addContactToGroup(id, target);
				}
			}

			if (shouldMove) {
				toast.success(
					ids.length === 1
						? $i18nText('context.3203af6dcc72c175', { p0: String(target) })
						: $i18nText('context.84054054ad226700', { p0: String(ids.length), p1: String(target) })
				);
			} else {
				toast.success(
					ids.length === 1
						? $i18nText('context.5a95654e316e1c2f', { p0: String(target) })
						: $i18nText('context.4bd541e0918073e1', { p0: String(ids.length), p1: String(target) })
				);
			}
		}
	}

	function dropStyle(target: string): string {
		if (dropTargetGroup !== target) return '';
		return 'outline: 2px solid var(--color-accent); outline-offset: -2px; background-color: var(--color-accent-subtle) !important;';
	}
</script>

<nav class="flex flex-col gap-0.5 px-2">
	<!-- New Contact button -->
	<button
		onclick={handleNewContact}
		class="mb-3 flex cursor-pointer items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium"
		style="
			background-color: var(--color-accent);
			color: var(--color-text-inverse);
			transition: background-color 80ms ease;
		"
		title={$i18nText('web.routes.contacts.Sidebar.svelte.d8c0b6fd13')}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
		</svg>
		<span>{$i18nText('web.routes.contacts.Sidebar.svelte.cdeb244597')}</span>
	</button>

	<!-- All contacts -->
	<button
		onclick={handleSelectAll}
		class="sidebar-item flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm"
		style="
			background-color: {contacts.selectedGroupFilter === 'all'
			? 'var(--color-accent-subtle)'
			: 'transparent'};
			color: {contacts.selectedGroupFilter === 'all'
			? 'var(--color-accent)'
			: 'var(--color-text-secondary)'};
		"
	>
		<svg
			class="h-4 w-4 shrink-0"
			fill="none"
			stroke="currentColor"
			stroke-width="1.8"
			viewBox="0 0 24 24"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CONTACTS} />
		</svg>
		<span class="flex-1">{$i18nText('web.routes.contacts.Sidebar.svelte.3446c1ad53')}</span>
		<span class="text-xs" style="color: var(--color-text-tertiary);">{contacts.totalCount}</span>
	</button>

	<!-- Favorites (drop target) -->
	<button
		onclick={handleSelectFavorites}
		ondragover={(e) => handleDragOver(e, '__favorites__')}
		ondragleave={(e) => handleDragLeave(e, '__favorites__')}
		ondrop={(e) => handleDrop(e, '__favorites__')}
		class="sidebar-item flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm"
		style="
			background-color: {contacts.selectedGroupFilter === 'favorites'
			? 'var(--color-accent-subtle)'
			: 'transparent'};
			color: {contacts.selectedGroupFilter === 'favorites'
			? 'var(--color-accent)'
			: 'var(--color-text-secondary)'};
			{dropStyle('__favorites__')}
		"
	>
		<svg
			class="h-4 w-4 shrink-0"
			fill="none"
			stroke="currentColor"
			stroke-width="1.8"
			viewBox="0 0 24 24"
		>
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
		</svg>
		<span class="flex-1">{$i18nText('web.routes.contacts.Sidebar.svelte.a42b040ade')}</span>
		{#if contacts.favoriteCount > 0}
			<span class="text-xs" style="color: var(--color-text-tertiary);"
				>{contacts.favoriteCount}</span
			>
		{/if}
	</button>

	<!-- Organization: colleagues, served live. Not a drop target — they have no card to file. -->
	{#if contacts.directoryCount > 0}
		<button
			onclick={handleSelectDirectory}
			class="sidebar-item flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm"
			style="
				background-color: {contacts.selectedGroupFilter === 'directory'
				? 'var(--color-accent-subtle)'
				: 'transparent'};
				color: {contacts.selectedGroupFilter === 'directory'
				? 'var(--color-accent)'
				: 'var(--color-text-secondary)'};
			"
		>
			<svg
				class="h-4 w-4 shrink-0"
				fill="none"
				stroke="currentColor"
				stroke-width="1.8"
				viewBox="0 0 24 24"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_BUILDING} />
			</svg>
			<span class="flex-1">{$i18nText('web.routes.contacts.Sidebar.svelte.12b38d75e4')}</span>
			<span class="text-xs" style="color: var(--color-text-tertiary);"
				>{contacts.directoryCount}</span
			>
		</button>
	{/if}

	<!-- Groups -->
	<div class="mt-3 border-t pt-3" style="border-color: var(--color-border-primary);">
		<div class="mb-1.5 flex items-center justify-between px-2.5">
			<span
				class="text-[11px] font-semibold uppercase tracking-wide"
				style="color: var(--color-text-tertiary);"
				>{$i18nText('web.routes.contacts.Sidebar.svelte.0840a07891')}</span
			>
			<button
				onclick={handleAddGroup}
				class="flex h-5 w-5 cursor-pointer items-center justify-center rounded"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.contacts.Sidebar.svelte.f039701a62')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
				</svg>
			</button>
		</div>

		{#if showGroupInput}
			<div class="px-2.5 pb-1.5">
				<input
					type="text"
					bind:value={newGroupName}
					class="w-full rounded border bg-transparent px-2 py-1 text-sm outline-none"
					style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
					placeholder={$i18nText('web.routes.contacts.Sidebar.svelte.1abbeab866')}
					onkeydown={(e) => {
						if (e.key === 'Enter') commitGroup();
						if (e.key === 'Escape') cancelGroup();
					}}
					{@attach (el) => el.focus()}
				/>
			</div>
		{/if}

		{#each contacts.groups as group}
			<button
				onclick={() => handleSelectGroup(group.name)}
				ondragover={(e) => handleDragOver(e, group.name)}
				ondragleave={(e) => handleDragLeave(e, group.name)}
				ondrop={(e) => handleDrop(e, group.name)}
				class="sidebar-item flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm"
				style="
					background-color: {contacts.selectedGroupFilter === group.name
					? 'var(--color-accent-subtle)'
					: 'transparent'};
					color: {contacts.selectedGroupFilter === group.name
					? 'var(--color-accent)'
					: 'var(--color-text-secondary)'};
					{dropStyle(group.name)}
				"
			>
				<span
					class="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
					style="background-color: {group.color};"
				></span>
				<span class="flex-1 truncate">{group.name}</span>
				<span class="text-xs" style="color: var(--color-text-tertiary);">{group.count}</span>
			</button>
		{/each}

		{#if contacts.groups.length === 0 && !showGroupInput}
			<p class="px-2.5 py-2 text-xs" style="color: var(--color-text-tertiary);">
				{$i18nText('web.routes.contacts.Sidebar.svelte.5fb6c9f190')}
			</p>
		{/if}
	</div>
</nav>

<style>
	.sidebar-item {
		transition: background-color 80ms ease;
	}
	.sidebar-item:hover {
		background-color: var(--color-accent-subtle) !important;
	}
</style>
