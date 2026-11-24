<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { browser } from '$app/env';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { mail } from '$lib/stores/mail.svelte.js';
	import { isMobile } from '$lib/stores/mobile.svelte.js';
	import { preferences } from '$lib/stores/preferences.svelte.js';
	import { ui } from '$lib/stores/ui.svelte.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import { afterNavigate, goto } from '$app/navigation';
	import { onMount, onDestroy } from 'svelte';
	import { accountsStore } from '$lib/stores/accounts.svelte.js';
	import { escrowMasterKey, findPendingEscrow, type PendingEscrow } from '$lib/kms/org-escrow.js';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { publishMainMailKeyIfNeeded } from '$lib/kms/mail-keys.js';
	import { publishOwnCertifications } from '$lib/kms/certify.js';
	import { catchUpCalendarMail } from '$lib/calendar/itip-inbox.js';
	import { initShortcuts, destroyShortcuts } from '$lib/stores/shortcuts.svelte.js';
	import TopBar from './TopBar.svelte';
	import AppRail from './AppRail.svelte';
	import Sidebar from './Sidebar.svelte';
	import ShortcutsModal from '$lib/components/ShortcutsModal.svelte';
	import MobileNav from '$lib/components/MobileNav.svelte';
	import MobileSidebar from '$lib/components/MobileSidebar.svelte';
	import { ICON_SIDEBAR_COLLAPSE, ICON_SIDEBAR_EXPAND } from '$lib/icons.js';
	import { resetNativeMenu } from '$lib/utils/platform.js';

	let { children } = $props();
	let handlingEmailDeepLink = false;
	let mobileSidebarOpen = $state(false);
	let initialLoad = $state(true);

	// An escrow of the Master key that the organization is missing. It is put to the user as a
	// question and never made silently (see org-escrow.ts). Declining is remembered for this
	// browser session only, so the question comes back, but not on every page load.
	const ESCROW_DECLINED_KEY = 'faral:org-escrow-declined';
	let pendingEscrow = $state<PendingEscrow | null>(null);

	/**
	 * Make sure senders and the mail server have the main address's current Mail key: a key
	 * that was replaced but could not be published is published now. Best-effort: the next
	 * sign-in tries again.
	 */
	async function publishMailKey() {
		const outcome = await publishMainMailKeyIfNeeded();
		if (outcome.failed) console.warn('[vault] the Mail keys could not be read:', outcome.failed);
		if (outcome.published === false)
			console.warn('[vault] the Mail key is not published yet; the next sign-in tries again');
	}

	/**
	 * Publish this account's identity and certifications of its own keys, so other people's
	 * clients can check the keys the server gives them. Best-effort; the next sign-in retries.
	 */
	async function publishCertifications() {
		const outcome = await publishOwnCertifications();
		if (outcome.status === 'failed') {
			console.warn('[vault] key certifications were not published:', outcome.reason);
		} else if (outcome.status === 'conflict') {
			console.warn(
				'[vault] another identity key is published for this account; nothing was published'
			);
		}
	}

	async function checkPendingEscrow() {
		const pending = await findPendingEscrow({
			tenantId: auth.user?.tenantId,
			tenantType: auth.user?.tenantType
		});
		if (!pending) return;
		try {
			if (sessionStorage.getItem(ESCROW_DECLINED_KEY) === pending.fingerprint) return;
		} catch {
			// No session storage: ask.
		}
		pendingEscrow = pending;
	}

	function declineEscrow() {
		try {
			if (pendingEscrow) sessionStorage.setItem(ESCROW_DECLINED_KEY, pendingEscrow.fingerprint);
		} catch {
			// Nothing to remember it in; the question returns on the next load.
		}
		pendingEscrow = null;
	}

	async function acceptEscrow() {
		const pending = pendingEscrow;
		pendingEscrow = null;
		if (pending) await escrowMasterKey(pending);
	}

	// Force layout mode to "off" on mobile before first render
	if (browser && isMobile.value && preferences.layoutMode !== 'off') {
		preferences.setLayoutMode('off');
	}

	function deepLinkedEmailID(): string {
		if (!browser) return '';
		const raw = new URL(window.location.href).searchParams.get('email_id');
		return raw ? raw.trim() : '';
	}

	/**
	 * `?account=<resource id>` — which mailbox a deep link is about.
	 *
	 * A notification about a shared mailbox carries it, so clicking one from another account
	 * (or from a fresh window, where nothing in this session chose an account) opens the
	 * mailbox the message actually arrived in.
	 */
	function deepLinkedAccountID(): string {
		if (!browser) return '';
		const raw = new URL(window.location.href).searchParams.get('account');
		return raw ? raw.trim() : '';
	}

	async function clearAccountDeepLinkParam() {
		if (!browser) return;
		const url = new URL(window.location.href);
		if (!url.searchParams.has('account')) return;
		url.searchParams.delete('account');
		const target = `${url.pathname}${url.search ? url.search : ''}${url.hash}`;
		await goto(target, { replace: true, reset: false });
	}

	/**
	 * Point the mail view at the account a deep link names. `reload` is false during the
	 * initial mount, where the loads that follow already read the new account.
	 *
	 * An account that is unknown or still provisioning leaves the user where they are rather
	 * than emptying the view.
	 */
	async function applyAccountDeepLink(options?: { reload?: boolean }): Promise<boolean> {
		const accountID = deepLinkedAccountID();
		if (!accountID) return false;
		const switched = accountID !== accountsStore.selectedId && accountsStore.select(accountID);
		await clearAccountDeepLinkParam();
		if (switched && (options?.reload ?? true)) {
			await mail.switchAccount();
		}
		return switched;
	}

	async function clearEmailDeepLinkParam() {
		if (!browser) return;
		const url = new URL(window.location.href);
		if (!url.searchParams.has('email_id')) return;
		url.searchParams.delete('email_id');
		const target = `${url.pathname}${url.search ? url.search : ''}${url.hash}`;
		await goto(target, { replace: true, reset: false });
	}

	async function applyEmailDeepLink(): Promise<boolean> {
		const emailID = deepLinkedEmailID();
		if (!emailID || handlingEmailDeepLink) return false;
		handlingEmailDeepLink = true;
		let selected = false;
		try {
			await mail.selectEmail(emailID);
			selected = true;
		} catch {
			// Email ID from notification may not match JMAP object ID.
			// Fall back to restoring previous selection or showing inbox.
		} finally {
			handlingEmailDeepLink = false;
		}
		await clearEmailDeepLinkParam();
		return selected;
	}

	afterNavigate((navigation) => {
		if (navigation.type === 'enter') return;
		// The account first: it decides which mailbox an email id is looked up in.
		void applyAccountDeepLink().then(() => applyEmailDeepLink());
	});

	// Reset native menu when entering the main app (away from doc editors)
	afterNavigate(() => resetNativeMenu());

	onMount(async () => {
		initShortcuts();

		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}
		try {
			// The account list first: it restores which mailbox the user was last in, and
			// pointing the API at it before anything loads is what makes a refresh land back
			// in the same place instead of snapping to the primary inbox.
			await accountsStore.load(auth.user?.email ?? '');
			// A deep link overrides the restored account — the user clicked a notification
			// about a specific mailbox, not the one they happened to be in last.
			await applyAccountDeepLink({ reload: false });
			await mail.loadMailboxes();
			await Promise.all([mail.loadEmails(), mail.loadIdentities(), vault.checkStatus()]);
			await vault.ensureMailKey();
			// If this organization's key was created after the user joined — a legacy org, or
			// a tenant upgraded from personal — their account cannot be recovered until their
			// own browser escrows its Master key. Nothing else can do it, and it asks first.
			// Best-effort: never block reading mail on it.
			void publishMailKey().then(() => {
				void publishCertifications();
				return checkPendingEscrow();
			});
			// Kick off client-side search index build (non-blocking)
			mail.initSearchIndex().catch((e) => console.warn('[search] index init failed:', e));
			// Apply calendar mail that arrived while no faral client was open (non-blocking).
			void catchUpCalendarMail(auth.user?.email);
			const handledDeepLink = await applyEmailDeepLink();
			if (!handledDeepLink) {
				await mail.restoreSelection();
			}
		} catch (err) {
			console.error('Failed to load mail:', err);
		} finally {
			// Enable sidebar transition only after initial data is loaded
			initialLoad = false;
		}
	});

	onDestroy(() => {
		destroyShortcuts();
		accountsStore.stop();
	});
