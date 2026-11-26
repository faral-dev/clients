<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import LanguageProvider from '@faral/i18n/LanguageProvider.svelte';
	import '../app.css';
	import AccountMenu from '$lib/components/AccountMenu.svelte';
	import FaralBrand from '$lib/components/FaralBrand.svelte';
	import { onMount } from 'svelte';
	import { browser } from '$app/env';
	import Toast from '$lib/components/Toast.svelte';
	import TrustNoticeHost from '$lib/components/TrustNoticeHost.svelte';
	import OrgOwnershipNotice from '$lib/components/OrgOwnershipNotice.svelte';
	import {
		ICON_DASHBOARD,
		ICON_USERS,
		ICON_INVITE,
		ICON_SETTINGS,
		ICON_DEPARTMENT,
		ICON_GLOBE,
		ICON_SHIELD,
		ICON_SHARED_INBOX,
		ICON_GROUP,
		ICON_APPLICATIONS
	} from '$lib/icons.js';
	import { session } from '$lib/stores/session.svelte.js';
	import { page } from '$app/state';
	import { vault } from '$lib/crypto/vault.svelte.js';
	import { keysAction, portalEntry, portalSessionAction } from '$lib/portal-session.js';
	import { reauthenticate } from '$lib/api.js';

	let { children } = $props();
	let authenticated = $state(false);
	let needsUpgrade = $state(false);
	// A member of an organization who is not an owner or an administrator.
	let memberOnly = $state(false);
	let portalMisconfigured = $state(false);
	let appRegistrationsEnabled = $state(false);

	// Simple session token management for admin app
	function getToken(): string | null {
		if (!browser) return null;
		return sessionStorage.getItem('faral_admin_session');
	}
	function setToken(token: string) {
		sessionStorage.setItem('faral_admin_session', token);
	}
	function clearToken() {
		sessionStorage.removeItem('faral_admin_session');
	}

	onMount(async () => {
		// Check for auth_code from OIDC callback
		const params = new URLSearchParams(window.location.search);
		const authCode = params.get('auth_code');
		if (authCode && !getToken()) {
			try {
				const res = await fetch('/api/auth/token-exchange', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ code: authCode })
				});
				if (res.ok) {
					const data = await res.json();
					setToken(data.session_token);
				}
			} catch {
				/* fall through */
			}
		}
		// The code leaves the address bar and the history whether it was used or not.
		if (authCode) {
			const url = new URL(window.location.href);
			url.searchParams.delete('auth_code');
			window.history.replaceState({}, '', url.pathname + url.search);
		}

		// The Applications page exists only when the server enables it.
		try {
			const res = await fetch('/api/auth/config');
			if (res.ok) {
				const cfg = await res.json();
				appRegistrationsEnabled = cfg.appRegistrationsEnabled === true;
			}
		} catch {
			/* leave the page hidden */
		}

		// Check session
		const token = getToken();
		if (!token) {
			window.location.href = oidcLoginUrl();
			return;
		}

		try {
			const res = await fetch('/api/auth/session', {
				headers: { Authorization: `Bearer ${token}` }
			});
			if (res.ok) {
				const me = await res.json();
				// Administration needs a session issued to this portal; anything else signs in again.
				const action = portalSessionAction(me.portal, sessionStorage);
				if (action === 'reauth') {
					reauthenticate();
					return;
				}
				if (action === 'misconfigured') {
					portalMisconfigured = true;
					return;
				}
				session.set(me);
				const entry = portalEntry(me);
				if (entry === 'open') {
					// The login page could not hand over the keys (kept there for 24 hours at
					// most, or replaced by a sign-in in another browser): sign in with the
					// password once. If that does not help either, the portal's own password
					// prompt remains.
					const unlocked = await vault.unlockFromLogin(token);
					if (keysAction(unlocked, sessionStorage) === 'signin') {
						reauthenticate(true);
						return;
					}
				}
				authenticated = true;
				// Only owners and administrators of an organization or a family use the portal.
				needsUpgrade = entry === 'personal';
				memberOnly = entry === 'member';
			} else {
				clearToken();
				window.location.href = oidcLoginUrl();
			}
		} catch {
			clearToken();
			window.location.href = oidcLoginUrl();
		}
	});

	/**
	 * Sign out for real.
	 *
	 * This was a plain <a href="/api/auth/logout">, which failed three ways at once: the route is
	 * POST-only so the GET answered 405; a browser navigation sends the cookie but not the
	 * Authorization header the handler reads to revoke the session and its downstream tokens; and
	 * nothing cleared sessionStorage, so the portal came straight back signed in. The only way out
	 * was signing out of the mail app instead.
	 */
	async function signOut() {
		const token = getToken();
		vault.lock();
		try {
			if (token)
				await fetch('/api/vault/session-blob', {
					method: 'DELETE',
					headers: { Authorization: `Bearer ${token}` }
				}).catch(() => {});
			// Not the shared api client: a 401 there triggers the re-authentication redirect,
			// which is precisely what should not happen while deliberately signing out.
			await fetch('/api/auth/logout', {
				method: 'POST',
				headers: token ? { Authorization: `Bearer ${token}` } : {},
				credentials: 'include'
			});
		} catch {
			// Revocation is best effort; the local session must go regardless.
		}
		vault.lock();
		clearToken();
		window.location.href = '/';
	}

	/**
	 * Start the OIDC flow, naming where the session code should come back to.
	 *
	 * The origin is stated rather than inferred. The server can fall back to X-Forwarded-Host,
	 * but that header only exists behind the ingress — through a dev proxy it is absent, and
	 * the callback then sends the administrator to the MAIL app instead of back here. Saying
	 * it explicitly works in both, and the server checks it against its allowlist either way
	 * (security review F1), so this cannot become a redirect to somewhere unexpected.
	 */
	function oidcLoginUrl(): string {
		return `/api/auth/oidc/login?origin=${encodeURIComponent(window.location.origin)}`;
	}

	type NavItem = { href: string; label: string; icon: string };

	const navItems: NavItem[] = $derived([
		{ href: '/', label: $i18nText('admin.routes.layout.svelte.8ef6d5a23c'), icon: ICON_DASHBOARD },
		{
			href: '/members',
			label: $i18nText('admin.routes.layout.svelte.c7320cd89a'),
			icon: ICON_USERS
		},
		{
			href: '/invites',
			label: $i18nText('admin.routes.layout.svelte.fdaaabd4ad'),
			icon: ICON_INVITE
		},
		{
			href: '/departments',
			label: $i18nText('admin.routes.layout.svelte.ae1e92ccc9'),
			icon: ICON_DEPARTMENT
		},
		{
			href: '/shared-resources',
			label: $i18nText('admin.routes.layout.svelte.a028999142'),
			icon: ICON_SHARED_INBOX
		},
		{
			href: '/groups',
			label: $i18nText('admin.routes.layout.svelte.b5ad3571f7'),
			icon: ICON_GROUP
		},
		{
			href: '/applications',
			label: $i18nText('admin.routes.layout.svelte.e49e887c3e'),
			icon: ICON_APPLICATIONS
		},
		{
			href: '/domains',
			label: $i18nText('admin.routes.layout.svelte.7a828eb294'),
			icon: ICON_GLOBE
		},
		{
			href: '/settings',
			label: $i18nText('admin.routes.layout.svelte.3c9110dc92'),
			icon: ICON_SETTINGS
		}
	]);

	function isActive(href: string): boolean {
		const pathname = page.url.pathname;
		if (href === '/') return pathname === '/';
		return pathname.startsWith(href);
	}
