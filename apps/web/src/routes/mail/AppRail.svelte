<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { FEEDBACK_URL } from '$lib/config.js';
	import { browser } from '$app/env';
	import { goto } from '$app/navigation';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { auth } from '$lib/stores/auth.svelte.js';
	let { activeApp = 'mail' }: { activeApp?: string } = $props();

	// Checked at component init — $state ensures reactivity during hydration.
	// browser guard prevents SSR window access; on client, checks for Tauri runtime.
	let isDesktop = $state(browser && '__TAURI_INTERNALS__' in window);

	type AppItem = {
		id: string;
		/** The app mark in /app-icons, exactly as supplied in the brand source. */
		/** Chat has the mark for chat and calls, faral-meet.svg; the brand source has no other. */
		icon: string;
		label: string;
		path?: string;
	};

	const apps: AppItem[] = $derived([
		{
			id: 'mail',
			icon: '/app-icons/faral-mail.svg',
			label: $i18nText('context.d0b94ffd7d13a3a5'),
			path: '/mail'
		},
		{
			id: 'calendar',
			icon: '/app-icons/faral-calendar.svg',
			label: $i18nText('context.1e4ad4b4ec33d8f5'),
			path: '/calendar'
		},
		...(auth.isOrganization
			? [
					{
						id: 'chat',
						icon: '/app-icons/faral-meet.svg',
						label: $i18nText('context.45198ed5ac636946'),
						path: '/chat'
					}
				]
			: []),
		{
			id: 'contacts',
			icon: '/app-icons/faral-contacts.svg',
			label: $i18nText('context.c19b8eae4d62178d'),
			path: '/contacts'
		},
		{
			id: 'drive',
			icon: '/app-icons/faral-drive.svg',
			label: $i18nText('context.a9535d7e7a7d4b1f'),
			path: '/drive'
		},
		{
			id: 'docs',
			icon: '/app-icons/faral-docs.svg',
			label: $i18nText('context.3ca4eeea4e026b8d'),
			path: '/docs'
		}
	]);

	async function handleClick(item: AppItem) {
		if (item.id === activeApp) return;
		if (item.path) {
			await goto(item.path);
			return;
		}
		toast.info($i18nText('dynamic.8e3f79ed6747fcfe', { p0: String(item.label) }));
	}

	// The feedback page of the deployment (FEEDBACK_URL in the runtime configuration). It opens as
	// its own page, in a new tab (or the system browser on desktop), never as a script inside this
	// app: a third-party script here would run with access to every decrypted message and key, and
	// the app's Content-Security-Policy allows script only from this origin.

	async function openFeedback() {
		if ('__TAURI_INTERNALS__' in window) {
			const { open } = await import('@tauri-apps/plugin-shell');
			await open(FEEDBACK_URL);
			return;
		}
		window.open(FEEDBACK_URL, '_blank', 'noopener,noreferrer');
	}
</script>

<nav
	class="flex h-full w-12 shrink-0 flex-col items-center pt-3"
	style="background-color: var(--color-pane-rail);"
>
	<div class="flex flex-col items-center gap-1.5">
		{#each apps as item}
			{#if item.id === 'drive' && isDesktop}{:else}
				{@const isActive = item.id === activeApp}
				<button
					onclick={() => handleClick(item)}
					class="rail-btn relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg"
					style="
					background-color: {isActive ? 'var(--color-accent-subtle)' : 'transparent'};
					color: {isActive ? 'var(--color-accent)' : 'var(--color-text-tertiary)'};
				"
					title={item.label}
					aria-label={item.label}
				>
					{#if isActive}
						<div
							class="absolute left-[-1px] top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full"
							style="background-color: var(--color-accent);"
						></div>
					{/if}
					<!-- Decorative: the button carries the name. The marks keep their own colours. -->
					<img class="h-7 w-7" src={item.icon} alt="" draggable="false" />
				</button>
			{/if}
		{/each}
	</div>

	{#if FEEDBACK_URL}
		<div class="mt-auto pb-3">
			<button
				onclick={openFeedback}
				class="rail-btn flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.mail.AppRail.svelte.21f786f512')}
				aria-label={$i18nText('web.routes.mail.AppRail.svelte.86c8215985')}
			>
				<svg
					class="h-[22px] w-[22px]"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					viewBox="0 0 24 24"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9 5.25h.008v.008H12v-.008z"
					/>
				</svg>
			</button>
		</div>
	{/if}
</nav>

<style>
	.rail-btn {
		transition:
			background-color 80ms ease,
			color 80ms ease;
	}
	.rail-btn:hover {
		background-color: var(--color-accent-subtle) !important;
		color: var(--color-text-secondary) !important;
	}
</style>
