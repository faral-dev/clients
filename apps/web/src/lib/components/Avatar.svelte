<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { avatarColor, avatarInitial } from '$lib/utils/avatar.js';

	let {
		email = '',
		name = '',
		size = 32,
		photoUrl = '',
		initials = '',
		online = false,
		showPresence = false
	}: {
		email?: string;
		name?: string;
		size?: number;
		photoUrl?: string;
		initials?: string;
		online?: boolean;
		showPresence?: boolean;
	} = $props();

	let imgError = $state(false);

	function getInitial(): string {
		if (initials) return initials;
		return avatarInitial(name || '', email || '');
	}

	function getColor(): string {
		return avatarColor(email || name || '');
	}

	const dotSize = $derived(Math.max(8, Math.round(size * 0.3)));
	const borderWidth = $derived(Math.max(1.5, Math.round(dotSize * 0.2)));
</script>

<div class="relative inline-flex shrink-0" style="width: {size}px; height: {size}px;">
	{#if photoUrl && !imgError}
		<img
			src={photoUrl}
			alt={name || email || $i18nText('web.lib.components.Avatar.svelte.7381684813')}
			class="shrink-0 rounded-lg object-cover"
			style="width: {size}px; height: {size}px;"
			onerror={() => (imgError = true)}
		/>
	{:else}
		<div
			class="flex shrink-0 items-center justify-center rounded-lg"
			style="width: {size}px; height: {size}px; background-color: {getColor()}; font-size: {size *
				0.4}px;"
		>
			<span class="font-semibold leading-none text-white select-none">{getInitial()}</span>
		</div>
	{/if}

	{#if showPresence}
		<span
			class="absolute rounded-full"
			style="
				width: {dotSize}px;
				height: {dotSize}px;
				bottom: -{borderWidth}px;
				right: -{borderWidth}px;
				background-color: {online
				? 'var(--color-success, #22c55e)'
				: 'var(--color-text-quaternary, #9ca3af)'};
				border: {borderWidth}px solid var(--color-bg-primary, #fff);
			"
		></span>
	{/if}
</div>
