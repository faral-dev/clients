<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	// Fallback when the login-origin handoff is unavailable or expired.
	import { vault } from '$lib/crypto/vault.svelte.js';
	import { session } from '$lib/stores/session.svelte.js';

	let { onunlocked }: { onunlocked?: () => void } = $props();

	let password = $state('');
	let error = $state('');

	async function submit() {
		error = '';
		try {
			// The account's email: the key blob is bound to it.
			await vault.unlock(password, session.user?.email ?? '');
			password = '';
			onunlocked?.();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.UnlockKeys.svelte.d7768a33ba');
		}
	}
</script>

<div class="unlock">
	<p class="unlock-text">
		{$i18nText('admin.lib.components.UnlockKeys.svelte.27fc211161')}
	</p>
	<div class="unlock-row">
		<input
			type="password"
			aria-label={$i18nText('admin.lib.components.UnlockKeys.svelte.d42035436c')}
			bind:value={password}
			placeholder={$i18nText('admin.lib.components.UnlockKeys.svelte.33c2c4a0ff')}
			autocomplete="current-password"
			onkeydown={(e) => e.key === 'Enter' && submit()}
		/>
		<button class="btn btn--primary" onclick={submit} disabled={vault.unlocking || !password}>
			{vault.unlocking
				? $i18nText('admin.lib.components.UnlockKeys.svelte.088fdb05e4')
				: $i18nText('admin.lib.components.UnlockKeys.svelte.9a405335f0')}
		</button>
	</div>
	{#if error}
		<div class="msg msg--error">{error}</div>
	{/if}
</div>

<style>
	.unlock {
		border: 1px dashed var(--color-border-primary);
		border-radius: var(--radius-sm);
		padding: 12px;
		margin-bottom: 12px;
	}

	.unlock-text {
		font-size: 13px;
		color: var(--color-text-secondary);
		line-height: 1.6;
		margin: 0 0 10px;
	}

	.unlock-row {
		display: flex;
		gap: 8px;
		align-items: center;
	}

	.unlock-row input {
		flex: 1;
		padding: 7px 10px;
		font-size: 13px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		color: var(--color-text-primary);
	}

	.unlock-row input:focus {
		outline: none;
		border-color: var(--color-border-focus);
	}
</style>
