<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import LanguageProvider from '@faral/i18n/LanguageProvider.svelte';
	import { browser } from '$app/env';
	import { onDestroy, onMount } from 'svelte';
	import { startDesktopLanguage } from '$lib/utils/desktop-language';
	onMount(startDesktopLanguage);
	import '../app.css';
	import Toast from '$lib/components/Toast.svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import { callStore } from '$lib/stores/call.svelte.js';
	import { realtime } from '$lib/stores/realtime.svelte.js';
	import { destroy as destroySearch } from '$lib/search/orchestrator.js';
	import CallView from './chat/CallView.svelte';
	import FileViewer from '$lib/components/FileViewer.svelte';
	import { aiSettings, loadAISettings, resetAISettings } from '$lib/stores/ai-policy';
	import AgentPanel from '$lib/components/AgentPanel.svelte';
	import { agentStore } from '$lib/stores/agent.svelte.js';

	import TrustNoticeHost from '$lib/components/TrustNoticeHost.svelte';

	let { children } = $props();
	let sessionChecked = false;
	$effect(() => {
		if (!browser) return;
		const email = auth.user?.email;
		resetAISettings();
		if (!auth.isAuthenticated || !email) return;
		const refresh = () => {
			void loadAISettings().catch(() => {});
		};
		refresh();
		window.addEventListener('focus', refresh);
		return () => {
			window.removeEventListener('focus', refresh);
			resetAISettings();
		};
	});
	$effect(() => {
		if (!$aiSettings?.enabled) {
			agentStore.abort();
			if ($aiSettings) agentStore.closePanel();
		}
	});

	$effect(() => {
		if (!browser) return;
		if (auth.isAuthenticated && auth.vaultReady) {
			realtime.connect();

			// Verify vault integrity once per session — if OIDC is valid but
			// vault keys are missing, force a clean re-login.
			if (!sessionChecked) {
				sessionChecked = true;
				vault.verifyFullSession().then((ok) => {
					if (!ok) {
						console.warn('[session] vault integrity check failed — forcing re-login');
						void auth.signOut();
					}
				});
			}
		} else if (!auth.isAuthenticated) {
			realtime.disconnect();
			destroySearch();
			sessionChecked = false;
		}
	});

	onDestroy(() => {
		realtime.disconnect();
	});
</script>

<LanguageProvider />

{@render children()}

<TrustNoticeHost />
<Toast />
<FileViewer />
{#if auth.isAuthenticated && callStore.activeCall}
	<CallView />
{/if}

{#if auth.isAuthenticated && $aiSettings?.enabled}
	<AgentPanel />
	{#if !agentStore.panelOpen}
		<button
			type="button"
			class="agent-fab"
			onclick={() => agentStore.openPanel()}
			title={$i18nText('web.routes.layout.svelte.024fdac568')}
			aria-label={$i18nText('web.routes.layout.svelte.024fdac568')}
		>
			<svg
				width="20"
				height="20"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="M12 3l1.9 5.5L19 10l-5.1 1.5L12 17l-1.9-5.5L5 10l5.1-1.5z" />
				<path d="M19 4v3M21 5h-3M5 17v3M7 18H4" />
			</svg>
		</button>
	{/if}
{/if}

<style>
	.agent-fab {
		position: fixed;
		right: 18px;
		bottom: 18px;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		border: 0;
		background: var(--color-accent, #4a7bf7);
		color: #fff;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		box-shadow: 0 4px 14px rgba(0, 0, 0, 0.15);
		z-index: 50;
	}
	.agent-fab:hover {
		filter: brightness(1.05);
	}
</style>
