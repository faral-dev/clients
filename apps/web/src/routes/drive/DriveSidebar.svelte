<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_PLUS, ICON_UPLOAD, ICON_FOLDER } from '$lib/icons.js';

	let showNewMenu = $state(false);
	let fileInput: HTMLInputElement;

	function formatBytes(bytes: number): string {
		if (bytes === 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB', 'GB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
	}

	type NavItem = {
		id: 'my-drive' | 'recent' | 'favorites' | 'shared' | 'trash';
		label: string;
		action?: () => void;
	};

	const navItems: NavItem[] = $derived([
		{
			id: 'my-drive',
			label: $i18nText('web.routes.drive.DriveSidebar.svelte.5aabdeb178'),
			action: () => driveStore.navigateToFolder(null)
		},
		{
			id: 'recent',
			label: $i18nText('web.routes.drive.DriveSidebar.svelte.2168b47604'),
			action: () => driveStore.loadRecent()
		},
		{
			id: 'favorites',
			label: $i18nText('web.routes.drive.DriveSidebar.svelte.6560f12bcd'),
			action: () => driveStore.loadFavorites()
		},
		{
			id: 'shared',
			label: $i18nText('web.routes.drive.DriveSidebar.svelte.0aebecf235'),
			action: () => driveStore.loadSharedWithMe()
		},
		{ id: 'trash', label: $i18nText('web.routes.drive.DriveSidebar.svelte.7942d183a0') }
	]);

	function handleNav(item: NavItem) {
		driveStore.setActiveNav(item.id);
		if (item.action) item.action();
	}

	async function handleFileUpload() {
		if (!fileInput?.files?.length) return;
		const file = fileInput.files[0];
		try {
			await driveStore.uploadFile(file);
			toast.success($i18nText('web.routes.drive.DriveSidebar.svelte.6465a03e88'));
		} catch (err) {
			const msg =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.drive.DriveSidebar.svelte.49913e84d2');
			console.error('[drive] upload failed:', err);
			toast.error(msg);
		}
		fileInput.value = '';
	}
</script>

<svelte:window
	onclick={() => {
		showNewMenu = false;
	}}
	onkeydown={(e) => {
		if (showNewMenu && e.key === 'Escape') showNewMenu = false;
	}}
/>

<input type="file" bind:this={fileInput} onchange={handleFileUpload} class="hidden" />

<div class="flex h-full flex-col gap-1 px-2">
	<!-- New button -->
	<div class="relative mb-3">
		<button
			onclick={(e) => {
				e.stopPropagation();
				showNewMenu = !showNewMenu;
			}}
			class="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium"
			style="
				background-color: var(--color-accent);
				color: var(--color-text-inverse);
				transition: background-color 80ms ease;
			"
			title={$i18nText('web.routes.drive.DriveSidebar.svelte.16187df623')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
			</svg>
			<span>{$i18nText('web.routes.drive.DriveSidebar.svelte.b6bffa5af3')}</span>
		</button>

		{#if showNewMenu}
			<div
				class="absolute left-0 top-full z-50 mt-1 w-full rounded-lg border p-1.5 shadow-lg"
				style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary);"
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
					onclick={() => {
						fileInput.click();
						showNewMenu = false;
					}}
					class="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:opacity-80"
					style="color: var(--color-text-primary);"
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_UPLOAD} />
					</svg>
					{$i18nText('web.routes.drive.DriveSidebar.svelte.4f6fbd8fce')}
				</button>
				<button
					role="menuitem"
					onclick={() => {
						driveStore.startNewFolder();
						showNewMenu = false;
					}}
					class="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:opacity-80"
					style="color: var(--color-text-primary);"
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
					</svg>
					{$i18nText('web.routes.drive.DriveSidebar.svelte.1c991c6d9c')}
				</button>
			</div>
		{/if}
	</div>

	{#each navItems as item}
		{@const isActive = driveStore.activeNav === item.id}
		<button
			onclick={() => handleNav(item)}
			class="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm"
			style="
				background-color: {isActive ? 'var(--color-accent-subtle)' : 'transparent'};
				color: {isActive ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
			"
		>
			{item.label}
		</button>
	{/each}

	{#if driveStore.quotaBytes > 0}
		{@const pct = Math.min(
			100,
			Math.round((driveStore.driveUsedBytes / driveStore.quotaBytes) * 100)
		)}
		<div class="mt-auto px-3 pb-2 pt-4">
			<div
				class="h-1.5 w-full overflow-hidden rounded-full"
				style="background-color: var(--color-border-primary);"
			>
				<div
					class="h-full rounded-full transition-all"
					style="width: {pct}%; background-color: {pct > 90
						? 'var(--color-danger)'
						: pct > 75
							? 'var(--color-warning, #f59e0b)'
							: 'var(--color-accent)'};"
				></div>
			</div>
			<div class="mt-1 text-xs" style="color: var(--color-text-tertiary);">
				{$i18nText('dynamic.8c9e3686cf128df5', {
					p0: String(formatBytes(driveStore.driveUsedBytes)),
					p1: String(formatBytes(driveStore.quotaBytes))
				})}
			</div>
		</div>
	{/if}
</div>
