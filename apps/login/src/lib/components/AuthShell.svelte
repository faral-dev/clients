<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import FaralMark from '@faral/ui/FaralMark.svelte';
	import { onMount } from 'svelte';
	import type { Snippet } from 'svelte';
	import { theme } from '$lib/theme.svelte.js';

	type Props = {
		/** Shown under the wordmark. */
		tagline?: string;
		/** The card(s) this page puts in the centre of the shell. */
		children: Snippet;
	};

	let { tagline: taglineOverride, children }: Props = $props();
	const tagline = $derived(taglineOverride ?? $i18nText('default.5bbd029417c5fdf41249.0'));

	onMount(() => theme.init());
</script>

<!--
	The chrome every unauthenticated page shares: blurred app preview, accent wash, wordmark,
	theme toggle and footer. It lives here rather than on the sign-in page so that sign-in and
	join cannot drift apart — join was built with raw Tailwind greys and looked like a
	different product.
-->

<button
	type="button"
	class="theme-toggle"
	onclick={() => theme.toggle()}
	aria-label={theme.isDark
		? $i18nText('login.lib.components.AuthShell.svelte.8e121d0095')
		: $i18nText('login.lib.components.AuthShell.svelte.fc0ee0b17e')}
>
	{#if theme.isDark}
		<!-- Sun icon -->
		<svg
			class="theme-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="5" />
			<line x1="12" y1="1" x2="12" y2="3" />
			<line x1="12" y1="21" x2="12" y2="23" />
			<line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
			<line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
			<line x1="1" y1="12" x2="3" y2="12" />
			<line x1="21" y1="12" x2="23" y2="12" />
			<line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
			<line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
		</svg>
	{:else}
		<!-- Moon icon -->
		<svg
			class="theme-icon"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.5"
			stroke-linecap="round"
			stroke-linejoin="round"
			aria-hidden="true"
		>
			<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
		</svg>
	{/if}
</button>

<div class="auth-page">
	<!-- Blurred mock app background -->
	<div class="bg-preview" aria-hidden="true">
		<div class="bg-rail"></div>
		<div class="bg-sidebar">
			<div class="bg-sidebar-item bg-sidebar-item--active"></div>
			<div class="bg-sidebar-item"></div>
			<div class="bg-sidebar-item"></div>
			<div class="bg-sidebar-item bg-sidebar-item--short"></div>
		</div>
		<div class="bg-list">
			{#each Array(8) as _, i}
				<div class="bg-list-row" style="opacity: {1 - i * 0.1}"></div>
			{/each}
		</div>
		<div class="bg-reader">
			<div class="bg-reader-header"></div>
			<div class="bg-reader-line"></div>
			<div class="bg-reader-line bg-reader-line--short"></div>
			<div class="bg-reader-line"></div>
		</div>
	</div>

	<!-- Gradient overlay -->
	<div class="bg-overlay"></div>

	<!-- Centered content -->
	<div class="auth-wrapper">
		<div class="auth-header">
			<div class="logo-row">
				<span class="logo-icon"><FaralMark id="auth-mark" /></span>
				<span class="logo-text"
					>{$i18nText('login.lib.components.AuthShell.svelte.50ce8a41b8')}</span
				>
			</div>
			<p class="tagline">{tagline}</p>
		</div>

		{@render children()}

		<div class="auth-footer">
			<span>{$i18nText('login.lib.components.AuthShell.svelte.e78af9bd53')}</span>
			<span class="footer-dot">&middot;</span>
			<a href="https://faral.io/privacy" class="footer-link"
				>{$i18nText('login.lib.components.AuthShell.svelte.f1166b128c')}</a
			>
			<span class="footer-dot">&middot;</span>
			<a href="https://faral.io/terms" class="footer-link"
				>{$i18nText('login.lib.components.AuthShell.svelte.930634fa3c')}</a
			>
		</div>
	</div>
</div>

<style>
	/* ── Theme toggle ── */
	.theme-toggle {
		position: fixed;
		top: 20px;
		right: 20px;
		z-index: 10;
		width: 40px;
		height: 40px;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: var(--radius-md);
		background-color: rgba(255, 255, 255, 0.05);
		color: var(--color-text-secondary);
		cursor: pointer;
		transition:
			background-color var(--transition-fast),
			color var(--transition-fast);
	}

	.theme-toggle:hover {
		background-color: rgba(255, 255, 255, 0.1);
		color: var(--color-text-primary);
	}

	.theme-toggle:focus-visible {
		outline: 2px solid var(--color-border-focus);
		outline-offset: 2px;
	}

	:global([data-theme='light']) .theme-toggle {
		background-color: rgba(0, 0, 0, 0.04);
	}
	:global([data-theme='light']) .theme-toggle:hover {
		background-color: rgba(0, 0, 0, 0.08);
	}

	.theme-icon {
		width: 18px;
		height: 18px;
		transition: transform 0.3s ease;
	}

	.theme-toggle:active .theme-icon {
		transform: rotate(30deg) scale(0.9);
	}

	/* ── Page root ── */
	.auth-page {
		position: fixed;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		background-color: var(--color-bg-primary);
		overflow-y: auto;
	}

	/* ── Blurred background preview ── */
	.bg-preview {
		position: absolute;
		inset: 0;
		display: flex;
		opacity: 0.07;
		filter: blur(2px);
		pointer-events: none;
	}

	.bg-rail {
		width: 56px;
		flex-shrink: 0;
		background-color: var(--color-pane-rail);
	}

	.bg-sidebar {
		width: 200px;
		flex-shrink: 0;
		background-color: var(--color-pane-sidebar);
		padding: 16px 12px;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.bg-sidebar-item {
		height: 32px;
		border-radius: 6px;
		background-color: var(--color-bg-tertiary);
		opacity: 0.5;
	}
	.bg-sidebar-item--active {
		background-color: var(--color-accent);
		opacity: 0.3;
	}
	.bg-sidebar-item--short {
		width: 60%;
	}

	.bg-list {
		width: 340px;
		flex-shrink: 0;
		background-color: var(--color-pane-list);
		border-left: 1px solid var(--color-border-secondary);
		border-right: 1px solid var(--color-border-secondary);
		padding: 12px 0;
	}

	.bg-list-row {
		height: 44px;
		margin: 0 12px 4px;
		border-radius: 6px;
		background-color: var(--color-bg-tertiary);
		opacity: 0.4;
	}

	.bg-reader {
		flex: 1;
		background-color: var(--color-pane-reader);
		padding: 32px 40px;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.bg-reader-header {
		height: 24px;
		width: 60%;
		border-radius: 4px;
		background-color: var(--color-bg-tertiary);
		opacity: 0.5;
		margin-bottom: 8px;
	}

	.bg-reader-line {
		height: 12px;
		width: 90%;
		border-radius: 3px;
		background-color: var(--color-bg-tertiary);
		opacity: 0.3;
	}
	.bg-reader-line--short {
		width: 65%;
	}

	/* ── Gradient overlay ── */
	.bg-overlay {
		position: absolute;
		inset: 0;
		background: radial-gradient(
			ellipse at 50% 40%,
			color-mix(in srgb, var(--color-accent) 8%, transparent) 0%,
			var(--color-bg-primary) 70%
		);
		pointer-events: none;
	}

	/* ── Centered wrapper ── */
	.auth-wrapper {
		position: relative;
		z-index: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		max-width: 500px;
		padding: 32px 24px;
		margin: auto;
		animation: slideUp 400ms ease;
	}

	/* ── Header ── */
	.auth-header {
		text-align: center;
		margin-bottom: 32px;
	}

	.logo-row {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 10px;
	}

	.logo-icon {
		display: inline-block;
		width: 36px;
		height: 36px;
	}

	.logo-icon :global(svg) {
		display: block;
		width: 100%;
		height: 100%;
	}

	.logo-text {
		font-size: 32px;
		font-weight: 700;
		letter-spacing: -0.02em;
		color: var(--color-brand);
	}

	.tagline {
		margin-top: 8px;
		font-size: 14px;
		color: var(--color-text-secondary);
	}

	/* ── Footer ── */
	.auth-footer {
		margin-top: 24px;
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--color-text-tertiary);
	}

	.footer-dot {
		color: var(--color-text-tertiary);
	}

	.footer-link {
		color: var(--color-text-tertiary);
		text-decoration: none;
		transition: color var(--transition-fast);
	}

	.footer-link:hover {
		color: var(--color-text-secondary);
	}

	/* ── Mobile adjustments ── */
	@media (max-width: 480px) {
		.auth-wrapper {
			max-width: 100%;
			padding: 24px 16px;
		}
		.bg-preview {
			display: none;
		}
	}
</style>
