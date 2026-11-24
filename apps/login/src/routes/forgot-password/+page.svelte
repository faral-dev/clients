<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import AuthShell from '$lib/components/AuthShell.svelte';
	import { recoverAccount, recoveryFormError } from '$lib/recovery.js';

	// Recover an account with its recovery phrase and set a new password. The phrase and both
	// passwords stay in this page; see $lib/recovery.ts for what is sent.
	let email = $state('');
	let phrase = $state('');
	let password = $state('');
	let confirmPassword = $state('');
	let submitting = $state(false);
	let statusText = $state('');
	let errorMessage = $state('');
	let done = $state(false);

	async function handleSubmit() {
		if (submitting) return;
		errorMessage = recoveryFormError(email, phrase, password, confirmPassword);
		if (errorMessage) return;

		submitting = true;
		try {
			await recoverAccount({ email, phrase, newPassword: password }, (s) => (statusText = s));
			phrase = '';
			password = '';
			confirmPassword = '';
			done = true;
		} catch (err) {
			errorMessage =
				err instanceof Error && err.message
					? err.message
					: $i18nText('login.routes.forgot.password.page.svelte.3d13154b4a');
		} finally {
			submitting = false;
			statusText = '';
		}
	}
</script>

<svelte:head>
	<title>{$i18nText('login.routes.forgot.password.page.svelte.d6f01e6a45')}</title>
</svelte:head>

<AuthShell tagline={$i18nText('label.77ab4a04454a41aef45b.2')}>
	{#if done}
		<div class="auth-card">
			<h2 class="auth-card-title">
				{$i18nText('login.routes.forgot.password.page.svelte.bcc359e689')}
			</h2>
			<p class="auth-card-subtitle">
				{$i18nText('login.routes.forgot.password.page.svelte.fb45d337f6')}
			</p>
			<a class="auth-submit" href="/"
				>{$i18nText('login.routes.forgot.password.page.svelte.d321d599e9')}</a
			>
		</div>
	{:else}
		<div class="auth-card">
			<h2 class="auth-card-title">
				{$i18nText('login.routes.forgot.password.page.svelte.c2230ae05f')}
			</h2>
			<p class="auth-card-subtitle">
				{$i18nText('login.routes.forgot.password.page.svelte.9f586ee006')}
			</p>

			{#if errorMessage}
				<div class="auth-error" role="alert">
					<svg class="auth-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
						<path
							fill-rule="evenodd"
							d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z"
							clip-rule="evenodd"
						/>
					</svg>
					<span>{errorMessage}</span>
				</div>
			{/if}

			<div class="auth-field">
				<label for="email">{$i18nText('login.routes.forgot.password.page.svelte.125cb3cd67')}</label
				>
				<input
					id="email"
					type="email"
					bind:value={email}
					autocomplete="username"
					disabled={submitting}
				/>
			</div>

			<div class="auth-field">
				<label for="phrase"
					>{$i18nText('login.routes.forgot.password.page.svelte.bc2ab8b617')}</label
				>
				<textarea
					id="phrase"
					bind:value={phrase}
					rows="4"
					autocomplete="off"
					autocapitalize="none"
					spellcheck="false"
					disabled={submitting}
					aria-describedby="phrase-hint"
				></textarea>
				<p id="phrase-hint" class="auth-field-hint">
					{$i18nText('login.routes.forgot.password.page.svelte.30aa6ffe52')}
				</p>
			</div>

			<div class="auth-field">
				<label for="password"
					>{$i18nText('login.routes.forgot.password.page.svelte.99cd5bd522')}</label
				>
				<input
					id="password"
					type="password"
					bind:value={password}
					autocomplete="new-password"
					disabled={submitting}
					aria-describedby="password-hint"
				/>
				<p id="password-hint" class="auth-field-hint">
					{$i18nText('login.routes.forgot.password.page.svelte.fcd8c73384')}
				</p>
			</div>

			<div class="auth-field">
				<label for="confirm"
					>{$i18nText('login.routes.forgot.password.page.svelte.8afecf3c6b')}</label
				>
				<input
					id="confirm"
					type="password"
					bind:value={confirmPassword}
					autocomplete="new-password"
					disabled={submitting}
					onkeydown={(e) => e.key === 'Enter' && handleSubmit()}
				/>
			</div>

			<button type="button" class="auth-submit" onclick={handleSubmit} disabled={submitting}>
				{#if submitting}
					<svg class="auth-spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
					{$i18nText('login.routes.forgot.password.page.svelte.aaf362a7a3')}
				{:else}
					{$i18nText('login.routes.forgot.password.page.svelte.6eed696f6d')}
				{/if}
			</button>

			{#if statusText}
				<p class="auth-status" aria-live="polite">{statusText}</p>
			{/if}

			<div class="auth-link-row">
				<a href="/" class="auth-link"
					>{$i18nText('login.routes.forgot.password.page.svelte.7ee223e737')}</a
				>
			</div>
		</div>
	{/if}
</AuthShell>

<style>
	/* Colours, border and focus ring come from .auth-field in app.css, as for inputs. */
	textarea {
		resize: vertical;
		line-height: 1.5;
	}
</style>