</script>

<div
	class="flex h-screen flex-col overflow-hidden"
	style="background-color: var(--color-bg-primary);"
>
	<TopBar onMenuToggle={() => (mobileSidebarOpen = !mobileSidebarOpen)} />

	<div
		class="flex flex-1 overflow-hidden"
		style="padding-bottom: var(--mobile-bottom-bar-height, 0px);"
	>
		<!-- App rail — hidden on mobile -->
		<div class="desktop-only">
			<AppRail />
		</div>

		<!-- Sidebar — desktop: inline, mobile: drawer -->
		<aside
			class="desktop-sidebar"
			class:no-transition={initialLoad}
			style="
				border-color: var(--color-border-primary);
				background-color: var(--color-pane-sidebar);
				width: {ui.sidebarCollapsed ? 'var(--density-sidebar-collapsed)' : 'var(--density-sidebar-width)'};
			"
		>
			<div class="flex-1 overflow-y-auto py-2">
				<Sidebar collapsed={ui.sidebarCollapsed} />
			</div>

			<!-- Collapse toggle -->
			<div class="border-t p-2" style="border-color: var(--color-border-primary);">
				<button
					onclick={() => ui.toggleSidebar()}
					class="flex h-7 w-full cursor-pointer items-center justify-center rounded-md transition-colors"
					style="color: var(--color-text-tertiary);"
					title={ui.sidebarCollapsed
						? $i18nText('context.d2ed6fc19b8d47a5')
						: $i18nText('context.74b3be28d6592dd4')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							d={ui.sidebarCollapsed ? ICON_SIDEBAR_EXPAND : ICON_SIDEBAR_COLLAPSE}
						/>
					</svg>
				</button>
			</div>
		</aside>

		<!-- Mobile sidebar drawer -->
		<MobileSidebar open={mobileSidebarOpen} onclose={() => (mobileSidebarOpen = false)}>
			<div class="flex-1 overflow-y-auto py-2">
				<Sidebar collapsed={false} />
			</div>
		</MobileSidebar>

		<!-- Main content -->
		<main class="flex flex-1 overflow-hidden">
			{@render children()}
		</main>
	</div>
</div>

<MobileNav activeApp="mail" />
<ShortcutsModal />

<!-- A key that failed the check is not offered at all. The reason is on screen through the
     trust notice (TrustNoticeHost), which checkOrgKey reported it to. -->
{#if pendingEscrow && !pendingEscrow.refused}
	<ConfirmDialog
		title={pendingEscrow.changedFrom
			? $i18nText('context.ab3ffedbcef325aa')
			: $i18nText('context.7aee12932709480b')}
		message={(pendingEscrow.changedFrom
			? $i18nText('context.340749d32bdde7ba')
			: $i18nText('context.a5ea6785545d54f1')) +
			(pendingEscrow.certifiedBy.length
				? $i18nText('dynamic.f7c8ee85441ed2b7', {
						p0: String(pendingEscrow.certifiedBy.join(', '))
					})
				: '')}
		confirmLabel={$i18nText('web.routes.mail.layout.svelte.10f1b4647c')}
		cancelLabel={$i18nText('web.routes.mail.layout.svelte.5973f4b908')}
		danger={false}
		onconfirm={acceptEscrow}
		oncancel={declineEscrow}
	/>
{/if}

<style>
	.desktop-only {
		display: contents;
	}

	.desktop-sidebar {
		display: flex;
		flex-direction: column;
		height: 100%;
		border-right: 1px solid var(--color-border-primary);
		transition: width 200ms ease;
	}

	.desktop-sidebar.no-transition {
		transition: none !important;
	}

	@media (max-width: 768px) {
		.desktop-only {
			display: none;
		}
		.desktop-sidebar {
			display: none;
		}
	}
</style>
