<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import {
		getInvite,
		srpRegister,
		type PublicInvite,
		type SRPRegisterRequest
	} from '$lib/api/srp.js';
	import { computeVerifier } from '@faral/keys/srp';
	import AuthShell from '$lib/components/AuthShell.svelte';
	import { appUrl } from '$lib/app-url.js';
	import {
		registrationErrorKey,
		checkInviteOrgKey,
		inviteLinkFingerprint,
		InviteKeyMismatchError,
		InviteLinkIncompleteError,
		firstOwnerOrgCopy,
		newAccountCertifications
	} from '$lib/join-keys.js';
	import {
		generateKeyHierarchyV2,
		encodeVaultPayload,
		recoveryParamsForUpload,
		generateOrgKeyPair,
		encryptChildKey,
		wkdHash,
		toBase64,
		argon2Hash
	} from '@faral/keys';
	import MnemonicReveal from '@faral/ui/MnemonicReveal.svelte';

	let invite = $state<PublicInvite | null>(null);
	let loadingInvite = $state(true);
	let inviteError = $state('');

	let password = $state('');
	let confirmPassword = $state('');
	let submitting = $state(false);
	let statusText = $state('');
	let errorMessage = $state('');

	let recoveryPhrase = $state('');
	let step = $state<'loading' | 'form' | 'reveal' | 'done'>('loading');

	const roleLabel = $derived(formatRole(invite?.role ?? ''));

	function formatRole(role: string): string {
		switch (role) {
			case 'org_owner':
				return $i18nText('login.routes.join.token.page.svelte.67bd546ded');
			case 'org_admin':
				return $i18nText('login.routes.join.token.page.svelte.82305bf630');
			case 'org_manager':
				return $i18nText('login.routes.join.token.page.svelte.28be13daed');
			case 'org_member':
				return $i18nText('login.routes.join.token.page.svelte.98ae6bcd60');
			default:
				return role;
		}
	}

	onMount(async () => {
		const token = page.params.token;
		if (!token) {
			inviteError = $i18nText('login.routes.join.token.page.svelte.b4f78681fa');
			loadingInvite = false;
			return;
		}
		try {
			invite = await getInvite(token);
			step = 'form';
		} catch (e) {
			const err = e as { status?: number; message?: string };
			if (err.status === 404) {
				inviteError = $i18nText('login.routes.join.token.page.svelte.d1abedba7e');
			} else if (err.status === 410) {
				inviteError = $i18nText('login.routes.join.token.page.svelte.8ed8ac8c50');
			} else {
				inviteError = err.message || $i18nText('login.routes.join.token.page.svelte.77e22f5892');
			}
		} finally {
			loadingInvite = false;
		}
	});

	async function handleSubmit() {
		if (submitting) return;
		errorMessage = '';
		if (!invite) return;
		const token = page.params.token;
		if (!token) {
			errorMessage = $i18nText('login.routes.join.token.page.svelte.de6e2e07a8');
			return;
		}

		if (password.length < 8) {
			errorMessage = $i18nText('login.routes.join.token.page.svelte.62172cb88f');
			return;
		}
		if (password !== confirmPassword) {
			errorMessage = $i18nText('login.routes.join.token.page.svelte.a3680c321e');
			return;
		}

		submitting = true;
		try {
			const email = invite.email;
			const name = email.split('@')[0];

			// Before any key exists: the organization key this account will be escrowed to must
			// pass the check. A key that fails it stops the registration.
			statusText = $i18nText('login.routes.join.token.page.svelte.767e60a3ec');
			// The link itself names the key when the administrator's browser could add it.
			await checkInviteOrgKey(invite, inviteLinkFingerprint(window.location.hash));

			statusText = $i18nText('login.routes.join.token.page.svelte.ba560324ad');
			const hierarchy = await generateKeyHierarchyV2(name, email, password);
			// What is escrowed to the organization: the Master key and the root secret, since
			// recovery needs both.
			const escrowPayload = encodeVaultPayload({
				format: 2,
				masterArmor: hierarchy.master.privateKeyArmor,
				root: hierarchy.rootSecret
			});

			statusText = $i18nText('login.routes.join.token.page.svelte.d02a4cdb65');
			const srpSalt = crypto.getRandomValues(new Uint8Array(16));
			const x = await argon2Hash(password, srpSalt);
			const verifier = computeVerifier(x);

			statusText = $i18nText('login.routes.join.token.page.svelte.50cc31610d');
			const localPart = email.split('@')[0];
			const wkd = await wkdHash(localPart);

			// Org key hierarchy (Family/Business tenants).
			const orgFields: Partial<SRPRegisterRequest> = {};
			// Set when this browser generates the organization key, so the owner can vouch for it.
			let newOrgKey: { orgId: string; publicKeyArmor: string } | undefined;
			const domain = email.split('@')[1] ?? '';
			if (invite.role === 'org_owner' && !invite.org_public_key) {
				// First owner: generate the org keypair, wrap it to the owner's Content key
				// (org admin access), and escrow the owner's Master key to the org key.
				// Guarded on the org having no key yet — a second owner invite must NOT
				// generate a competing keypair (the backend would discard it anyway, taking
				// the escrow blob with it); they escrow to the existing key below.
				statusText = $i18nText('login.routes.join.token.page.svelte.f4f7008ca2');
				// The user ID is informational, but OpenPGP still requires a valid address —
				// `org+<domain>` has no @ and is rejected outright.
				const org = await generateOrgKeyPair(invite.tenant_name || domain, `org@${domain}`);
				orgFields.org_public_key = org.publicKeyArmor;
				if (invite.org_id) newOrgKey = { orgId: invite.org_id, publicKeyArmor: org.publicKeyArmor };
				// The owner's own copy of the organization key. Signed with their Master key, so the
				// admin portal can later tell it from a copy the server made. It is encrypted to
				// the owner's Content key, and the registration says so; the Master key only signs.
				orgFields.encrypted_org_admin_key = await firstOwnerOrgCopy({
					orgId: invite.org_id,
					orgPrivateKeyArmor: org.privateKeyArmor,
					email,
					master: hierarchy.master,
					contentPublicKeyArmor: hierarchy.content.publicKeyArmor
				});
				orgFields.org_admin_key_wrapping = 'content';
				orgFields.org_encrypted_private_key = toBase64(
					await encryptChildKey(org.publicKeyArmor, escrowPayload)
				);
			} else if (invite.org_public_key) {
				// Everyone else (member, admin, or an owner joining an org that already has a
				// keypair): escrow the Master key to the existing org public key. Granting a
				// later owner org-admin access requires re-wrapping the org PRIVATE key,
				// which only a current admin can do — that is key rotation (Phase 6).
				orgFields.org_encrypted_private_key = toBase64(
					await encryptChildKey(invite.org_public_key, escrowPayload)
				);
			}

			// The account says which keys are its own, signed with its Master key, so that other
			// people's apps can check them from the start.
			const certifications = await newAccountCertifications({
				email,
				master: hierarchy.master,
				mailPublicKeyArmor: hierarchy.mail.publicKeyArmor,
				contentPublicKeyArmor: hierarchy.content.publicKeyArmor,
				newOrgKey
			});

			statusText = $i18nText('login.routes.join.token.page.svelte.2622b0bda6');
			await srpRegister({
				name,
				// email intentionally omitted — server forces it from invite token
				srp_salt: toBase64(srpSalt),
				srp_verifier: toBase64(verifier),
				encryption_salt: toBase64(hierarchy.encryptionSalt),
				encrypted_private_key: toBase64(hierarchy.encryptedMasterKey),
				key_iv: toBase64(hierarchy.masterKeyIV),
				key_params: hierarchy.keyParams,
				public_key_armor: hierarchy.mail.publicKeyArmor,
				pgp_fingerprint: hierarchy.mail.fingerprint,
				wkd_hash: wkd,
				encrypted_mail_key: toBase64(hierarchy.mail.encryptedPrivateKey),
				mail_public_key: hierarchy.mail.publicKeyArmor,
				encrypted_content_key: toBase64(hierarchy.content.encryptedPrivateKey),
				content_public_key: hierarchy.content.publicKeyArmor,
				recovery_blob: toBase64(hierarchy.recoveryBlob),
				recovery_salt: toBase64(hierarchy.recoverySalt),
				// The hash of the recovery proof goes with the parameters; the server releases the
				// recovery blob only for that proof.
				recovery_params: await recoveryParamsForUpload(
					hierarchy.recoveryParams,
					hierarchy.recoveryAuth
				),
				...orgFields,
				...certifications,
				invite_token: token
			});

			recoveryPhrase = hierarchy.recoveryPhrase;
			statusText = '';
			step = 'reveal';
		} catch (e) {
			errorMessage =
				e instanceof InviteKeyMismatchError
					? $i18nText('join.orgKeyMismatch')
					: e instanceof InviteLinkIncompleteError
						? $i18nText('join.orgKeyNotInLink')
						: registrationErrorKey(e)
							? $i18nText(registrationErrorKey(e)!)
							: e instanceof Error
								? e.message
								: $i18nText('login.routes.join.token.page.svelte.91c8b22707');
			statusText = '';
		} finally {
			submitting = false;
		}
	}

	function handleContinue() {
		step = 'done';
		// Send the user to the main app; they'll hit the login flow and
		// authenticate with the password they just set.
		window.location.href = appUrl();
	}
