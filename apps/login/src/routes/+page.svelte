<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { cacheLoginKey } from '@faral/keys/handoff';
	import { encodeVaultPayload, openAccountKeys } from '@faral/keys/account';
	import AuthShell from '$lib/components/AuthShell.svelte';
	import { appUrl, checkedRedirect } from '$lib/app-url.js';
	import {
		srpInit,
		srpVerify,
		mfaLoginTOTPVerify,
		mfaLoginPasskeyBegin,
		mfaLoginPasskeyFinish,
		type MFAVerifyResponse
	} from '$lib/api/srp.js';
	import { api } from '$lib/api/client.js';
	import { generateEphemeral, computeProof, verifyServerProof } from '@faral/keys/srp';
	import { deriveKey, keyParamsWithFloor, type KeyParams } from '$lib/vault/passphrase.js';
	import argon2 from 'argon2-browser/dist/argon2-bundled.min.js';

	let email = $state('');
	let password = $state('');
	let submitting = $state(false);
	let errorMessage = $state('');
	let showForm = $state(false);
	let statusText = $state('');
	let mfaRequired = $state(false);
	let mfaMethods = $state<string[]>([]);
	let mfaMode = $state<'passkey' | 'totp'>('totp');
	let totpCode = $state('');

	// Kept between SRP verify and MFA completion (if MFA required). The encrypted key itself
	// only arrives once the second factor is proven.
	let pendingKEK: CryptoKey | null = null;
	let pendingMFAToken = '';

	function toBase64(data: Uint8Array): string {
		let binary = '';
		for (const byte of data) binary += String.fromCharCode(byte);
		return btoa(binary);
	}

	function fromBase64(b64: string): Uint8Array {
		const binary = atob(b64);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	}

	// --- Vault setup (inline, between SRP verify and Hydra redirect) ---

	async function doVaultSetup(
		encryptedPrivKey: string,
		keyIv: string,
		vaultToken: string,
		encryptionKey: CryptoKey
	) {
		// 1. Decrypt master key with KEK (in memory, never stored)
		statusText = $i18nText('login.routes.page.svelte.3f8b771e30');
		// What the apps receive is the Master key and the account root secret
		// (encodeVaultPayload). A key blob of another form than an account has is refused.
		const keys = await openAccountKeys(
			encryptionKey,
			fromBase64(encryptedPrivKey),
			fromBase64(keyIv),
			email
		);
		const privKeyArmor = encodeVaultPayload(keys);

		// 2. Generate session key and wrap master key
		statusText = $i18nText('login.routes.page.svelte.b92209e126');
		const sessionKey = crypto.getRandomValues(new Uint8Array(32));
		const wrapIv = crypto.getRandomValues(new Uint8Array(12));
		const masterKeyBytes = new TextEncoder().encode(privKeyArmor);
		const aesKey = await crypto.subtle.importKey('raw', sessionKey, 'AES-GCM', false, [
			'encrypt',
			'decrypt'
		]);
		const wrappedBlob = await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: wrapIv },
			aesKey,
			masterKeyBytes
		);

		// 3. Store wrapped blob (one-time vault token auth)
		const stored = await api.post<{ email: string; expires_at: number }>('/auth/vault-store', {
			vault_token: vaultToken,
			wrapped_key: toBase64(new Uint8Array(wrappedBlob)),
			iv: toBase64(wrapIv)
		});

		// 4. Keep the wrapping key on the login origin for either browser portal.
		// No plaintext key is sent to the server or a domain-wide cookie.
		await cacheLoginKey(stored.email, aesKey, stored.expires_at);
		sessionKey.fill(0);
		document.cookie = 'faral_sk=; domain=.faral.io; path=/; max-age=0; secure; samesite=lax';
		document.cookie = 'faral_sk=; path=/; max-age=0; samesite=lax';
	}

	// --- Mount ---

	onMount(async () => {
		const params = new URLSearchParams(window.location.search);
		const challenge = params.get('login_challenge');
		const err = params.get('error');

		const storedError = sessionStorage.getItem('login_error');
		if (storedError) {
			errorMessage = storedError;
			sessionStorage.removeItem('login_error');
		}

		if (err) {
			errorMessage =
				err === 'session_expired'
					? $i18nText('login.routes.page.svelte.4b41f317ed')
					: $i18nText('login.routes.page.svelte.f06f45cf28');
		}

		if (challenge) {
			showForm = true;
		} else if (errorMessage) {
			showForm = false;
		} else {
			// No login_challenge and no pending KEK — redirect to main app
			window.location.href = appUrl();
		}
	});

	// --- WebAuthn helpers ---

	function base64urlToBuffer(b64url: string): ArrayBuffer {
		const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
		const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
		const binary = atob(b64 + pad);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes.buffer;
	}

	function bufferToBase64url(buffer: ArrayBuffer): string {
		const bytes = new Uint8Array(buffer);
		let binary = '';
		for (const byte of bytes) binary += String.fromCharCode(byte);
		return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	}

	// --- MFA handlers ---

	async function finalizeAfterMFA(result: MFAVerifyResponse) {
		if (!result.redirect_to) {
			throw new Error($i18nText('label.bbbc0b4de1bf2d8565d6.4'));
		}
		if (
			!result.app_login &&
			pendingKEK &&
			result.encrypted_private_key &&
			result.key_iv &&
			result.vault_token
		) {
			await doVaultSetup(
				result.encrypted_private_key,
				result.key_iv,
				result.vault_token,
				pendingKEK
			);
		}
		pendingKEK = null;
		const redirectTo = result.redirect_to;
		pendingMFAToken = '';
		statusText = $i18nText('login.routes.page.svelte.e729640cd0');
		window.location.href = checkedRedirect(redirectTo);
	}

	function handleMFAError(err: unknown, fallback: string) {
		const status = (err as { status?: number })?.status;
		if (status === 401 || status === 429) {
			pendingMFAToken = '';
			mfaRequired = false;
			errorMessage = $i18nText('login.routes.page.svelte.a554fd9a74');
		} else {
			errorMessage = err instanceof Error ? err.message : fallback;
		}
	}

	async function startPasskeyAssertion() {
		if (submitting || !pendingMFAToken) return;
		submitting = true;
		errorMessage = '';

		try {
			statusText = $i18nText('login.routes.page.svelte.91c8a02f01');
			const options = await mfaLoginPasskeyBegin(pendingMFAToken);
			const publicKey = options.publicKey;

			publicKey.challenge = base64urlToBuffer(publicKey.challenge);
			if (publicKey.allowCredentials) {
				publicKey.allowCredentials = publicKey.allowCredentials.map((c: any) => ({
					...c,
					id: base64urlToBuffer(c.id)
				}));
			}

			statusText = $i18nText('login.routes.page.svelte.bab98a1be7');
			const credential = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential;
			if (!credential) {
				errorMessage = $i18nText('login.routes.page.svelte.763d1e1d48');
				return;
			}

			const response = credential.response as AuthenticatorAssertionResponse;
			const assertionResult = {
				id: credential.id,
				rawId: bufferToBase64url(credential.rawId),
				type: credential.type,
				response: {
					authenticatorData: bufferToBase64url(response.authenticatorData),
					clientDataJSON: bufferToBase64url(response.clientDataJSON),
					signature: bufferToBase64url(response.signature),
					userHandle: response.userHandle ? bufferToBase64url(response.userHandle) : undefined
				}
			};

			statusText = $i18nText('login.routes.page.svelte.4872924f88');
			const result = await mfaLoginPasskeyFinish(pendingMFAToken, assertionResult);
			await finalizeAfterMFA(result);
		} catch (err: any) {
			console.error('[login] passkey mfa failed:', err);
			if (err instanceof DOMException && err.name === 'NotAllowedError') {
				errorMessage = $i18nText('login.routes.page.svelte.1c879f30d0');
				statusText = '';
			} else {
				handleMFAError(err, $i18nText('login.routes.page.svelte.b847ff8937'));
				statusText = '';
			}
		} finally {
			submitting = false;
		}
	}

	async function handleMFASubmit() {
		if (submitting || !totpCode || !pendingMFAToken) return;
		submitting = true;
		errorMessage = '';

		try {
			statusText = $i18nText('login.routes.page.svelte.2973146318');
			const result = await mfaLoginTOTPVerify(pendingMFAToken, totpCode);
			await finalizeAfterMFA(result);
		} catch (err: any) {
			console.error('[login] mfa failed:', err);
			handleMFAError(err, $i18nText('login.routes.page.svelte.4af2001b36'));
			totpCode = '';
			statusText = '';
			requestAnimationFrame(() => {
				document.getElementById('totp-code')?.focus();
			});
		} finally {
			submitting = false;
		}
	}

	// --- Login submit ---

	async function handleSubmit() {
		if (submitting || !email || !password) return;
		submitting = true;
		errorMessage = '';

		try {
			const challenge = new URLSearchParams(window.location.search).get('login_challenge') ?? '';

			// Step 1: Generate client ephemeral
			statusText = $i18nText('login.routes.page.svelte.914b029bfe');
			const { a, A } = generateEphemeral();
			const ABase64 = toBase64(A);

			// Step 2: SRP init — send email + A, get salt + B + encryption params
			statusText = $i18nText('login.routes.page.svelte.17a6901bf6');
			const initResp = await srpInit(email, ABase64, challenge);

			const srpSalt = fromBase64(initResp.salt);
			const serverB = fromBase64(initResp.B);
			const encryptionSalt = fromBase64(initResp.encryption_salt);
			// The KMS sends `key_params`; this read `encryption_params`, which never existed, and
			// so always fell back to the defaults. Read the real field, never below the defaults.
			const encryptionParams: KeyParams = keyParamsWithFloor(initResp.key_params);

			// Step 3: Derive SRP x + encryption KEK from password
			statusText = $i18nText('login.routes.page.svelte.cf5a74834d');
			const [xResult, encryptionKey] = await Promise.all([
				argon2.hash({
					pass: password,
					salt: srpSalt,
					time: 3,
					mem: 65536,
					parallelism: 1,
					hashLen: 32,
					type: 2
				}),
				deriveKey(password, encryptionSalt, encryptionParams)
			]);
			const x = new Uint8Array(xResult.hash);

			// Step 4: Compute client proof M1
			const { M1, K } = await computeProof(email.toLowerCase(), x, srpSalt, a, A, serverB);
			const M1Base64 = toBase64(M1);

			// Step 5: SRP verify — get M2 + redirect
			statusText = $i18nText('login.routes.page.svelte.a184d447fe');
			const verifyResp = await srpVerify(initResp.session_id, M1Base64);

			// Step 6: Verify server proof M2
			const serverM2 = fromBase64(verifyResp.M2);
			const m2Valid = await verifyServerProof(A, M1, K, serverM2);
			if (!m2Valid) {
				throw new Error($i18nText('login.routes.page.svelte.7fdf8b08b1'));
			}

			// Step 7: Check for MFA requirement
			if (verifyResp.mfa_required) {
				if (!verifyResp.mfa_token) {
					throw new Error($i18nText('label.6d0a6dd8c483476156c5.13'));
				}
				// Keep the KEK for after MFA; the encrypted key arrives with the MFA result. Hydra AcceptLogin runs
				// inside the MFA verify endpoint — no redirect_to is available yet.
				pendingKEK = encryptionKey;
				pendingMFAToken = verifyResp.mfa_token;

				mfaRequired = true;
				mfaMethods = verifyResp.mfa_methods ?? [];
				statusText = '';

				if (mfaMethods.includes('passkey')) {
					mfaMode = 'passkey';
					setTimeout(() => startPasskeyAssertion(), 100);
				} else {
					mfaMode = 'totp';
				}
				return;
			}

			if (!verifyResp.redirect_to) {
				throw new Error($i18nText('label.bbbc0b4de1bf2d8565d6.4'));
			}

			// A third-party application sign-in needs no key material and no vault setup.
			if (verifyResp.app_login) {
				password = '';
				statusText = $i18nText('login.routes.page.svelte.85b68d83dc');
				window.location.href = checkedRedirect(verifyResp.redirect_to);
				return;
			}

			// Step 8: Vault setup — decrypt master key, wrap, store blob, set cookie
			// All happens BEFORE following the Hydra redirect.
			if (!verifyResp.encrypted_private_key || !verifyResp.key_iv || !verifyResp.vault_token) {
				throw new Error($i18nText('label.4e6b561697d821cbe186.1'));
			}
			await doVaultSetup(
				verifyResp.encrypted_private_key,
				verifyResp.key_iv,
				verifyResp.vault_token,
				encryptionKey
			);

			// Clear password from memory
			password = '';

			// Step 9: Follow Hydra redirect — OIDC flow continues to app.faral.io
			statusText = $i18nText('login.routes.page.svelte.0c8f1811d7');
			window.location.href = checkedRedirect(verifyResp.redirect_to);
		} catch (err: any) {
			console.error('[login] failed:', err);
			const msg =
				err instanceof Error ? err.message : $i18nText('login.routes.page.svelte.3b55071763');
			if (err?.status === 502 || msg.includes('failed to accept')) {
				sessionStorage.setItem('login_error', $i18nText('login.routes.page.svelte.4738918f11'));
				window.location.href = appUrl();
				return;
			}
			errorMessage = msg;
			password = '';
			statusText = '';
			requestAnimationFrame(() => {
				document.getElementById('password')?.focus();
			});
		} finally {
			submitting = false;
		}
	}
