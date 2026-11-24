<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { goto } from '$app/navigation';
	import { docsStore } from '$lib/stores/docs.svelte.js';
	import { ICON_DOCS, ICON_TRASH, ICON_SHEETS } from '$lib/icons.js';

	type NavItem = {
		id: 'all' | 'owned' | 'trash';
		label: string;
		icon: string;
	};

	const navItems: NavItem[] = $derived([
		{
			id: 'all',
			label: $i18nText('web.routes.docs.DocsSidebar.svelte.438b488f21'),
			icon: ICON_DOCS
		},
		{
			id: 'owned',
			label: $i18nText('web.routes.docs.DocsSidebar.svelte.bea2af863d'),
			icon: ICON_DOCS
		},
		{
			id: 'trash',
			label: $i18nText('web.routes.docs.DocsSidebar.svelte.51cf11e609'),
			icon: ICON_TRASH
		}
	]);

	let showNewMenu = $state(false);

	function handleNav(item: NavItem) {
		docsStore.setActiveNav(item.id);
	}

	async function handleNewDocument() {
		showNewMenu = false;
		const doc = await docsStore.createDocument();
		if (doc) {
			await goto(`/docs/${doc.id}`);
		}
	}

	async function handleNewSpreadsheet() {
		showNewMenu = false;
		const doc = await docsStore.createSpreadsheet();
		if (doc) {
			await goto(`/docs/${doc.id}`);
		}
	}
</script>

<svelte:window
	onclick={() => {
		if (showNewMenu) showNewMenu = false;
	}}
	onkeydown={(e) => {
		if (showNewMenu && e.key === 'Escape') showNewMenu = false;
	}}
/>

<div class="flex flex-col gap-1 px-2">
	<div class="relative mb-2">
		<button
			onclick={(e) => {
				e.stopPropagation();
				showNewMenu = !showNewMenu;
			}}
			class="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium"
			style="background-color: var(--color-accent); color: white;"
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
			</svg>
			{$i18nText('web.routes.docs.DocsSidebar.svelte.4e1cbda399')}
			<svg
				class="h-3 w-3 ml-auto"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
			</svg>
		</button>

		{#if showNewMenu}
			<div
				class="absolute left-0 right-0 top-full z-10 mt-1 rounded-lg border py-1"
				style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
				role="menu"
				tabindex="-1"
				onclick={(e) => e.stopPropagation()}
				onkeydown={(e) => {
					if (e.key === 'Escape') {
						e.stopPropagation();
						showNewMenu = false;
					}
				}}
			>
				<button
					role="menuitem"
					onclick={handleNewDocument}
					class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-sm"
					style="color: var(--color-text-primary); transition: background-color 80ms ease;"
				>
					<svg
						class="h-4 w-4 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DOCS} />
					</svg>
					{$i18nText('web.routes.docs.DocsSidebar.svelte.af2fe70618')}
				</button>
				<button
					role="menuitem"
					onclick={handleNewSpreadsheet}
					class="flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-sm"
					style="color: var(--color-text-primary); transition: background-color 80ms ease;"
				>
					<svg class="h-4 w-4 shrink-0" fill="currentColor" stroke="none" viewBox="0 0 24 24">
						<path d={ICON_SHEETS} />
					</svg>
					{$i18nText('web.routes.docs.DocsSidebar.svelte.c9b455a439')}
				</button>
			</div>
		{/if}
	</div>

	{#each navItems as item}
		{@const isActive = docsStore.activeNav === item.id}
		<button
			onclick={() => handleNav(item)}
			class="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm"
			style="
				background-color: {isActive ? 'var(--color-accent-subtle)' : 'transparent'};
				color: {isActive ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
			"
		>
			<svg
				class="h-4 w-4 shrink-0"
				fill="none"
				stroke="currentColor"
				stroke-width="1.8"
				viewBox="0 0 24 24"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
			</svg>
			{item.label}
		</button>
	{/each}
</div>