</script>

<LanguageProvider />

{#if portalMisconfigured}
	<div
		class="flex h-screen items-center justify-center p-6"
		style="background-color: var(--color-bg-primary);"
	>
		<div
			role="alert"
			class="max-w-md rounded-xl border p-8 text-center"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<h1 class="text-xl font-semibold" style="color: var(--color-text-primary);">
				{$i18nText('admin.routes.layout.svelte.d3de41302d')}
			</h1>
			<p class="mt-2 text-sm" style="color: var(--color-text-secondary);">
				{$i18nText('admin.portal.originMismatch', { p0: String(window.location.origin) })}
			</p>
			<button
				onclick={signOut}
				class="mt-6 rounded-lg px-4 py-2 text-sm font-medium"
				style="color: var(--color-text-secondary); background-color: var(--color-bg-tertiary);"
				>{$i18nText('admin.routes.layout.svelte.0802990b29')}</button
			>
		</div>
	</div>
{:else if !authenticated}
	<div
		class="flex h-screen items-center justify-center"
		style="background-color: var(--color-bg-primary);"
	>
		<div
			class="h-8 w-8 animate-spin rounded-full border-2 border-transparent"
			style="border-top-color: var(--color-accent);"
		></div>
	</div>
{:else}
	<div class="admin-shell">
		{#if needsUpgrade}
			<!-- Upgrade overlay — greyed out portal with message -->
			<div
				class="absolute inset-0 z-50 flex items-center justify-center"
				style="background-color: rgba(0,0,0,0.5); backdrop-filter: blur(4px);"
			>
				<div
					class="max-w-md rounded-xl border p-8 text-center"
					style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
				>
					<svg
						class="mx-auto h-12 w-12"
						viewBox="0 0 24 24"
						fill="none"
						stroke="var(--color-accent)"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d={ICON_SHIELD} />
					</svg>
					<h2 class="mt-4 text-xl font-semibold" style="color: var(--color-text-primary);">
						{$i18nText('admin.routes.layout.svelte.05fd0caa9f')}
					</h2>
					<p class="mt-2 text-sm" style="color: var(--color-text-secondary);">
						{$i18nText('admin.routes.layout.svelte.9db458ccb1')}
					</p>
					<div class="mt-6 flex justify-center gap-3">
						<button
							onclick={signOut}
							class="rounded-lg px-4 py-2 text-sm font-medium"
							style="color: var(--color-text-secondary); background-color: var(--color-bg-tertiary);"
							>{$i18nText('admin.routes.layout.svelte.9430b41568')}</button
						>
						<a
							href="https://faral.io/pricing"
							class="rounded-lg px-4 py-2 text-sm font-medium"
							style="color: var(--color-text-inverse); background-color: var(--color-accent);"
							>{$i18nText('admin.routes.layout.svelte.e302714c7f')}</a
						>
					</div>
				</div>
			</div>
		{:else if memberOnly}
			<!-- A member without an admin role: the same stop as for a personal account, with its own words. -->
			<div
				class="absolute inset-0 z-50 flex items-center justify-center"
				style="background-color: rgba(0,0,0,0.5); backdrop-filter: blur(4px);"
			>
				<div
					role="alert"
					class="max-w-md rounded-xl border p-8 text-center"
					style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
				>
					<svg
						class="mx-auto h-12 w-12"
						viewBox="0 0 24 24"
						fill="none"
						stroke="var(--color-accent)"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d={ICON_SHIELD} />
					</svg>
					<h2 class="mt-4 text-xl font-semibold" style="color: var(--color-text-primary);">
						{$i18nText('admin.routes.layout.svelte.786d4d8082')}
					</h2>
					<p class="mt-2 text-sm" style="color: var(--color-text-secondary);">
						{$i18nText('admin.routes.layout.svelte.402c49d9b2')}
					</p>
					<div class="mt-6 flex justify-center gap-3">
						<button
							onclick={signOut}
							class="rounded-lg px-4 py-2 text-sm font-medium"
							style="color: var(--color-text-secondary); background-color: var(--color-bg-tertiary);"
							>{$i18nText('admin.routes.layout.svelte.89ee2324bf')}</button
						>
					</div>
				</div>
			</div>
		{/if}

		<header class="admin-topbar">
			<FaralBrand />
			<span class="admin-context">{$i18nText('admin.routes.layout.svelte.f54c2453b2')}</span>
			<div class="admin-account">
				<AccountMenu {signOut} />
			</div>
		</header>
		<div class="admin-workspace">
			<aside class="admin-sidebar">
				<div class="admin-sidebar-heading">
					{$i18nText('admin.routes.layout.svelte.03b72ff4cc')}
				</div>
				<!-- Navigation -->
				<nav class="admin-nav" aria-label={$i18nText('admin.routes.layout.svelte.902d3c6e95')}>
					{#each navItems as item}
						{#if item.href !== '/applications' || appRegistrationsEnabled}
							{@const active = isActive(item.href)}
							<a
								href={item.href}
								aria-current={active ? 'page' : undefined}
								class="admin-nav-item"
								style="
                        background-color: {active ? 'var(--color-accent-subtle)' : 'transparent'};
                        color: {active ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
                    "
							>
								<svg
									class="h-4 w-4 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.5"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
								</svg>
								{item.label}
							</a>
						{/if}
					{/each}
				</nav>
			</aside>

			<!-- Main content -->
			<main class="admin-main flex min-w-0 flex-1 flex-col overflow-y-auto">
				<!-- Nothing of the portal is mounted behind a stop: no page, and none of its requests. -->
				{#if !memberOnly && !needsUpgrade}
					<OrgOwnershipNotice />
					{@render children()}
				{/if}
			</main>
			<TrustNoticeHost />
		</div>
	</div>
{/if}

<Toast />
