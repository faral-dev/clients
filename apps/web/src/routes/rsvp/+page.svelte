<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import FaralMark from '@faral/ui/FaralMark.svelte';
	import { page } from '$app/state';
	import { API_URL } from '$lib/config.js';
	import { onMount } from 'svelte';

	// Opening this page records nothing. A mail scanner or a link preview opens every link in a
	// mail, so the answer is sent only when the person presses the button.
	let status = $state<'checking' | 'confirm' | 'loading' | 'success' | 'error'>('checking');
	let token = '';
	let chosen = $state('');
	const CHOICES: Record<string, string> = $derived({
		accepted: $i18nText('web.routes.rsvp.page.svelte.f4acd9b727'),
		tentative: $i18nText('web.routes.rsvp.page.svelte.d9957bd29f'),
		declined: $i18nText('web.routes.rsvp.page.svelte.6ca3b9b073')
	});
	let errorMessage = $state('');
	let eventTitle = $state('');
	let responseStatus = $state('');
	let responseLabel = $state('');
	const RESPONSE_LABELS: Record<string, string> = $derived({
		accepted: $i18nText('rsvp.accepted'),
		tentative: $i18nText('rsvp.tentative'),
		declined: $i18nText('rsvp.declined')
	});

	onMount(() => {
		token = page.url.searchParams.get('token') ?? '';
		const rsvpStatus = page.url.searchParams.get('status');

		if (!token || !rsvpStatus) {
			status = 'error';
			errorMessage = $i18nText('web.routes.rsvp.page.svelte.84569eefd4');
			return;
		}

		if (!Object.hasOwn(CHOICES, rsvpStatus)) {
			status = 'error';
			errorMessage = $i18nText('web.routes.rsvp.page.svelte.8ec7478909');
			return;
		}
		chosen = rsvpStatus;
		status = 'confirm';
	});

	async function send() {
		if (status !== 'confirm') return;
		const rsvpStatus = chosen;
		status = 'loading';
		try {
			const base = API_URL ? `${API_URL}/api` : '/api';
			const res = await fetch(`${base}/rsvp`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ token, status: rsvpStatus })
			});

			const data = await res.json();

			if (!res.ok || !data.ok) {
				status = 'error';
				errorMessage = data.error || $i18nText('web.routes.rsvp.page.svelte.c4f99ed54e');
				return;
			}

			eventTitle = data.title || $i18nText('web.routes.rsvp.page.svelte.45acbdaae1');
			responseStatus = data.status;
			responseLabel = data.statusLabel;
			status = 'success';
		} catch {
			status = 'error';
			errorMessage = $i18nText('web.routes.rsvp.page.svelte.abcff0d79e');
		}
	}
</script>

