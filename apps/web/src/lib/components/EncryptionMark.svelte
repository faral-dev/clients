<!--
	How a message is encrypted, as one small shield. The colour carries the meaning and the
	text is there on hover and for a screen reader; nothing else is written next to it.

	  post-quantum  purple  every recipient gets it under ML-KEM
	  pgp           green   encrypted end to end with ordinary PGP
	  stored        grey    travelled unencrypted; Faral keeps it encrypted
	  unverified    amber   encrypted, but the sender's signature could not be checked
-->
<script lang="ts" module>
	import { translate } from '@faral/i18n';
	export type EncryptionLevel = 'post-quantum' | 'pgp' | 'stored' | 'unverified';

	const ENCRYPTION_HINT_IDS = {
		'post-quantum': 'encryption.hint.postQuantum',
		pgp: 'encryption.hint.pgp',
		stored: 'encryption.hint.stored',
		unverified: 'encryption.hint.unverified'
	} as const;
	export const ENCRYPTION_HINT: Record<EncryptionLevel, string> = {
		get 'post-quantum'() {
			return translate('encryption.hint.postQuantum');
		},
		get pgp() {
			return translate('encryption.hint.pgp');
		},
		get stored() {
			return translate('encryption.hint.stored');
		},
		get unverified() {
			return translate('encryption.hint.unverified');
		}
	};

	const COLOR: Record<EncryptionLevel, string> = {
		'post-quantum': 'var(--color-post-quantum, #7c3aed)',
		pgp: 'var(--color-success, #16a34a)',
		stored: 'var(--color-text-tertiary, #9ca3af)',
		unverified: 'var(--color-warning, #f59e0b)'
	};
</script>

<script lang="ts">
	import { t as i18nText } from '@faral/i18n';
	let {
		level,
		hint,
		size = 14
	}: { level: EncryptionLevel; hint?: string; size?: number } = $props();
	let text = $derived(hint ?? $i18nText(ENCRYPTION_HINT_IDS[level]));
</script>

<span
	class="mark"
	role="img"
	title={text}
	aria-label={text}
	data-encryption={level}
	style="color: {COLOR[level]};"
>
	<svg
		width={size}
		height={size}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
		{#if level === 'unverified'}
			<path d="M12 8v4" /><path d="M12 16h.01" />
		{:else if level !== 'stored'}
			<path d="M9 12l2 2 4-4" />
		{/if}
	</svg>
</span>

<style>
	.mark {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
		cursor: default;
	}
</style>