</script>

<AuthShell>
	{#if mfaRequired}
		<!-- MFA verification card -->
		<div class="auth-card">
			<h2 class="auth-card-title">{$i18nText('login.routes.page.svelte.da091a4d39')}</h2>

			{#if errorMessage}
				<div class="auth-error" role="alert">
					<svg class="auth-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
						<path
							fill-rule="evenodd"
							d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z"
							clip-rule="evenodd"
						/>
					</svg>
					<span>{errorMessage}</span>
				</div>
			{/if}

			{#if mfaMode === 'passkey'}
				<p class="auth-card-subtitle">{$i18nText('login.routes.page.svelte.15a5228bb6')}</p>

				<button
					type="button"
					class="auth-submit"
					onclick={startPasskeyAssertion}
					disabled={submitting}
				>
					{#if submitting}
						<svg class="auth-spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true">
							<circle
								cx="12"
								cy="12"
								r="10"
								stroke="currentColor"
								stroke-width="2.5"
								stroke-dasharray="31.4 31.4"
								stroke-linecap="round"
							/>
						</svg>
						{statusText || $i18nText('login.routes.page.svelte.410cfac05e')}
					{:else}
						{$i18nText('login.routes.page.svelte.923bdb44c2')}
					{/if}
				</button>

				{#if mfaMethods.includes('totp')}
					<div class="auth-link-row">
						<button
							type="button"
							class="auth-link"
							onclick={() => {
								mfaMode = 'totp';
								errorMessage = '';
							}}
						>
							{$i18nText('login.routes.page.svelte.1373e24fba')}
						</button>
					</div>
				{/if}
			{:else}
				<p class="auth-card-subtitle">{$i18nText('login.routes.page.svelte.717c77ecd6')}</p>

				<div class="auth-field">
					<label for="totp-code">{$i18nText('login.routes.page.svelte.fdb810e57f')}</label>
					<input
						id="totp-code"
						type="text"
						inputmode="numeric"
						autocomplete="one-time-code"
						maxlength="6"
						pattern="[0-9]*"
						bind:value={totpCode}
						placeholder={$i18nText('login.routes.page.svelte.caac1f31fa')}
						disabled={submitting}
						onkeydown={(e) => e.key === 'Enter' && handleMFASubmit()}
					/>
				</div>

				<button type="button" class="auth-submit" onclick={handleMFASubmit} disabled={submitting}>
					{#if submitting}
						<svg class="auth-spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true">
							<circle
								cx="12"
								cy="12"
								r="10"
								stroke="currentColor"
								stroke-width="2.5"
								stroke-dasharray="31.4 31.4"
								stroke-linecap="round"
							/>
						</svg>
						{statusText || $i18nText('login.routes.page.svelte.809c8866c4')}
					{:else}
						{$i18nText('login.routes.page.svelte.4586e69f35')}
					{/if}
				</button>

				{#if mfaMethods.includes('passkey')}
					<div class="auth-link-row">
						<button
							type="button"
							class="auth-link"
							onclick={() => {
								mfaMode = 'passkey';
								errorMessage = '';
							}}
						>
							{$i18nText('login.routes.page.svelte.70ae03217d')}
						</button>
					</div>
				{/if}
			{/if}
		</div>
	{:else if showForm}
		<!-- Login card -->
		<div class="auth-card">
			<h2 class="auth-card-title">{$i18nText('login.routes.page.svelte.f12340b4dc')}</h2>
			<p class="auth-card-subtitle">{$i18nText('login.routes.page.svelte.942aefd704')}</p>

			{#if errorMessage}
				<div class="auth-error" role="alert">
					<svg class="auth-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
						<path
							fill-rule="evenodd"
							d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z"
							clip-rule="evenodd"
						/>
					</svg>
					<span>{errorMessage}</span>
				</div>
			{/if}

			<div class="auth-field">
				<label for="email">{$i18nText('login.routes.page.svelte.b9108dc37c')}</label>
				<input
					id="email"
					type="email"
					bind:value={email}
					autocomplete="email"
					placeholder={$i18nText('login.routes.page.svelte.39c035e658')}
					disabled={submitting}
					onkeydown={(e) => e.key === 'Enter' && document.getElementById('password')?.focus()}
				/>
			</div>

			<div class="auth-field">
				<label for="password">{$i18nText('login.routes.page.svelte.7709f402f5')}</label>
				<input
					id="password"
					type="password"
					bind:value={password}
					autocomplete="current-password"
					disabled={submitting}
					onkeydown={(e) => e.key === 'Enter' && handleSubmit()}
				/>
			</div>

			<button type="button" class="auth-submit" onclick={handleSubmit} disabled={submitting}>
				{#if submitting}
					<svg class="auth-spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true">
						<circle
							cx="12"
							cy="12"
							r="10"
							stroke="currentColor"
							stroke-width="2.5"
							stroke-dasharray="31.4 31.4"
							stroke-linecap="round"
						/>
					</svg>
					{statusText || $i18nText('login.routes.page.svelte.dcc9eeedb0')}
				{:else}
					{$i18nText('login.routes.page.svelte.cce5e13ec9')}
				{/if}
			</button>

			<div class="auth-link-row">
				<a href="/forgot-password" class="auth-link"
					>{$i18nText('login.routes.page.svelte.b7125c1ac0')}</a
				>
			</div>
		</div>
	{:else if errorMessage}
		<div class="auth-card">
			<h2 class="auth-card-title">{$i18nText('login.routes.page.svelte.06cbc942a7')}</h2>
			<p class="auth-error" role="alert">{errorMessage}</p>
			<a class="auth-submit" href={appUrl()}>{$i18nText('login.routes.page.svelte.c4584e98a8')}</a>
		</div>
	{:else}
		<!-- Loading spinner while redirecting -->
		<div class="auth-loading-card">
			<svg class="auth-loading-spinner" viewBox="0 0 24 24" fill="none" aria-hidden="true">
				<circle
					cx="12"
					cy="12"
					r="10"
					stroke="var(--color-text-tertiary)"
					stroke-width="2.5"
					stroke-dasharray="31.4 31.4"
					stroke-linecap="round"
				/>
			</svg>
			<p class="auth-loading-text">{$i18nText('login.routes.page.svelte.2adef166d8')}</p>
		</div>
	{/if}
</AuthShell>
