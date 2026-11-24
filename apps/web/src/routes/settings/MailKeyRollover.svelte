<!--
	Settings, Security: replace the account's mail keys by new ones
	(docs/designs/mail-key-rollover.md). The work is in $lib/kms/mail-key-rollover.ts; this
	card asks first, with the app's own dialog, and says what happened.
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import {
		rollOverMailKeys,
		rolloverBlockedReason,
		rolloverMessage
	} from '$lib/kms/mail-key-rollover.js';

	let asking = $state(false);
	let working = $state(false);
	let result = $state<{ ok: boolean; text: string } | null>(null);

	async function start() {
		result = null;
		const blocked = await rolloverBlockedReason();
		if (blocked) {
			result = { ok: false, text: blocked };
			return;
		}
		asking = true;
	}

	async function confirmed() {
		asking = false;
		working = true;
		try {
			result = rolloverMessage(await rollOverMailKeys());
		} finally {
			working = false;
		}
	}
</script>

<div class="card" data-testid="mail-key-rollover">
	<div class="card-header">
		<div class="card-icon">
			<svg
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<path
					d="M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"
				/>
			</svg>
		</div>
		<div>
			<h2 class="card-title">
				{$i18nText('web.routes.settings.MailKeyRollover.svelte.9dd43210c1')}
			</h2>
			<p class="card-subtitle">
				{$i18nText('web.routes.settings.MailKeyRollover.svelte.2047733869')}
			</p>
		</div>
	</div>

	{#if result}
		<div class="msg" class:msg--success={result.ok} class:msg--error={!result.ok} role="status">
			{result.text}
		</div>
	{/if}

	<div class="card-actions">
		<button type="button" class="btn" onclick={start} disabled={working}>
			{working ? $i18nText('context.fc80bbf9245113fa') : $i18nText('context.5cef449989d2f9ca')}
		</button>
	</div>
</div>

{#if asking}
	<ConfirmDialog
		title={$i18nText('web.routes.settings.MailKeyRollover.svelte.97fc9bda2a')}
		message={$i18nText('web.routes.settings.MailKeyRollover.svelte.74bb6bd6ef')}
		confirmLabel={$i18nText('web.routes.settings.MailKeyRollover.svelte.35fd0a2e9b')}
		danger={false}
		onconfirm={confirmed}
		oncancel={() => (asking = false)}
	/>
{/if}

<style>
	.card {
		border: 1px solid var(--color-border-secondary);
		border-radius: var(--radius-md);
		background-color: var(--color-bg-elevated);
		padding: 20px;
		margin-bottom: 16px;
	}
	.card-header {
		display: flex;
		align-items: flex-start;
		gap: 14px;
		margin-bottom: 16px;
	}
	.card-icon {
		width: 32px;
		height: 32px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: var(--radius-sm);
		background-color: var(--color-bg-secondary);
		color: var(--color-text-secondary);
	}
	.card-icon svg {
		width: 16px;
		height: 16px;
	}
	.card-title {
		font-size: 14px;
		font-weight: 600;
		color: var(--color-text-primary);
		margin: 0;
	}
	.card-subtitle {
		font-size: 12px;
		color: var(--color-text-secondary);
		margin: 4px 0 0;
		line-height: 1.5;
	}
	.card-actions {
		display: flex;
		gap: 8px;
	}
	.btn {
		padding: 7px 14px;
		font-size: 13px;
		font-weight: 500;
		border-radius: var(--radius-sm);
		border: none;
		cursor: pointer;
		background-color: var(--color-accent);
		color: #fff;
	}
	.btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.msg {
		font-size: 12px;
		padding: 8px 12px;
		border-radius: var(--radius-sm);
		margin-bottom: 12px;
		line-height: 1.5;
	}
	.msg--success {
		background-color: var(--color-success-subtle, rgba(34, 197, 94, 0.12));
		color: var(--color-success, #16a34a);
	}
	.msg--error {
		background-color: var(--color-danger-subtle);
		color: var(--color-danger);
	}
</style>
