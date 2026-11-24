<script lang="ts">
	import LanguageSetting from '@faral/i18n/LanguageSetting.svelte';
	import { t as i18nText } from '@faral/i18n';

	import { session } from '$lib/stores/session.svelte.js';
	import { ICON_SETTINGS, ICON_LOGOUT } from '$lib/icons.js';
	import ThemeSelect from './ThemeSelect.svelte';

	let { signOut }: { signOut: () => Promise<void> } = $props();
	let panel: HTMLDivElement;
	let open = $state(false);
	const name = $derived(
		session.user?.name ||
			session.user?.email?.split('@')[0] ||
			$i18nText('context.496f262a5462bb71')
	);
	// Same deterministic palette and email hash as the app's Avatar component.
	const color = $derived.by(() => {
		const key = session.user?.email || name;
		let hash = 0;
		for (let i = 0; i < key.length; i++) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
		return ['#5E5ADB', '#10b981', '#f59e0b', '#3b82f6', '#ef4444', '#8b5cf6', '#06b6d4', '#f97316'][
			Math.abs(hash) % 8
		];
	});
</script>

<button
	class="avatar-trigger"
	popovertarget="admin-account-menu"
	aria-label={$i18nText('admin.lib.components.AccountMenu.svelte.ff5f41a6de')}
	aria-expanded={open}
	aria-controls="admin-account-menu"
	title={session.user?.email}
>
	<span class="avatar" style:background-color={color} aria-hidden="true"
		>{name.charAt(0).toUpperCase()}</span
	>
</button>
<div
	bind:this={panel}
	id="admin-account-menu"
	popover="auto"
	role="region"
	aria-label={$i18nText('admin.lib.components.AccountMenu.svelte.39c9eb2f69')}
	ontoggle={(event) => (open = event.newState === 'open')}
>
	<div class="account-info">
		<div class="account-name">{name}</div>
		<div class="account-email">{session.user?.email}</div>
	</div>
	<!-- Keep mounted while closed so System continues following OS changes. -->
	<ThemeSelect />
	<div class="account-language"><LanguageSetting compact /></div>
	<div class="account-action">
		<a href="/settings" onclick={() => panel.hidePopover()}>
			<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"
				><path d={ICON_SETTINGS} stroke-linecap="round" stroke-linejoin="round" /></svg
			>
			{$i18nText('admin.lib.components.AccountMenu.svelte.1d08074db5')}
		</a>
	</div>
	<div class="account-action">
		<button
			onclick={() => {
				panel.hidePopover();
				void signOut();
			}}
		>
			<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"
				><path d={ICON_LOGOUT} stroke-linecap="round" stroke-linejoin="round" /></svg
			>
			{$i18nText('admin.lib.components.AccountMenu.svelte.a73be24d3d')}
		</button>
	</div>
</div>

<style>
	.avatar-trigger {
		display: flex;
		align-items: center;
		padding: 4px 6px;
		border-radius: var(--radius-lg);
		cursor: pointer;
	}
	.avatar {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border-radius: var(--radius-lg);
		font-size: 11.2px;
		font-weight: 600;
		color: white;
		line-height: 1;
	}
	#admin-account-menu {
		position: fixed;
		inset: 48px 16px auto auto;
		margin: 0;
		width: 224px;
		max-width: calc(100vw - 32px);
		padding: 4px 0;
		border: 1px solid var(--color-border-primary);
		border-radius: var(--radius-lg);
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-dropdown);
	}
	.account-language {
		padding: 12px;
		border-top: 1px solid var(--color-border-secondary);
	}
	#admin-account-menu {
		overflow: visible;
	}
	.account-info {
		padding: 8px 12px;
		border-bottom: 1px solid var(--color-border-secondary);
		overflow-wrap: anywhere;
	}
	.account-name {
		font-size: 14px;
		font-weight: 500;
	}
	.account-email {
		font-size: 12px;
		color: var(--color-text-tertiary);
	}
	.account-action {
		border-top: 1px solid var(--color-border-secondary);
	}
	.account-action a,
	.account-action button {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 8px 12px;
		font-size: 14px;
		color: var(--color-text-secondary);
		cursor: pointer;
		text-decoration: none;
	}
	.account-action svg {
		width: 16px;
		height: 16px;
	}
	.account-action a:hover,
	.account-action button:hover,
	.avatar-trigger:hover {
		background: var(--color-bg-tertiary);
	}
	button:focus-visible,
	a:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