</script>

<svelte:head>
	<title>{$i18nText('login.routes.join.token.page.svelte.39936bdd85')}</title>
</svelte:head>

<AuthShell tagline={$i18nText('label.c22c2f50979d8a2dbba7.3')}>
	{#if loadingInvite}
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
			<p class="auth-loading-text">{$i18nText('login.routes.join.token.page.svelte.6da1490899')}</p>
		</div>
	{:else if inviteError}
		<div class="auth-card">
			<h2 class="auth-card-title">{$i18nText('login.routes.join.token.page.svelte.a7df5048e7')}</h2>
			<p class="auth-card-subtitle">
				{$i18nText('login.routes.join.token.page.svelte.43a3b40329')}
			</p>
			<div class="auth-error" role="alert">
				<svg class="auth-error-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
					<path
						fill-rule="evenodd"
						d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z"
						clip-rule="evenodd"
					/>
				</svg>
				<span>{inviteError}</span>
			</div>
			<div class="auth-link-row">
				<a href="/" class="auth-link"
					>{$i18nText('login.routes.join.token.page.svelte.c0b5b0db3b')}</a
				>
			</div>
		</div>
	{:else if step === 'form' && invite}
		<div class="auth-card">
			<h2 class="auth-card-title">{$i18nText('login.routes.join.token.page.svelte.16364184e7')}</h2>
			<p class="auth-card-subtitle">
				{$i18nText('login.routes.join.token.page.svelte.996394e7d1')}
			</p>

			<div class="invite-summary">
				<p class="invite-line">
					{#if invite.inviter_name}
						<strong>{invite.inviter_name}</strong> {$i18nText('context.50e30c1e4b8076a0')}
					{:else}
						{$i18nText('context.6cdb8e9a72dff5c3')}
					{/if}
					<strong>{invite.tenant_name}</strong>
					{$i18nText('manual.c22c2f50979d8a2dbba7.12', { value: roleLabel })}
				</p>
				<p class="invite-address">
					{$i18nText('manual.c22c2f50979d8a2dbba7.13', { value: invite.email })}
				</p>
			</div>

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
				<label for="password">{$i18nText('login.routes.join.token.page.svelte.1cc4397e3b')}</label>
				<input
					id="password"
					type="password"
					bind:value={password}
					autocomplete="new-password"
					disabled={submitting}
					aria-describedby="password-hint"
					onkeydown={(e) => e.key === 'Enter' && document.getElementById('confirm')?.focus()}
				/>
				<p id="password-hint" class="auth-field-hint">
					{$i18nText('login.routes.join.token.page.svelte.e158c2babd')}
				</p>
			</div>

			<div class="auth-field">
				<label for="confirm">{$i18nText('login.routes.join.token.page.svelte.54ca3495e6')}</label>
				<input
					id="confirm"
					type="password"
					bind:value={confirmPassword}
					autocomplete="new-password"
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
					{$i18nText('login.routes.join.token.page.svelte.cc68038018')}
				{:else}
					{$i18nText('login.routes.join.token.page.svelte.8da68136f1')}
				{/if}
			</button>

			{#if statusText}
				<p class="auth-status" aria-live="polite">{statusText}</p>
			{/if}
		</div>
	{:else if step === 'reveal'}
		<div class="auth-card">
			<MnemonicReveal
				phrase={recoveryPhrase}
				title={$i18nText('login.routes.join.token.page.svelte.5e6e660b27')}
				description={$i18nText('login.routes.join.token.page.svelte.57066592c7')}
				continueLabel={$i18nText('label.c22c2f50979d8a2dbba7.21')}
				onContinue={handleContinue}
			/>
		</div>
	{/if}
</AuthShell>

<style>
	/* The invite facts, set apart from the form as a quiet accent panel rather than a second
	   card — it is context for the fields below it, not a step of its own. */
	.invite-summary {
		padding: 12px 14px;
		margin-bottom: 20px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-accent-muted);
		background-color: var(--color-accent-subtle);
	}

	.invite-line {
		font-size: 13px;
		line-height: 1.5;
		color: var(--color-text-primary);
	}

	.invite-line strong {
		font-weight: 600;
	}

	.invite-address {
		margin-top: 6px;
		font-size: 12px;
		color: var(--color-text-secondary);
	}

	.invite-email {
		font-family: var(--font-mono);
		color: var(--color-text-primary);
		word-break: break-all;
	}
</style>
