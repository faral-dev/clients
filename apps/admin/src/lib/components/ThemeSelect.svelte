<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';

	type Theme = 'light' | 'dark' | 'system';
	const storageKey = 'faral:admin:theme';
	let theme = $state<Theme>('system');

	function apply() {
		const dark =
			theme === 'dark' ||
			(theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
		document.documentElement.dataset.theme = dark ? 'dark' : 'light';
	}

	function changeTheme(value: Theme) {
		if (value !== 'light' && value !== 'dark' && value !== 'system') return;
		theme = value;
		try {
			localStorage.setItem(storageKey, theme);
		} catch {
			/* Theme still works when storage is unavailable. */
		}
		apply();
	}

	onMount(() => {
		try {
			const saved = localStorage.getItem(storageKey);
			if (saved === 'light' || saved === 'dark' || saved === 'system') theme = saved;
		} catch {
			/* Follow the system when storage is unavailable. */
		}
		apply();
		const media = window.matchMedia('(prefers-color-scheme: dark)');
		media.addEventListener('change', apply);
		return () => media.removeEventListener('change', apply);
	});
</script>

<div
	class="theme-control"
	role="group"
	aria-label={$i18nText('admin.lib.components.ThemeSelect.svelte.4177f61423')}
>
	<div class="theme-label">{$i18nText('admin.lib.components.ThemeSelect.svelte.21a320b834')}</div>
	<div class="theme-options">
		{#each [{ value: 'light', label: $i18nText('context.892e67d35eb12997'), icon: 'M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0z' }, { value: 'dark', label: $i18nText('context.d17d23789d57decc'), icon: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' }, { value: 'system', label: $i18nText('context.47959b3e512e2c75'), icon: 'M2 3h20v14H2zM8 21h8M12 17v4' }] as option}
			<button
				onclick={() => changeTheme(option.value as Theme)}
				aria-pressed={theme === option.value}
			>
				<svg
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"
					><path d={option.icon} stroke-linecap="round" stroke-linejoin="round" /></svg
				>
				{option.label}
			</button>
		{/each}
	</div>
</div>

<style>
	.theme-control {
		padding: 8px 12px;
	}
	.theme-label {
		margin-bottom: 6px;
		font-size: 11px;
		font-weight: 500;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--color-text-tertiary);
	}
	.theme-options {
		display: flex;
		gap: 4px;
	}
	button {
		display: flex;
		flex: 1;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 4px 8px;
		border-radius: 6px;
		font-size: 12px;
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	button[aria-pressed='true'] {
		background: var(--color-accent-subtle);
		color: var(--color-accent);
	}
	button:hover {
		background: var(--color-bg-tertiary);
	}
	button:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	svg {
		width: 12px;
		height: 12px;
		flex-shrink: 0;
	}
</style>
