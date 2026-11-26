<!--
	A warning next to a chat message that the server had in readable form.

	Every chat message is encrypted in the browser. A message that arrives without ciphertext
	was written or changed outside that path, so nothing proves that the person shown wrote it.
	The label says so in words; the full explanation is the tooltip and the accessible name.

	`compact` leaves only the icon, for a narrow place such as a one-line preview.
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	let { compact = false }: { compact?: boolean } = $props();
	let hint = $derived($i18nText('chat.unencrypted.hint'));
	let label = $derived($i18nText('chat.unencrypted.label'));
</script>

<span
	class="unencrypted-mark"
	class:compact
	role="img"
	title={hint}
	aria-label="{label}. {hint}"
	data-testid="unencrypted-mark"
>
	<svg
		width="12"
		height="12"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
		<path d="M12 9v4" /><path d="M12 17h.01" />
	</svg>
	{#if !compact}
		<span class="text" aria-hidden="true">{label}</span>
	{/if}
</span>

<style>
	.unencrypted-mark {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		flex-shrink: 0;
		vertical-align: baseline;
		padding: 0 5px;
		border: 1px solid var(--color-warning, #f59e0b);
		border-radius: 9999px;
		background: var(--color-warning-subtle, rgba(245, 158, 11, 0.08));
		font-size: 10px;
		font-weight: 600;
		line-height: 15px;
		white-space: nowrap;
		cursor: default;
	}
	.unencrypted-mark.compact {
		padding: 0;
		border: none;
		background: none;
	}
	.unencrypted-mark svg {
		color: var(--color-warning, #f59e0b);
	}
	/* The words take the colour of the place the mark is in, so it also reads on the dark
	   panel beside a call. */
	.text {
		color: inherit;
	}
</style>
