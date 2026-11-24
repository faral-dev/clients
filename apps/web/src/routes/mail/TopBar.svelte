<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import FaralMark from '@faral/ui/FaralMark.svelte';
	import type { Snippet } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { preferences } from '$lib/stores/preferences.svelte.js';
	import { mail } from '$lib/stores/mail.svelte.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import { searchState } from '$lib/search/orchestrator.js';
	import { onMount } from 'svelte';

	let indexing = $state(false);
	let indexedCount = $state(0);
	let indexTotal = $state(0);

	onMount(() => {
		const sync = () => {
			indexing = searchState.indexing;
			indexedCount = searchState.indexedCount;
			indexTotal = searchState.indexTotal;
		};
		sync();
		searchState.onStateChange(sync);
	});
	import { ownPublicKeyArmor } from '$lib/vault/own-public-key.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { goto } from '$app/navigation';

	let {
		showSearch = true,
		searchEnabled = true,
		searchPlaceholder: searchPlaceholderOverride,
		showLayoutControls = true,
		extraControls,
		onsearch,
		onclear,
		oninput,
		onMenuToggle
	}: {
		showSearch?: boolean;
		searchEnabled?: boolean;
		searchPlaceholder?: string;
		showLayoutControls?: boolean;
		extraControls?: Snippet;
		onsearch?: (query: string) => void;
		onclear?: () => void;
		oninput?: (query: string) => void;
		onMenuToggle?: () => void;
	} = $props();
	const searchPlaceholder = $derived(
		searchPlaceholderOverride ?? $i18nText('default.bba89b28cb9ce21c87a1.0')
	);

	let searchValue = $state('');
	let mobileSearchOpen = $state(false);

	function openMobileSearch() {
		mobileSearchOpen = true;
		// Focus the input after it renders
		requestAnimationFrame(() => {
			const input = document.getElementById('mobile-search-input');
			if (input) input.focus();
		});
	}

	function closeMobileSearch() {
		mobileSearchOpen = false;
		if (!searchValue.trim()) {
			if (onclear) onclear();
			else mail.clearSearch();
		}
	}

	function handleSearchKeydown(e: KeyboardEvent) {
		if (!showSearch || !searchEnabled) return;
		if (e.key === 'Enter' && searchValue.trim()) {
			if (onsearch) onsearch(searchValue.trim());
			else mail.search(searchValue.trim());
		} else if (e.key === 'Escape') {
			searchValue = '';
			if (onclear) onclear();
			else mail.clearSearch();
			(e.target as HTMLElement)?.blur();
		}
	}
	import Avatar from '$lib/components/Avatar.svelte';
	import {
		ICON_SEARCH,
		ICON_LAYOUT_RIGHT,
		ICON_LAYOUT_BOTTOM,
		ICON_LAYOUT_OFF,
		ICON_SUN,
		ICON_MOON,
		ICON_MONITOR,
		ICON_LOGOUT,
		ICON_KEYBOARD,
		ICON_DOWNLOAD,
		ICON_SETTINGS
	} from '$lib/icons.js';

	let dropdownOpen = $state(false);

	function downloadFile(content: string, filename: string) {
		const blob = new Blob([content], { type: 'application/pgp-keys' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		a.click();
		URL.revokeObjectURL(url);
	}

	async function downloadPublicKey() {
		try {
			// From the unlocked key in this browser, never the server's copy.
			downloadFile(await ownPublicKeyArmor(), 'public-key.asc');
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.mail.TopBar.svelte.9109d05a13')
			);
		}
	}

	function toggleDropdown() {
		dropdownOpen = !dropdownOpen;
	}

	function closeDropdown() {
		dropdownOpen = false;
	}

	async function handleLogout() {
		closeDropdown();
		await auth.signOut();
	}

	function setLayout(mode: 'right' | 'bottom' | 'off') {
		preferences.setLayoutMode(mode);
	}

	function userDisplayName(): string {
		return auth.user?.name || auth.user?.email?.split('@')[0] || '';
	}

	const layoutButtons = $derived([
		{
			mode: 'right' as const,
			icon: ICON_LAYOUT_RIGHT,
			title: $i18nText('web.routes.mail.TopBar.svelte.1e0786626f')
		},
		{
			mode: 'bottom' as const,
			icon: ICON_LAYOUT_BOTTOM,
			title: $i18nText('web.routes.mail.TopBar.svelte.304e438b1b')
		},
		{
			mode: 'off' as const,
			icon: ICON_LAYOUT_OFF,
			title: $i18nText('web.routes.mail.TopBar.svelte.3d7fe66d60')
		}
	]);

	const themeButtons = $derived([
		{
			value: 'light' as const,
			icon: ICON_SUN,
			label: $i18nText('web.routes.mail.TopBar.svelte.3ec4370cd0')
		},
		{
			value: 'dark' as const,
			icon: ICON_MOON,
			label: $i18nText('web.routes.mail.TopBar.svelte.7fe9424d03')
		},
		{
			value: 'system' as const,
			icon: ICON_MONITOR,
			label: $i18nText('web.routes.mail.TopBar.svelte.3bfd6629d8')
		}
	]);

	const densityButtons = $derived([
		{ value: 'comfortable' as const, label: $i18nText('web.routes.mail.TopBar.svelte.a38139d66c') },
		{ value: 'default' as const, label: $i18nText('web.routes.mail.TopBar.svelte.1cd54a9d4a') },
		{ value: 'compact' as const, label: $i18nText('web.routes.mail.TopBar.svelte.34f6afd669') }
	]);
</script>

<svelte:window
	onclick={(e) => {
		if (dropdownOpen && !(e.target as HTMLElement)?.closest('.user-dropdown')) {
			closeDropdown();
		}
	}}
/>

<header
	class="flex shrink-0 items-center gap-3 border-b px-4"
	style="
		height: var(--density-topbar-height);
		background-color: var(--color-bg-primary);
		border-color: var(--color-border-primary);
	"
>
	<!-- Mobile menu toggle -->
	{#if onMenuToggle}
		<button
			class="mobile-menu-btn"
			onclick={onMenuToggle}
			aria-label={$i18nText('web.routes.mail.TopBar.svelte.faf3aab562')}
		>
			<svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h16" />
			</svg>
		</button>
	{/if}

	<!-- Branding -->
	<div class="flex items-center gap-1.5">
		<FaralMark id="topbar-mark" class="h-6 w-6 shrink-0" />
		<span class="text-base font-bold tracking-tight" style="color: var(--color-brand);">
			faral
		</span>
	</div>

	{#if showSearch}
		<!-- Desktop search (inline in topbar) -->
		<div class="topbar-search-desktop relative mx-4 flex-1" style="max-width: 400px;">
			<svg
				class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
				style="color: var(--color-text-tertiary);"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_SEARCH} />
			</svg>
			<input
				id="search-input"
				type="text"
				placeholder={indexing ? $i18nText('context.4237d775bd55940d') : searchPlaceholder}
				bind:value={searchValue}
				onkeydown={handleSearchKeydown}
				oninput={() => {
					if (oninput) oninput(searchValue);
					if (!searchValue.trim()) {
						if (onclear) onclear();
						else mail.clearSearch();
					}
				}}
				disabled={!searchEnabled}
				class="w-full rounded border py-1 pl-9 pr-3 text-xs outline-none"
				style="
					background-color: var(--color-bg-tertiary);
					border-color: transparent;
					color: var(--color-text-primary);
					transition: all 120ms ease;
				"
			/>
			{#if indexing && indexTotal > 0}
				<div
					class="absolute bottom-0 left-0 right-0 h-0.5 overflow-hidden rounded-b"
					style="background-color: var(--color-bg-tertiary);"
				>
					<div
						class="h-full transition-all duration-300"
						style="width: {Math.round(
							(indexedCount / indexTotal) * 100
						)}%; background-color: var(--color-accent);"
					></div>
				</div>
			{/if}
		</div>

		<!-- Mobile search icon -->
		<button
			class="mobile-search-btn"
			onclick={openMobileSearch}
			aria-label={$i18nText('web.routes.mail.TopBar.svelte.ff4f4f707f')}
		>
			<svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_SEARCH} />
			</svg>
		</button>
	{/if}

	<!-- Spacer -->
	<div class="topbar-spacer flex-1"></div>

	{#if extraControls}
		<div class="topbar-desktop-only">
			{@render extraControls()}

			<!-- Separator -->
			<div class="h-5 w-px" style="background-color: var(--color-border-primary);"></div>
		</div>
	{/if}

	{#if showLayoutControls}
		<!-- Layout mode toggles — desktop only -->
		<div class="topbar-desktop-only">
			<div
				class="flex items-center gap-0.5 rounded-lg p-0.5"
				style="background-color: var(--color-bg-tertiary);"
			>
				{#each layoutButtons as btn}
					<button
						onclick={() => setLayout(btn.mode)}
						class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
						style="
							background-color: {preferences.layoutMode === btn.mode ? 'var(--color-bg-primary)' : 'transparent'};
							color: {preferences.layoutMode === btn.mode ? 'var(--color-accent)' : 'var(--color-text-tertiary)'};
							box-shadow: {preferences.layoutMode === btn.mode ? 'var(--shadow-sm)' : 'none'};
							transition: all 80ms ease;
						"
						title={btn.title}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={btn.icon} />
						</svg>
					</button>
				{/each}
			</div>

			<!-- Separator -->
			<div class="h-5 w-px" style="background-color: var(--color-border-primary);"></div>
		</div>
	{/if}

	<!-- Keyboard shortcut hint — desktop only -->
	<button
		class="topbar-desktop-only"
		onclick={() => {
			window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'));
		}}
		style="display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; cursor: pointer; border-radius: 6px; border: none; background: transparent; color: var(--color-text-tertiary); transition: color 80ms ease;"
		title={$i18nText('web.routes.mail.TopBar.svelte.3ea4abdcea')}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_KEYBOARD} />
		</svg>
	</button>

	<!-- User dropdown -->
	<div class="user-dropdown relative">
		<button
			onclick={toggleDropdown}
			class="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1"
			style="transition: opacity 80ms ease;"
			title={auth.user?.email ?? ''}
		>
			<Avatar email={auth.user?.email ?? ''} name={userDisplayName()} size={28} />
		</button>

		{#if dropdownOpen}
			<div
				class="absolute right-0 top-full z-50 mt-1 w-56 rounded-lg border py-1"
				style="
					background-color: var(--color-bg-elevated);
					border-color: var(--color-border-primary);
					box-shadow: var(--shadow-dropdown);
					animation: slideUp 100ms ease;
				"
			>
				<!-- User info -->
				<div class="border-b px-3 py-2" style="border-color: var(--color-border-secondary);">
					<div class="text-sm font-medium" style="color: var(--color-text-primary);">
						{userDisplayName()}
					</div>
					<div class="text-xs" style="color: var(--color-text-tertiary);">
						{auth.user?.email ?? ''}
					</div>
				</div>

				<!-- Theme -->
				<div class="px-3 py-2">
					<div
						class="mb-1.5 text-[11px] font-medium uppercase tracking-wider"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.mail.TopBar.svelte.83fd47ffaa')}
					</div>
					<div class="flex gap-1">
						{#each themeButtons as btn}
							<button
								onclick={() => {
									preferences.setTheme(btn.value);
								}}
								class="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs"
								style="
									background-color: {preferences.theme === btn.value ? 'var(--color-accent-subtle)' : 'transparent'};
									color: {preferences.theme === btn.value ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
									transition: all 80ms ease;
								"
							>
								<svg
									class="h-3 w-3"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={btn.icon} />
								</svg>
								{btn.label}
							</button>
						{/each}
					</div>
				</div>

				<!-- Density -->
				<div class="border-t px-3 py-2" style="border-color: var(--color-border-secondary);">
					<div
						class="mb-1.5 text-[11px] font-medium uppercase tracking-wider"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.mail.TopBar.svelte.0e2c0193cf')}
					</div>
					<div class="flex flex-col gap-0.5">
						{#each densityButtons as btn}
							<button
								onclick={() => {
									preferences.setDensity(btn.value);
								}}
								class="flex w-full cursor-pointer items-center rounded-md px-2 py-1 text-left text-xs"
								style="
									background-color: {preferences.density === btn.value
									? 'var(--color-accent-subtle)'
									: 'transparent'};
									color: {preferences.density === btn.value ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
									transition: all 80ms ease;
								"
							>
								{btn.label}
							</button>
						{/each}
					</div>
				</div>

				<!-- Export keys -->
				{#if vault.privateKey}
					<div class="border-t px-3 py-2" style="border-color: var(--color-border-secondary);">
						<div
							class="mb-1.5 text-[11px] font-medium uppercase tracking-wider"
							style="color: var(--color-text-tertiary);"
						>
							{$i18nText('web.routes.mail.TopBar.svelte.eb61e30882')}
						</div>
						<button
							onclick={() => {
								downloadPublicKey();
								closeDropdown();
							}}
							class="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs"
							style="color: var(--color-text-secondary); transition: background-color 80ms ease;"
						>
							<svg
								class="h-3.5 w-3.5 shrink-0"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DOWNLOAD} />
							</svg>
							{$i18nText('web.routes.mail.TopBar.svelte.c15e07c74a')}
						</button>
					</div>
				{/if}

				<!-- Settings -->
				<div class="border-t" style="border-color: var(--color-border-secondary);">
					<button
						onclick={() => {
							closeDropdown();
							goto('/settings');
						}}
						class="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-sm"
						style="color: var(--color-text-secondary); transition: color 80ms ease;"
					>
						<svg
							class="h-4 w-4"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_SETTINGS} />
						</svg>
						{$i18nText('web.routes.mail.TopBar.svelte.c1469d6b1b')}
					</button>
				</div>

				<!-- Sign out -->
				<div class="border-t" style="border-color: var(--color-border-secondary);">
					<button
						onclick={handleLogout}
						class="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-sm"
						style="color: var(--color-text-secondary); transition: color 80ms ease;"
					>
						<svg
							class="h-4 w-4"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_LOGOUT} />
						</svg>
						{$i18nText('web.routes.mail.TopBar.svelte.6de576788d')}
					</button>
				</div>
			</div>
		{/if}
	</div>
</header>

<!-- Mobile search overlay -->
{#if mobileSearchOpen}
	<div
		class="mobile-search-overlay"
		style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
	>
		<div class="flex items-center gap-2 px-3" style="height: var(--density-topbar-height);">
			<button
				onclick={closeMobileSearch}
				class="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-md"
				style="color: var(--color-text-secondary);"
				aria-label={$i18nText('web.routes.mail.TopBar.svelte.a1b967ff3e')}
			>
				<svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
				</svg>
			</button>
			<div class="relative flex-1">
				<svg
					class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
					style="color: var(--color-text-tertiary);"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_SEARCH} />
				</svg>
				<input
					id="mobile-search-input"
					type="text"
					placeholder={searchPlaceholder}
					bind:value={searchValue}
					onkeydown={(e) => {
						handleSearchKeydown(e);
						if (e.key === 'Escape') closeMobileSearch();
					}}
					oninput={() => {
						if (oninput) oninput(searchValue);
						if (!searchValue.trim()) {
							if (onclear) onclear();
							else mail.clearSearch();
						}
					}}
					disabled={!searchEnabled}
					class="w-full rounded-lg border py-2 pl-9 pr-3 text-sm outline-none"
					style="
						background-color: var(--color-bg-tertiary);
						border-color: var(--color-border-primary);
						color: var(--color-text-primary);
						font-size: 16px;
					"
				/>
			</div>
			{#if searchValue}
				<button
					onclick={() => {
						searchValue = '';
						if (onclear) onclear();
						else mail.clearSearch();
					}}
					class="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-md"
					style="color: var(--color-text-tertiary);"
					aria-label={$i18nText('web.routes.mail.TopBar.svelte.86bd089ff4')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
					</svg>
				</button>
			{/if}
		</div>
	</div>
{/if}

<style>
	.mobile-menu-btn {
		display: none;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		border: none;
		background: transparent;
		border-radius: 6px;
		cursor: pointer;
		color: var(--color-text-secondary);
		-webkit-tap-highlight-color: transparent;
	}

	.mobile-menu-btn:active {
		background-color: var(--color-bg-tertiary);
	}

	.mobile-search-btn {
		display: none;
		align-items: center;
		justify-content: center;
		width: var(--mobile-touch-target, 44px);
		height: var(--mobile-touch-target, 44px);
		border: none;
		background: transparent;
		border-radius: 6px;
		cursor: pointer;
		color: var(--color-text-secondary);
		-webkit-tap-highlight-color: transparent;
	}

	.mobile-search-overlay {
		display: none;
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		z-index: 51;
		border-bottom: 1px solid var(--color-border-primary);
	}

	@media (max-width: 768px) {
		.mobile-menu-btn {
			display: flex;
			width: var(--mobile-touch-target);
			height: var(--mobile-touch-target);
		}

		.mobile-search-btn {
			display: flex;
		}

		.mobile-search-overlay {
			display: block;
		}
	}

	.topbar-desktop-only {
		display: flex;
		align-items: center;
		gap: 0;
	}

	@media (max-width: 768px) {
		.topbar-search-desktop {
			display: none;
		}

		.topbar-desktop-only {
			display: none !important;
		}

		.topbar-spacer {
			flex: 1;
		}
	}
</style>