<div class="rsvp-page">
	<div class="rsvp-card">
		<div class="rsvp-header">
			<span class="logo-icon"><FaralMark id="rsvp-mark" /></span>
			<span class="logo-text">faral</span>
		</div>

		{#if status === 'checking'}
			<div class="rsvp-body centered"></div>
		{:else if status === 'confirm'}
			<div class="rsvp-body centered">
				<h2>{$i18nText('web.routes.rsvp.page.svelte.f8fe7008dc')}</h2>
				<p class="subtitle">{$i18nText('web.routes.rsvp.page.svelte.05352dc865')}</p>
				<div
					class="choices"
					role="group"
					aria-label={$i18nText('web.routes.rsvp.page.svelte.faa513bf20')}
				>
					{#each Object.entries(CHOICES) as [value, label] (value)}
						<button
							type="button"
							class="choice"
							class:choice--chosen={chosen === value}
							aria-pressed={chosen === value}
							onclick={() => (chosen = value)}>{label}</button
						>
					{/each}
				</div>
				<button type="button" class="send" onclick={send}
					>{$i18nText('dynamic.2f91ea357088220d', { p0: String(CHOICES[chosen]) })}</button
				>
			</div>
		{:else if status === 'loading'}
			<div class="rsvp-body centered">
				<svg class="spinner" viewBox="0 0 24 24" fill="none">
					<circle
						cx="12"
						cy="12"
						r="10"
						stroke="currentColor"
						stroke-width="2.5"
						stroke-dasharray="31.4 31.4"
						stroke-linecap="round"
					/>
				</svg>
				<p class="loading-text">{$i18nText('web.routes.rsvp.page.svelte.2cf0e21fd6')}</p>
			</div>
		{:else if status === 'error'}
			<div class="rsvp-body centered">
				<div class="status-icon status-icon--error">
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
					>
						<line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
					</svg>
				</div>
				<h2>{$i18nText('web.routes.rsvp.page.svelte.42da49c75b')}</h2>
				<p class="subtitle">{errorMessage}</p>
			</div>
		{:else if status === 'success'}
			<div class="rsvp-body centered">
				{#if responseStatus === 'accepted'}
					<div class="status-icon status-icon--accepted">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<polyline points="20 6 9 17 4 12" />
						</svg>
					</div>
				{:else if responseStatus === 'tentative'}
					<div class="status-icon status-icon--tentative">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							stroke-linecap="round"
						>
							<line x1="12" y1="8" x2="12" y2="13" /><circle
								cx="12"
								cy="17"
								r="0.5"
								fill="currentColor"
							/>
						</svg>
					</div>
				{:else}
					<div class="status-icon status-icon--declined">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							stroke-linecap="round"
						>
							<line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
						</svg>
					</div>
				{/if}
				<h2>{$i18nText('web.routes.rsvp.page.svelte.d6a9c3b686')}</h2>
				<p class="event-title">{eventTitle}</p>
				<p class="response-text">
					<span class="response-label response-label--{responseStatus}"
						>{$i18nText('bound.e75a7165e7e1e03e034b.15', {
							p0: RESPONSE_LABELS[responseStatus] ?? responseLabel
						})}</span
					>
				</p>
				<p class="footnote">{$i18nText('web.routes.rsvp.page.svelte.a7564b8a76')}</p>
			</div>
		{/if}
	</div>
</div>

<style>
	.rsvp-page {
		min-height: 100vh;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 20px;
		background-color: var(--color-bg-primary, #0f1019);
	}

	.rsvp-card {
		width: 100%;
		max-width: 440px;
		border-radius: var(--radius-md, 10px);
		border: 1px solid rgba(255, 255, 255, 0.08);
		background-color: var(--color-bg-elevated, #1a1b2e);
		box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
		overflow: hidden;
	}

	:global([data-theme='light']) .rsvp-card {
		border-color: var(--color-border-primary, #e0e2ea);
		box-shadow: 0 8px 32px rgba(0, 0, 0, 0.1);
	}

	.rsvp-header {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 24px;
		border-bottom: 1px solid rgba(255, 255, 255, 0.06);
	}

	:global([data-theme='light']) .rsvp-header {
		border-color: var(--color-border-secondary, #eee);
	}

	.logo-icon {
		display: inline-block;
		width: 28px;
		height: 28px;
	}

	.logo-icon :global(svg) {
		display: block;
		width: 100%;
		height: 100%;
	}

	.logo-text {
		font-size: 22px;
		font-weight: 700;
		letter-spacing: -0.02em;
		color: var(--color-brand, #aaa5ff);
	}

	.rsvp-body {
		padding: 40px 32px;
	}

	.centered {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
	}

	.choices {
		display: flex;
		gap: 8px;
		margin: 20px 0 16px;
	}

	.choice {
		padding: 8px 14px;
		border-radius: var(--radius-md, 10px);
		border: 1px solid var(--color-border-primary, rgba(255, 255, 255, 0.16));
		background: transparent;
		color: var(--color-text-secondary, #9b9fb5);
		font-size: 14px;
		cursor: pointer;
	}

	.choice--chosen {
		border-color: var(--color-brand, #aaa5ff);
		color: var(--color-text-primary, #e4e5f1);
		font-weight: 600;
	}

	.send {
		padding: 10px 18px;
		border: none;
		border-radius: var(--radius-md, 10px);
		background: var(--color-brand, #6251ff);
		color: #fff;
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
	}

	.choice:focus-visible,
	.send:focus-visible {
		outline: 2px solid var(--color-brand, #aaa5ff);
		outline-offset: 2px;
	}

	.spinner {
		width: 32px;
		height: 32px;
		color: var(--color-text-tertiary, #4e5171);
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.loading-text {
		margin-top: 16px;
		font-size: 14px;
		color: var(--color-text-tertiary, #4e5171);
	}

	.status-icon {
		width: 56px;
		height: 56px;
		border-radius: 50%;
		display: flex;
		align-items: center;
		justify-content: center;
		margin-bottom: 20px;
	}

	.status-icon svg {
		width: 28px;
		height: 28px;
	}

	.status-icon--accepted {
		background-color: rgba(34, 197, 94, 0.15);
		color: #22c55e;
	}

	.status-icon--tentative {
		background-color: rgba(234, 179, 8, 0.15);
		color: #eab308;
	}

	.status-icon--declined {
		background-color: rgba(239, 68, 68, 0.15);
		color: #ef4444;
	}

	.status-icon--error {
		background-color: rgba(239, 68, 68, 0.15);
		color: #ef4444;
	}

	h2 {
		font-size: 18px;
		font-weight: 600;
		color: var(--color-text-primary, #e4e5f1);
		margin-bottom: 8px;
	}

	.subtitle {
		font-size: 14px;
		color: var(--color-text-secondary, #9b9fb5);
		line-height: 1.5;
	}

	.event-title {
		font-size: 15px;
		font-weight: 500;
		color: var(--color-text-secondary, #9b9fb5);
		margin-bottom: 12px;
	}

	.response-text {
		font-size: 14px;
		color: var(--color-text-secondary, #9b9fb5);
	}

	.response-label {
		font-weight: 600;
	}

	.response-label--accepted {
		color: #22c55e;
	}
	.response-label--tentative {
		color: #eab308;
	}
	.response-label--declined {
		color: #ef4444;
	}

	.footnote {
		margin-top: 8px;
		font-size: 12px;
		color: var(--color-text-tertiary, #4e5171);
	}

	@media (max-width: 480px) {
		.rsvp-card {
			border-radius: 8px;
		}
		.rsvp-body {
			padding: 32px 24px;
		}
	}
</style>
