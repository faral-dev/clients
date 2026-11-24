<script lang="ts">
	import AISetting from '@faral/ui/AISetting.svelte';
	import { loadAISettings, saveAISettings, aiControlState } from '$lib/stores/ai-policy';
	import { mailboxLabel } from '@faral/i18n';
	import LanguageSetting from '@faral/i18n/LanguageSetting.svelte';
	import RichMessage from '@faral/i18n/RichMessage.svelte';

	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { sanitizeHTML } from '$lib/utils/sanitize.js';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import Select from '@faral/ui/Select.svelte';
	import MailKeyRollover from './MailKeyRollover.svelte';
	import { onMount } from 'svelte';
	import { loadProfileDetails, profileKeyRef, type ProfileDetails } from './profile-details.js';
	import { settingsSection } from './navigation';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import { keyring } from '$lib/kms/keyring.js';
	import { changePassword, getCredentials, type ChangePasswordRequest } from '$lib/api/srp.js';
	import { computeVerifier } from '@faral/keys/srp';
	import { deriveKey, defaultKeyParams, generateSalt, srpSecret } from '$lib/vault/passphrase.js';
	import { api, authFetch } from '$lib/api/client.js';
	import { qrToSVG } from '$lib/utils/qr.js';
	import { mail } from '$lib/stores/mail.svelte.js';
	import {
		listAliases,
		createAlias,
		deleteAlias,
		listMailDomains,
		type Alias
	} from '$lib/api/aliases.js';
	import {
		listRules,
		createRule,
		updateRule,
		deleteRule,
		type Rule,
		type RuleDefinition,
		type RuleCondition,
		type RuleAction
	} from '$lib/api/rules.js';
	import {
		listSignatures,
		upsertSignature,
		deleteSignature,
		type Signature,
		type SignatureContent
	} from '$lib/api/signatures.js';
	import {
		encryptRule,
		decryptRule,
		encryptSignature,
		decryptSignature
	} from '$lib/vault/settings-crypto.js';
	import {
		blockSender,
		deployMailFilters,
		loadBlockedSenders,
		unblockSender,
		type BlockedAddress
	} from '$lib/utils/mail-filters.js';
	import * as kmsClient from '$lib/kms/client.js';
	import { publishOwnCertifications } from '$lib/kms/certify.js';
	import argon2 from 'argon2-browser/dist/argon2-bundled.min.js';
	import {
		accountOwnerOf,
		newRecoveryPhrase,
		recoveryParamsForUpload,
		sealForPassword,
		wrapNewMailKey,
		type AccountKeys
	} from '@faral/keys/account';
	import MnemonicReveal from '@faral/ui/MnemonicReveal.svelte';
	import { fromBase64, toBase64 } from '$lib/vault/key-wrap.js';
	import { signatureText } from '$lib/utils/signature-text.js';
	import { ruleDefinition, signatureContent, signatureTemplates } from './mail-settings.js';
	import {
		base64urlToBuffer,
		bufferToBase64url,
		escrowStatusFromError,
		formatDate,
		isTotpCode,
		passwordChangeError
	} from './account-security.js';

	// --- Aliases ---
	let aliasList = $state<Alias[]>([]);
	let newAliasLocal = $state('');
	let newAliasDisplayName = $state('');
	let aliasCreating = $state(false);
	let aliasError = $state('');
	// The domains this tenant may take addresses on. Derived from the user's own address only
	// as a fallback: a member on @faralmail.com may still take an alias on the tenant's custom
	// domain, which deriving it would have made impossible.
	let mailDomains = $state<string[]>([]);
	let aliasDomain = $state('');

	async function loadMailDomains() {
		try {
			mailDomains = await listMailDomains();
		} catch {
			mailDomains = [];
		}
		if (mailDomains.length === 0) {
			const own = auth.user?.email?.split('@')[1];
			mailDomains = own ? [own] : [];
		}
		if (!mailDomains.includes(aliasDomain)) aliasDomain = mailDomains[0] ?? '';
	}

	async function loadAliases() {
		try {
			aliasList = await listAliases();
		} catch {
			aliasList = [];
		}
	}

	/** The unlocked account keys. */
	async function accountKeys(): Promise<AccountKeys> {
		await vault.ensureReady();
		const master = vault.privateKey;
		const root = vault.rootSecret;
		if (!master || !root) throw new Error($i18nText('web.routes.settings.page.svelte.2976950dda'));
		return { format: 2, masterArmor: master.armor(), root };
	}

	/** The account the wraps under the root are bound to. Call after accountKeys(). */
	function accountOwner(): string {
		if (!vault.privateKey) throw new Error($i18nText('web.routes.settings.page.svelte.49fa8c4b6a'));
		return accountOwnerOf(vault.privateKey);
	}

	async function handleCreateAlias() {
		aliasError = '';
		aliasCreating = true;
		const email = `${newAliasLocal.trim().toLowerCase()}@${aliasDomain}`;
		try {
			// 1. Create alias in backend (DB + Stalwart + JMAP Identity)
			await createAlias(email, newAliasDisplayName.trim());

			// 2. Make the Mail key for the alias
			const { newAddressKey } = await import('$lib/kms/mail-keys.js');
			const { privateKeyArmor: privArmor, publicKeyArmor: pubArmor } = await newAddressKey(
				newAliasDisplayName.trim() || newAliasLocal.trim(),
				email
			);

			// 3. Wrap the private key for the account, under the root secret.
			const openKeys = await accountKeys();
			const encBytes = await wrapNewMailKey(openKeys, privArmor, accountOwner(), email);

			// 4. Store in KMS
			const b64 = btoa(String.fromCharCode(...encBytes));
			await kmsClient.storeMailKey(email, b64, pubArmor);

			// 5. Cache in keyring
			await keyring.storeMailKey(email, privArmor);

			// 6. Certify the new key, so other people's clients accept it for this address.
			void publishOwnCertifications();

			newAliasLocal = '';
			newAliasDisplayName = '';
			await loadAliases();
		} catch (err) {
			aliasError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.0c2459f317');
		} finally {
			aliasCreating = false;
		}
	}

	// The alias or rule waiting for the user to confirm its deletion.
	let pendingAliasDelete = $state<{ id: string; email: string } | null>(null);
	let pendingRuleDelete = $state<string | null>(null);

	function handleDeleteAlias(id: string, email: string) {
		pendingAliasDelete = { id, email };
	}

	async function deleteAliasConfirmed(id: string) {
		aliasError = '';
		try {
			await deleteAlias(id);
			await loadAliases();
		} catch (err) {
			aliasError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.5188e3c2f9');
		}
	}

	// --- Profile Details (encrypted) ---
	let profileDetails = $state<ProfileDetails>({ title: '', company: '', phone: '', website: '' });
	let profileSaving = $state(false);
	let profileMessage = $state('');
	let profileError = $state('');

	$effect(() => {
		const email = auth.user?.email;
		if (!email || !auth.vaultReady) return;
		let cancelled = false;
		void loadProfileDetails(email)
			.then((details) => {
				if (!cancelled && details) profileDetails = details;
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	});

	async function handleSaveProfile() {
		const ref = profileKeyRef(auth.user?.email);
		if (!ref || !auth.vaultReady) return;
		profileSaving = true;
		profileMessage = '';
		profileError = '';
		try {
			const { encryptContent } = await import('$lib/kms/content-crypto.js');
			const encrypted = await encryptContent(ref, 'profile', JSON.stringify(profileDetails));
			const resp = await authFetch('/api/profile/details', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ encryptedData: encrypted })
			});
			if (!resp.ok) throw new Error($i18nText('web.routes.settings.page.svelte.7375348a5b'));
			profileMessage = $i18nText('web.routes.settings.page.svelte.a0fc79152c');
		} catch (err) {
			profileError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.9cacb33a5b');
		} finally {
			profileSaving = false;
		}
	}

	// --- Mail Rules ---
	let rulesList = $state<Rule[]>([]);
	let rulesDecrypted = $state<Map<string, RuleDefinition>>(new Map());
	let editingRuleId = $state<string | null>(null);
	let ruleName = $state('');
	let ruleLogic = $state<'and' | 'or'>('and');
	let ruleConditions = $state<RuleCondition[]>([
		{ field: 'from', operator: 'contains', value: '' }
	]);
	let ruleActions = $state<RuleAction[]>([{ type: 'move', value: '' }]);
	let ruleError = $state('');
	let ruleSaving = $state(false);
	let showAddRule = $state(false);

	// --- Blocked senders ---
	let blockedList = $state<BlockedAddress[]>([]);
	let blockedInput = $state('');
	let blockedError = $state('');
	let blockedBusy = $state(false);

	async function loadBlocked() {
		try {
			blockedList = await loadBlockedSenders();
		} catch {
			blockedError = $i18nText('web.routes.settings.page.svelte.fa5d270523');
		}
	}

	async function handleBlockSender() {
		blockedError = '';
		blockedBusy = true;
		try {
			const result = await blockSender(blockedInput);
			if (result === 'already-blocked') {
				blockedError = $i18nText('web.routes.settings.page.svelte.528f85601b');
			} else {
				blockedInput = '';
			}
			await loadBlocked();
		} catch (err) {
			blockedError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.7269fb5373');
		} finally {
			blockedBusy = false;
		}
	}

	async function handleUnblockSender(entry: BlockedAddress) {
		blockedError = '';
		blockedBusy = true;
		try {
			await unblockSender(entry);
		} catch (err) {
			blockedError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.32ba26b1cb');
		} finally {
			await loadBlocked();
			blockedBusy = false;
		}
	}

	// --- Signatures ---
	let signaturesList = $state<Signature[]>([]);
	let signaturesDecrypted = $state<Map<string | 'default', SignatureContent>>(new Map());
	let sigEditAlias = $state<string | 'default'>('default');
	let sigHtml = $state('');
	let sigText = $state('');
	let sigSaving = $state(false);
	let sigError = $state('');

	async function loadRules() {
		try {
			rulesList = await listRules();
			const decrypted = new Map<string, RuleDefinition>();
			for (const rule of rulesList) {
				try {
					decrypted.set(rule.id, await decryptRule(rule.encryptedData));
				} catch {
					/* skip unreadable */
				}
			}
			rulesDecrypted = decrypted;
		} catch {
			rulesList = [];
		}
	}

	async function loadSignatures() {
		try {
			signaturesList = await listSignatures();
			const decrypted = new Map<string | 'default', SignatureContent>();
			for (const sig of signaturesList) {
				try {
					const content = await decryptSignature(sig.encryptedData);
					decrypted.set(sig.aliasId ?? 'default', content);
				} catch (err) {
					console.error('[signatures] Failed to decrypt signature', sig.id, err);
				}
			}
			signaturesDecrypted = decrypted;
			// Load the current selection into the editor
			if (signaturesDecrypted.has(sigEditAlias)) {
				const content = signaturesDecrypted.get(sigEditAlias);
				sigHtml = content?.html ?? '';
				sigText = content?.text ?? '';
			}
		} catch (err) {
			console.error('[signatures] Failed to load signatures', err);
			signaturesList = [];
		}
	}

	function resetRuleForm() {
		editingRuleId = null;
		ruleName = '';
		ruleLogic = 'and';
		ruleConditions = [{ field: 'from', operator: 'contains', value: '' }];
		ruleActions = [{ type: 'move', value: '' }];
		showAddRule = false;
	}

	function editRule(id: string) {
		const def = rulesDecrypted.get(id);
		if (!def) return;
		editingRuleId = id;
		ruleName = def.name;
		ruleLogic = def.logic;
		ruleConditions = [...def.conditions];
		ruleActions = [...def.actions];
		showAddRule = true;
	}

	async function handleSaveRule() {
		ruleError = '';
		ruleSaving = true;
		try {
			const def = ruleDefinition(ruleName, ruleLogic, ruleConditions, ruleActions);
			const encrypted = await encryptRule(def);

			if (editingRuleId) {
				const existing = rulesList.find((r) => r.id === editingRuleId);
				await updateRule(editingRuleId, def.name, existing?.priority ?? 0, true, encrypted);
			} else {
				await createRule(def.name, rulesList.length, encrypted);
			}
			resetRuleForm();
			await loadRules();
			// Auto-deploy rules to mail server
			await autoDeploy();
		} catch (err) {
			ruleError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.1fa21350f0');
		} finally {
			ruleSaving = false;
		}
	}

	function handleDeleteRule(id: string) {
		pendingRuleDelete = id;
	}

	async function deleteRuleConfirmed(id: string) {
		try {
			await deleteRule(id);
			await loadRules();
			// Auto-deploy rules to mail server
			await autoDeploy();
		} catch {
			ruleError = $i18nText('web.routes.settings.page.svelte.79f412a55c');
		}
	}

	async function autoDeploy() {
		try {
			// Deploys the block list too: a deploy replaces the whole Sieve script.
			await deployMailFilters();
		} catch (err) {
			console.warn('[rules] auto-deploy failed:', err);
		}
	}

	async function handleSaveSignature() {
		sigError = '';
		sigSaving = true;
		try {
			const content = signatureContent(sigHtml, sigText);
			const encrypted = await encryptSignature(content);
			const aliasId = sigEditAlias === 'default' ? null : sigEditAlias;
			await upsertSignature(aliasId, encrypted);
			await loadSignatures();
		} catch (err) {
			sigError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.a66881bbc9');
		} finally {
			sigSaving = false;
		}
	}

	async function handleDeleteSignature(id: string) {
		try {
			await deleteSignature(id);
			await loadSignatures();
		} catch {
			sigError = $i18nText('web.routes.settings.page.svelte.9e46cd35af');
		}
	}

	function loadSignatureForEdit(aliasId: string | 'default') {
		sigEditAlias = aliasId;
		const content = signaturesDecrypted.get(aliasId);
		sigHtml = content?.html ?? '';
		sigText = content?.text ?? '';
		showTemplateForm = false;
	}

	// --- Signature Templates ---
	let showTemplateForm = $state(false);
	let tplName = $state('');
	let tplTitle = $state('');
	let tplCompany = $state('');
	let tplPhone = $state('');
	let tplWebsite = $state('');
	let tplSelectedId = $state('minimal');

	function applyTemplate() {
		const tpl = signatureTemplates.find((t) => t.id === tplSelectedId);
		if (!tpl) return;
		sigHtml = tpl.render({
			name: tplName.trim(),
			title: tplTitle.trim(),
			company: tplCompany.trim(),
			phone: tplPhone.trim(),
			website: tplWebsite.trim()
		});
		sigText = signatureText(sigHtml);
		showTemplateForm = false;
	}

	// --- Navigation ---
	let activeSection = $state('account');

	let sections = $derived([
		{
			id: 'account',
			label: $i18nText('context.1234754da77ac7da'),
			icon: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'
		},
		{
			id: 'mail',
			label: $i18nText('context.0cf1f209d9208ad0'),
			icon: 'M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zM22 6l-10 7L2 6'
		},
		{
			id: 'security',
			label: $i18nText('context.6e36b8815cb2e4a2'),
			icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'
		},
		{
			id: 'advanced',
			label: $i18nText('context.a700aaf2370aa22a'),
			icon: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'
		}
	]);

	// --- Advanced: search index ---
	let indexState = $state({ ready: false, indexing: false, indexedCount: 0, indexTotal: 0 });
	let mailboxCount = $state<number | null>(null);
	let mailboxCountLoading = $state(false);
	let mailboxCountError = $state('');
	let reindexing = $state(false);
	let reindexError = $state('');

	function syncIndexState() {
		const s = mail.searchIndexState;
		indexState = {
			ready: s.ready,
			indexing: s.indexing,
			indexedCount: s.indexedCount,
			indexTotal: s.indexTotal
		};
	}

	async function loadMailboxCount() {
		mailboxCountLoading = true;
		mailboxCountError = '';
		try {
			mailboxCount = await mail.getMailboxEmailCount();
		} catch (err) {
			mailboxCountError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.2ced19c306');
		} finally {
			mailboxCountLoading = false;
		}
	}

	function openSection(id: string) {
		activeSection = id;
		if (id === 'advanced') {
			syncIndexState();
			if (mailboxCount === null && !mailboxCountLoading) loadMailboxCount();
		}
	}

	async function handleReindex() {
		if (reindexing || indexState.indexing) return;
		reindexing = true;
		reindexError = '';
		try {
			await mail.rebuildSearchIndex();
			await loadMailboxCount();
		} catch (err) {
			reindexError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.a4a66012d9');
		} finally {
			reindexing = false;
		}
	}

	// --- Password change ---
	let currentPassword = $state('');
	let newPassword = $state('');
	let confirmPassword = $state('');
	let changingPassword = $state(false);
	let passwordMessage = $state('');
	let passwordError = $state('');

	// --- Recovery phrase rotation ---
	let rotatingRecovery = $state(false);
	let rotateError = $state('');
	let rotateMessage = $state('');
	let rotatedPhrase = $state('');
	let showRotateConfirm = $state(false);

	async function handleRotateRecovery() {
		rotateError = '';
		rotateMessage = '';
		rotatingRecovery = true;
		try {
			const masterKeyArmor = await keyring.loadMasterKey();
			if (!masterKeyArmor) {
				rotateError = $i18nText('web.routes.settings.page.svelte.12701d0b9a');
				return;
			}

			const openKeys = await accountKeys();
			const { newPhrase, newBlob, newSalt, newParams, newAuth } = await newRecoveryPhrase(
				openKeys,
				accountOwner()
			);
			// Proof before commit: the new phrase must open the new blob, or the old phrase stays.
			const { proveRecoveryBlob } = await import('@faral/keys/prove');
			await proveRecoveryBlob({
				phrase: newPhrase,
				salt: newSalt,
				params: newParams,
				recoveryBlob: newBlob,
				email: accountOwner(),
				root: openKeys.root
			});

			const res = await authFetch('/api/kms/auth/recovery', {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					recovery_blob: toBase64(newBlob),
					recovery_salt: toBase64(newSalt),
					recovery_params: await recoveryParamsForUpload(newParams, newAuth)
				})
			});
			if (!res.ok) {
				const body = await res.json().catch(() => ({}));
				throw new Error(body.error || `server returned ${res.status}`);
			}

			rotatedPhrase = newPhrase;
			rotateMessage = $i18nText('web.routes.settings.page.svelte.1d956b80ba');
		} catch (err) {
			rotateError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.cc5a6fe38e');
		} finally {
			rotatingRecovery = false;
			showRotateConfirm = false;
		}
	}

	function handleRotateDone() {
		rotatedPhrase = '';
		rotateMessage = '';
	}

	// --- TOTP ---
	let totpEnabled = $state(false);
	let totpSetupInProgress = $state(false);
	let totpSecret = $state('');
	let totpOtpauthURI = $state('');
	let totpVerifyCode = $state('');
	let totpMessage = $state('');
	let totpError = $state('');
	let totpLoading = $state(false);

	// --- Passkeys ---
	let passkeys = $state<{ id: string; name: string; created_at: string }[]>([]);
	let passkeyName = $state('');
	let passkeyMessage = $state('');
	let passkeyError = $state('');
	let passkeyLoading = $state(false);

	// --- Re-auth confirm dialog ---
	let confirmAction = $state<(() => Promise<void>) | null>(null);
	let confirmTitle = $state('');
	let confirmAuthMode = $state<'totp' | 'passkey'>('totp');
	let confirmTotpCode = $state('');
	let confirmError = $state('');
	let confirmLoading = $state(false);

	onMount(async () => {
		openSection(settingsSection(window.location.search));
		mail.searchIndexState.onStateChange(syncIndexState);
		syncIndexState();
		loadOrgEscrowStatus().catch(() => {});
		await Promise.all([loadMFAStatus(), loadPasskeys(), loadAliases(), loadMailDomains()]);
		// These may not exist yet (migration not applied) — load silently
		loadRules().catch(() => {});
		void loadBlocked();
		loadSignatures().catch(() => {});
	});

	// --- Org key escrow (Family/Business) ---
	// Transparency requirement: a member of a Family or Business tenant must be able to see
	// that their Master key is escrowed to the organization, i.e. that an org admin can
	// recover their account. Personal tenants have no org key and no escrow.
	let orgEscrowActive = $state<boolean | null>(null);
	// The status could not be read (a failed request): nothing is claimed either way.
	let orgEscrowUnknown = $state(false);
	let isOrgTenant = $derived(
		auth.user?.tenantType === 'organization' || auth.user?.tenantType === 'family'
	);

	async function loadOrgEscrowStatus() {
		const orgId = auth.user?.tenantId;
		if (!isOrgTenant || !orgId) return;
		try {
			const { public_key_armor } = await kmsClient.fetchOrgPublicKey(orgId);
			orgEscrowActive = !!public_key_armor;
		} catch (err) {
			// 404: the server has no escrow row for this account. Anything else is a failed
			// request, and a failed request must not read as "nobody can recover this account".
			if (escrowStatusFromError(err) === 'none') orgEscrowActive = false;
			else orgEscrowUnknown = true;
		}
	}

	async function loadMFAStatus() {
		try {
			const status = await api.get<{ totp_enabled: boolean; passkey_count: number }>(
				'/kms/mfa/status'
			);
			totpEnabled = status.totp_enabled;
		} catch {
			// ignore
		}
	}

	async function loadPasskeys() {
		try {
			passkeys = await api.get<typeof passkeys>('/kms/mfa/passkeys');
		} catch {
			passkeys = [];
		}
	}

	// --- Password change ---
	async function handleChangePassword() {
		if (changingPassword) return;
		passwordError = '';
		passwordMessage = '';

		const invalid = passwordChangeError(currentPassword, newPassword, confirmPassword);
		if (invalid) {
			passwordError = invalid;
			return;
		}

		changingPassword = true;
		try {
			const masterKeyArmor = await keyring.loadMasterKey();
			if (!masterKeyArmor) {
				passwordError = $i18nText('web.routes.settings.page.svelte.5b249adfa1');
				return;
			}

			const creds = await getCredentials();
			const oldSRPSalt = fromBase64(creds.srp_salt);

			// Fixed parameters, as at login: the served ones are not used for x (see srpSecret).
			const oldX = await srpSecret(currentPassword, oldSRPSalt);
			const currentVerifier = computeVerifier(oldX);

			const newSRPSalt = generateSalt();
			const newEncryptionSalt = generateSalt();
			const params = defaultKeyParams();

			const xResult = await argon2.hash({
				pass: newPassword,
				salt: newSRPSalt,
				time: params.time,
				mem: params.mem,
				parallelism: params.parallelism,
				hashLen: 32,
				type: 2
			});
			const x = new Uint8Array(xResult.hash);
			const verifier = computeVerifier(x);

			const newEncKey = await deriveKey(newPassword, newEncryptionSalt, params);
			const openKeys = await accountKeys();
			const { encryptedMasterKey: ciphertext, masterKeyIV: iv } = await sealForPassword(
				openKeys,
				newEncKey,
				accountOwner()
			);
			// Proof before commit: the account must open with the new password, from the values
			// that are sent below. If it does not, nothing is sent and the old password stays.
			const { provePasswordSeal } = await import('@faral/keys/prove');
			await provePasswordSeal({
				password: newPassword,
				encryptionSalt: newEncryptionSalt,
				keyParams: params,
				encryptedMasterKey: ciphertext,
				keyIV: iv,
				email: accountOwner(),
				keys: openKeys
			});

			const req: ChangePasswordRequest = {
				current_verifier: toBase64(currentVerifier),
				srp_verifier: toBase64(verifier),
				srp_salt: toBase64(newSRPSalt),
				encryption_salt: toBase64(newEncryptionSalt),
				encrypted_private_key: toBase64(ciphertext),
				key_iv: toBase64(iv),
				key_params: params
			};

			await changePassword(req);
			passwordMessage = $i18nText('web.routes.settings.page.svelte.9b2a5d7b93');
			currentPassword = '';
			newPassword = '';
			confirmPassword = '';
		} catch (err: any) {
			passwordError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.bbaa8392ca');
		} finally {
			changingPassword = false;
		}
	}

	// --- TOTP ---
	// The enrolment QR is rendered locally from the otpauth URI: it contains the shared secret,
	// so it cannot be fetched from an image service. See $lib/utils/qr.ts.
	let totpQrSvg = $derived(totpOtpauthURI ? qrToSVG(totpOtpauthURI) : '');

	async function handleTOTPSetup() {
		totpError = '';
		totpMessage = '';
		totpLoading = true;
		try {
			const resp = await api.post<{ secret: string; otpauth_uri: string }>('/kms/mfa/totp/setup');
			totpSecret = resp.secret;
			totpOtpauthURI = resp.otpauth_uri;
			totpSetupInProgress = true;
		} catch (err: any) {
			totpError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.3a41f13819');
		} finally {
			totpLoading = false;
		}
	}

	async function handleTOTPVerify() {
		if (!isTotpCode(totpVerifyCode)) {
			totpError = $i18nText('web.routes.settings.page.svelte.b715d3adc0');
			return;
		}
		totpError = '';
		totpLoading = true;
		try {
			await api.post('/kms/mfa/totp/verify', { code: totpVerifyCode });
			totpEnabled = true;
			totpSetupInProgress = false;
			totpSecret = '';
			totpOtpauthURI = '';
			totpVerifyCode = '';
			totpMessage = $i18nText('web.routes.settings.page.svelte.2c734ddec4');
		} catch (err: any) {
			totpError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.c8185aa4a7');
		} finally {
			totpLoading = false;
		}
	}

	function requireReauth(title: string, action: () => Promise<void>) {
		confirmTitle = title;
		confirmAction = action;
		confirmTotpCode = '';
		confirmError = '';
		confirmLoading = false;
		confirmAuthMode = passkeys.length > 0 ? 'passkey' : 'totp';
	}

	function closeConfirm() {
		confirmAction = null;
		confirmTotpCode = '';
		confirmError = '';
	}

	async function confirmWithTOTP() {
		if (!isTotpCode(confirmTotpCode)) {
			confirmError = $i18nText('web.routes.settings.page.svelte.5c1b9ca360');
			return;
		}
		confirmLoading = true;
		confirmError = '';
		try {
			await api.post('/auth/mfa/verify', { totp_code: confirmTotpCode });
			const action = confirmAction!();
			closeConfirm();
			await action;
		} catch (err: any) {
			confirmError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.9647e0a99a');
		} finally {
			confirmLoading = false;
		}
	}

	async function confirmWithPasskey() {
		confirmLoading = true;
		confirmError = '';
		try {
			const options = await api.post<{ publicKey: any }>('/kms/mfa/passkeys/assertion/begin');
			const publicKey = options.publicKey;
			publicKey.challenge = base64urlToBuffer(publicKey.challenge);
			if (publicKey.allowCredentials) {
				publicKey.allowCredentials = publicKey.allowCredentials.map((c: any) => ({
					...c,
					id: base64urlToBuffer(c.id)
				}));
			}

			const credential = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential;
			if (!credential) {
				confirmError = $i18nText('web.routes.settings.page.svelte.21d0fd64e9');
				return;
			}

			const response = credential.response as AuthenticatorAssertionResponse;
			await api.post('/kms/mfa/passkeys/assertion/finish', {
				id: credential.id,
				rawId: bufferToBase64url(credential.rawId),
				type: credential.type,
				response: {
					authenticatorData: bufferToBase64url(response.authenticatorData),
					clientDataJSON: bufferToBase64url(response.clientDataJSON),
					signature: bufferToBase64url(response.signature)
				}
			});

			const action = confirmAction!();
			closeConfirm();
			await action;
		} catch (err: any) {
			if (err instanceof DOMException && err.name === 'NotAllowedError') {
				confirmError = $i18nText('web.routes.settings.page.svelte.0ca8856683');
			} else {
				confirmError =
					err instanceof Error
						? err.message
						: $i18nText('web.routes.settings.page.svelte.23153e5ec2');
			}
		} finally {
			confirmLoading = false;
		}
	}

	async function handleTOTPDisable() {
		totpError = '';
		totpLoading = true;
		try {
			await api.delete('/kms/mfa/totp');
			totpEnabled = false;
			totpMessage = $i18nText('web.routes.settings.page.svelte.0f50d6bf2b');
		} catch (err: any) {
			totpError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.930f5c0b71');
		} finally {
			totpLoading = false;
		}
	}

	// --- Passkeys ---
	async function handleAddPasskey() {
		passkeyError = '';
		passkeyMessage = '';
		passkeyLoading = true;
		try {
			const options = await api.post<{ publicKey: any }>('/kms/mfa/passkeys/register/begin');
			const publicKey = options.publicKey;

			publicKey.challenge = base64urlToBuffer(publicKey.challenge);
			publicKey.user.id = base64urlToBuffer(publicKey.user.id);
			if (publicKey.excludeCredentials) {
				publicKey.excludeCredentials = publicKey.excludeCredentials.map((c: any) => ({
					...c,
					id: base64urlToBuffer(c.id)
				}));
			}

			const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential;
			if (!credential) {
				passkeyError = $i18nText('web.routes.settings.page.svelte.37929f0a4b');
				return;
			}

			const response = credential.response as AuthenticatorAttestationResponse;

			const result = await api.post<{ id: string; name: string; created_at: string }>(
				'/kms/mfa/passkeys/register/finish',
				{
					id: credential.id,
					rawId: bufferToBase64url(credential.rawId),
					type: credential.type,
					name: passkeyName || $i18nText('web.routes.settings.page.svelte.b709012ee3'),
					response: {
						attestationObject: bufferToBase64url(response.attestationObject),
						clientDataJSON: bufferToBase64url(response.clientDataJSON)
					}
				}
			);

			passkeys = [...passkeys, result];
			passkeyName = '';
			passkeyMessage = $i18nText('web.routes.settings.page.svelte.3d48501ea3');
		} catch (err: any) {
			if (err instanceof DOMException && err.name === 'NotAllowedError') {
				passkeyError = $i18nText('web.routes.settings.page.svelte.1e0faac44d');
			} else {
				passkeyError =
					err instanceof Error
						? err.message
						: $i18nText('web.routes.settings.page.svelte.17c0cf94c7');
			}
		} finally {
			passkeyLoading = false;
		}
	}

	function requestDeletePasskey(id: string) {
		const hasMFA = totpEnabled || passkeys.length > 0;
		if (!hasMFA) {
			doDeletePasskey(id);
			return;
		}
		requireReauth($i18nText('web.routes.settings.page.svelte.425dcfdfe0'), () =>
			doDeletePasskey(id)
		);
	}

	async function doDeletePasskey(id: string) {
		passkeyError = '';
		try {
			await api.delete(`/kms/mfa/passkeys/${id}`);
			passkeys = passkeys.filter((p) => p.id !== id);
			passkeyMessage = $i18nText('web.routes.settings.page.svelte.f47eeed1f4');
		} catch (err: any) {
			passkeyError =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.settings.page.svelte.acb90fa3e3');
		}
	}

	function requestTOTPDisable() {
		const hasMFA = totpEnabled || passkeys.length > 0;
		if (!hasMFA) {
			handleTOTPDisable();
			return;
		}
		requireReauth($i18nText('web.routes.settings.page.svelte.06a04413c2'), () =>
			handleTOTPDisable()
		);
	}
</script>

<svelte:head><title>{$i18nText('web.routes.settings.page.svelte.9bff99d27f')}</title></svelte:head>

<div class="settings-layout">
	<!-- Sidebar -->
	<aside class="settings-sidebar">
		<div class="sidebar-header">{$i18nText('web.routes.settings.page.svelte.17103c48fa')}</div>
		{#each sections as s}
			<button
				class="sidebar-item"
				class:sidebar-item--active={activeSection === s.id}
				onclick={() => openSection(s.id)}
			>
				<svg
					class="sidebar-icon"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d={s.icon} />
				</svg>
				{s.label}
			</button>
		{/each}
	</aside>

	<!-- Content -->
	<div class="settings-content">
		{#if activeSection === 'security'}
			<div class="content-header">
				<h1 class="content-title">{$i18nText('web.routes.settings.page.svelte.13a620186e')}</h1>
				<p class="content-desc">{$i18nText('web.routes.settings.page.svelte.c428d5c1bd')}</p>
			</div>

			<!-- Organization key escrow (Family/Business only) -->
			{#if isOrgTenant}
				<div class="card">
					<div class="card-header">
						<div class="card-icon">
							<svg
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								<path d="M3 21h18" /><path d="M5 21V8l7-5 7 5v13" /><path d="M10 21v-6h4v6" />
							</svg>
						</div>
						<div>
							<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.67da7e890a')}</h2>
							<p class="card-subtitle">
								{$i18nText('web.routes.settings.page.svelte.3255a8eba9')}
							</p>
						</div>
					</div>

					{#if orgEscrowActive === true}
						<p class="escrow-text"><RichMessage id="rich.be199c6c1387ee85fb51.0" /></p>
						<p class="escrow-text">
							{$i18nText('web.routes.settings.page.svelte.ad19c38651')}
						</p>
					{:else if orgEscrowActive === false}
						<!-- What the server reports. This browser cannot prove that no copy exists. -->
						<p class="escrow-text"><RichMessage id="rich.be199c6c1387ee85fb51.2" /></p>
					{:else if orgEscrowUnknown}
						<p class="escrow-text">{$i18nText('web.routes.settings.page.svelte.e96b548ddb')}</p>
					{:else}
						<p class="escrow-text">{$i18nText('web.routes.settings.page.svelte.3036dcb2ce')}</p>
					{/if}
				</div>
			{/if}

			<!-- Password -->
			<div class="card">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path
								d="M7 11V7a5 5 0 0 1 10 0v4"
							/>
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.3faca35065')}</h2>
						<p class="card-subtitle">{$i18nText('web.routes.settings.page.svelte.c0caa4361c')}</p>
					</div>
				</div>

				{#if passwordMessage}
					<div class="msg msg--success">{passwordMessage}</div>
				{/if}
				{#if passwordError}
					<div class="msg msg--error">{passwordError}</div>
				{/if}

				<div class="field-grid">
					<div class="field">
						<label for="current-password"
							>{$i18nText('web.routes.settings.page.svelte.c234955b13')}</label
						>
						<input
							id="current-password"
							type="password"
							autocomplete="current-password"
							bind:value={currentPassword}
							disabled={changingPassword}
						/>
					</div>
					<div class="field">
						<label for="new-password"
							>{$i18nText('web.routes.settings.page.svelte.41fd8b1fa8')}</label
						>
						<input
							id="new-password"
							type="password"
							autocomplete="new-password"
							bind:value={newPassword}
							disabled={changingPassword}
						/>
					</div>
					<div class="field">
						<label for="confirm-password"
							>{$i18nText('web.routes.settings.page.svelte.1ed3d777e4')}</label
						>
						<input
							id="confirm-password"
							type="password"
							autocomplete="new-password"
							bind:value={confirmPassword}
							disabled={changingPassword}
							onkeydown={(e) => e.key === 'Enter' && handleChangePassword()}
						/>
					</div>
				</div>

				<div class="card-actions">
					<button
						type="button"
						class="btn btn--primary"
						onclick={handleChangePassword}
						disabled={changingPassword}
					>
						{changingPassword
							? $i18nText('context.4956499acc12c21d')
							: $i18nText('context.cf974c3ea1ce50bf')}
					</button>
				</div>
			</div>

			<!-- Recovery phrase -->
			<div class="card">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M12 2l3 7h7l-5.5 4 2 7L12 16l-6.5 4 2-7L2 9h7z" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.7cd3d4f3c8')}</h2>
						<p class="card-subtitle">
							{$i18nText('web.routes.settings.page.svelte.d0104cb4b2')}
						</p>
					</div>
				</div>

				{#if rotateMessage && !rotatedPhrase}
					<div class="msg msg--success">{rotateMessage}</div>
				{/if}
				{#if rotateError}
					<div class="msg msg--error">{rotateError}</div>
				{/if}

				{#if rotatedPhrase}
					<div style="margin-top: 1rem;">
						<MnemonicReveal
							phrase={rotatedPhrase}
							title={$i18nText('web.routes.settings.page.svelte.f8a87e8c99')}
							description={$i18nText('web.routes.settings.page.svelte.72adaec930')}
							continueLabel={$i18nText('label.be199c6c1387ee85fb51.15')}
							onContinue={handleRotateDone}
						/>
					</div>
				{:else if showRotateConfirm}
					<div class="msg msg--warning" style="margin-top: 1rem;">
						<RichMessage id="rich.be199c6c1387ee85fb51.16" />
					</div>
					<div class="card-actions">
						<button
							type="button"
							class="btn btn--primary"
							onclick={handleRotateRecovery}
							disabled={rotatingRecovery}
						>
							{rotatingRecovery
								? $i18nText('context.471504b66c2c1258')
								: $i18nText('context.c523a2cc99a06955')}
						</button>
						<button
							type="button"
							class="btn btn--ghost"
							onclick={() => (showRotateConfirm = false)}
							disabled={rotatingRecovery}
						>
							{$i18nText('web.routes.settings.page.svelte.d422c16c11')}
						</button>
					</div>
				{:else}
					<div class="card-actions">
						<button
							type="button"
							class="btn btn--primary"
							onclick={() => (showRotateConfirm = true)}
						>
							{$i18nText('web.routes.settings.page.svelte.8298ef8110')}
						</button>
					</div>
				{/if}
			</div>

			<MailKeyRollover />

			<!-- TOTP -->
			<div class="card">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<rect x="2" y="4" width="20" height="16" rx="2" /><path d="M12 12h.01" /><path
								d="M17 12h.01"
							/><path d="M7 12h.01" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.94d3471518')}</h2>
						<p class="card-subtitle">
							{#if totpEnabled}
								{$i18nText('web.routes.settings.page.svelte.d5a3177119')}
							{:else}
								{$i18nText('web.routes.settings.page.svelte.4520eab276')}
							{/if}
						</p>
					</div>
					{#if totpEnabled && !totpSetupInProgress}
						<span class="badge badge--success"
							>{$i18nText('web.routes.settings.page.svelte.177c5d3121')}</span
						>
					{/if}
				</div>

				{#if totpMessage}
					<div class="msg msg--success">{totpMessage}</div>
				{/if}
				{#if totpError}
					<div class="msg msg--error">{totpError}</div>
				{/if}

				{#if totpSetupInProgress}
					<div class="totp-setup">
						<p class="totp-instruction">
							{$i18nText('web.routes.settings.page.svelte.8ea0399e0e')}
						</p>
						<div class="totp-row">
							<!-- Drawn here, on the device. The URI carries the shared secret, so it
							     must never be handed to a service that renders it.

							     {@html} is safe on this: the markup is a grid of <rect> built from
							     the matrix coordinates, and the encoded text never reaches it. -->
							<div
								class="totp-qr"
								role="img"
								aria-label={$i18nText('web.routes.settings.page.svelte.64e82c1c4e')}
							>
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- an SVG the app draws itself from the otpauth URI (lib/utils/qr.ts) -->
								{@html totpQrSvg}
							</div>
							<div class="totp-manual">
								<div class="totp-secret"><code>{totpSecret}</code></div>
								<div class="field">
									<label for="totp-verify"
										>{$i18nText('web.routes.settings.page.svelte.46a9b7abbb')}</label
									>
									<input
										id="totp-verify"
										type="text"
										inputmode="numeric"
										maxlength="6"
										pattern="[0-9]*"
										autocomplete="one-time-code"
										placeholder="000000"
										bind:value={totpVerifyCode}
										disabled={totpLoading}
										onkeydown={(e) => e.key === 'Enter' && handleTOTPVerify()}
									/>
								</div>
								<div class="btn-row">
									<button
										type="button"
										class="btn btn--primary"
										onclick={handleTOTPVerify}
										disabled={totpLoading}
										>{$i18nText('web.routes.settings.page.svelte.317e67d023')}</button
									>
									<button
										type="button"
										class="btn btn--ghost"
										onclick={() => {
											totpSetupInProgress = false;
											totpSecret = '';
											totpOtpauthURI = '';
										}}>{$i18nText('web.routes.settings.page.svelte.bdb832c7c7')}</button
									>
								</div>
							</div>
						</div>
					</div>
				{:else}
					<div class="card-actions">
						{#if totpEnabled}
							<button
								type="button"
								class="btn btn--danger-ghost"
								onclick={requestTOTPDisable}
								disabled={totpLoading}
								>{$i18nText('web.routes.settings.page.svelte.33761e66ba')}</button
							>
						{:else}
							<button
								type="button"
								class="btn btn--primary"
								onclick={handleTOTPSetup}
								disabled={totpLoading}
								>{$i18nText('web.routes.settings.page.svelte.e5577b2b41')}</button
							>
						{/if}
					</div>
				{/if}
			</div>

			<!-- Passkeys -->
			<div class="card">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M2 18v3c0 .6.4 1 1 1h4v-3h3v-3h2l1.4-1.4a6.5 6.5 0 1 0-4-4Z" /><circle
								cx="16.5"
								cy="7.5"
								r=".5"
								fill="currentColor"
							/>
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.49ea2f52ff')}</h2>
						<p class="card-subtitle">{$i18nText('web.routes.settings.page.svelte.5be9cfbaa1')}</p>
					</div>
				</div>

				{#if passkeyMessage}
					<div class="msg msg--success">{passkeyMessage}</div>
				{/if}
				{#if passkeyError}
					<div class="msg msg--error">{passkeyError}</div>
				{/if}

				{#if passkeys.length > 0}
					<div class="passkey-list">
						{#each passkeys as pk (pk.id)}
							<div class="passkey-item">
								<div class="passkey-info">
									<svg
										class="passkey-item-icon"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="1.5"
										stroke-linecap="round"
										stroke-linejoin="round"
									>
										<path d="M2 18v3c0 .6.4 1 1 1h4v-3h3v-3h2l1.4-1.4a6.5 6.5 0 1 0-4-4Z" /><circle
											cx="16.5"
											cy="7.5"
											r=".5"
											fill="currentColor"
										/>
									</svg>
									<div>
										<span class="passkey-name">{pk.name}</span>
										<span class="passkey-date"
											>{$i18nText('dynamic.bbdf105d7a0a4956', {
												p0: String(formatDate(pk.created_at))
											})}</span
										>
									</div>
								</div>
								<button
									type="button"
									class="btn btn--danger-ghost btn--sm"
									onclick={() => requestDeletePasskey(pk.id)}
									>{$i18nText('web.routes.settings.page.svelte.73af0171e4')}</button
								>
							</div>
						{/each}
					</div>
				{/if}

				<div class="passkey-add">
					<div class="field" style="max-width: 240px;">
						<label for="passkey-name"
							>{$i18nText('web.routes.settings.page.svelte.a38d79a2fa')}</label
						>
						<input
							id="passkey-name"
							type="text"
							placeholder={$i18nText('web.routes.settings.page.svelte.77d63170ec')}
							bind:value={passkeyName}
							disabled={passkeyLoading}
						/>
					</div>
					<button
						type="button"
						class="btn btn--primary"
						onclick={handleAddPasskey}
						disabled={passkeyLoading}
					>
						{passkeyLoading
							? $i18nText('context.69bc2b78165dcdc6')
							: $i18nText('context.51727f8cf35fcb6f')}
					</button>
				</div>
			</div>
		{:else if activeSection === 'account'}
			<div class="content-header">
				<h1 class="content-title">{$i18nText('web.routes.settings.page.svelte.c9e04ef974')}</h1>
				<p class="content-desc">{$i18nText('web.routes.settings.page.svelte.654f187e5b')}</p>
			</div>

			<div class="card">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.45d0f65d32')}</h2>
						<p class="card-subtitle">{$i18nText('web.routes.settings.page.svelte.8e4cccb5d4')}</p>
					</div>
				</div>

				<div class="account-info">
					<div class="account-row">
						<span class="account-label"
							>{$i18nText('web.routes.settings.page.svelte.7f3961c0ab')}</span
						>
						<span class="account-value">{auth.user?.name ?? '—'}</span>
					</div>
					<div class="account-row">
						<span class="account-label"
							>{$i18nText('web.routes.settings.page.svelte.4bac0f9571')}</span
						>
						<span class="account-value">{auth.user?.email ?? '—'}</span>
					</div>
					<div class="account-row">
						<span class="account-label"
							>{$i18nText('web.routes.settings.page.svelte.a42ad57042')}</span
						>
						<span class="account-value"
							>{auth.isOrganization
								? $i18nText('context.75f986f4b3285b6b')
								: $i18nText('context.3964c3fbc678a4cd')}</span
						>
					</div>
				</div>
			</div>

			<div class="card" style="margin-top: 16px; overflow: visible;"><LanguageSetting /></div>
			<div class="card" style="margin-top: 16px;">
				<AISetting
					load={async () => aiControlState(await loadAISettings())}
					save={async (enabled) => aiControlState(await saveAISettings(enabled))}
				/>
			</div>

			<!-- Professional Details (encrypted) -->
			<div class="card" style="margin-top: 16px;">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<rect x="2" y="7" width="20" height="14" rx="2" ry="2" /><path
								d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"
							/>
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.e53f834ebc')}</h2>
						<p class="card-subtitle">{$i18nText('web.routes.settings.page.svelte.61f73302a0')}</p>
					</div>
				</div>

				<div class="field-grid" style="max-width: 100%;">
					<div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
						<div class="field">
							<label for="profile-title"
								>{$i18nText('web.routes.settings.page.svelte.721bf2e76d')}</label
							>
							<input
								id="profile-title"
								type="text"
								bind:value={profileDetails.title}
								placeholder={$i18nText('web.routes.settings.page.svelte.882a05f3de')}
							/>
						</div>
						<div class="field">
							<label for="profile-company"
								>{$i18nText('web.routes.settings.page.svelte.011c844067')}</label
							>
							<input
								id="profile-company"
								type="text"
								bind:value={profileDetails.company}
								placeholder={$i18nText('web.routes.settings.page.svelte.b52f447ea5')}
							/>
						</div>
						<div class="field">
							<label for="profile-phone"
								>{$i18nText('web.routes.settings.page.svelte.03a03aab0c')}</label
							>
							<input
								id="profile-phone"
								type="text"
								bind:value={profileDetails.phone}
								placeholder={$i18nText('web.routes.settings.page.svelte.5884702dc1')}
							/>
						</div>
						<div class="field">
							<label for="profile-website"
								>{$i18nText('web.routes.settings.page.svelte.f1679c1ae2')}</label
							>
							<input
								id="profile-website"
								type="text"
								bind:value={profileDetails.website}
								placeholder={$i18nText('web.routes.settings.page.svelte.686a8e8d82')}
							/>
						</div>
					</div>
				</div>

				{#if profileMessage}
					<div class="msg msg--success">{profileMessage}</div>
				{/if}
				{#if profileError}
					<div class="msg msg--error">{profileError}</div>
				{/if}

				<button
					onclick={handleSaveProfile}
					class="btn btn--primary"
					disabled={profileSaving || !auth.user?.email || !auth.vaultReady}
					>{profileSaving
						? $i18nText('context.da902bb30a387429')
						: $i18nText('context.b6950876071620d7')}</button
				>
			</div>

			<!-- Email Aliases -->
			<div class="card" style="margin-top: 16px;">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path
								d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"
							/>
							<path d="M22 6l-10 7L2 6" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.f7b4473d82')}</h2>
						<p class="card-subtitle">
							{$i18nText('dynamic.15a928f5a0fb182d', { p0: String(aliasList.length) })}
						</p>
					</div>
				</div>

				{#if aliasList.length > 0}
					<div style="margin-bottom: 12px;">
						{#each aliasList as alias}
							<div
								class="account-row"
								style="display: flex; align-items: center; justify-content: space-between;"
							>
								<div>
									<span class="account-value">{alias.alias}</span>
									{#if alias.displayName}
										<span
											style="color: var(--color-text-tertiary); font-size: 12px; margin-left: 8px;"
											>{alias.displayName}</span
										>
									{/if}
								</div>
								<button
									onclick={() => handleDeleteAlias(alias.id, alias.alias)}
									class="btn btn--danger-ghost btn--sm"
									>{$i18nText('web.routes.settings.page.svelte.b1cf0ce3d8')}</button
								>
							</div>
						{/each}
					</div>
				{/if}

				{#if aliasError}
					<div class="msg msg--error">{aliasError}</div>
				{/if}

				{#if aliasList.length < 10}
					<div class="field-grid">
						<div class="field">
							<label for="new-alias-local"
								>{$i18nText('web.routes.settings.page.svelte.6f0e29e4ae')}</label
							>
							<div style="display: flex; gap: 4px; align-items: center;">
								<input
									id="new-alias-local"
									type="text"
									bind:value={newAliasLocal}
									placeholder={$i18nText('web.routes.settings.page.svelte.731fcf49bb')}
									style="flex: 1;"
								/>
								{#if mailDomains.length > 1}
									<Select
										bind:value={aliasDomain}
										ariaLabel={$i18nText('web.routes.settings.page.svelte.3dedf5a786')}
										style="font-size: 13px;"
										options={mailDomains.map((domain) => ({ value: domain, label: `@${domain}` }))}
									/>
								{:else}
									<span style="color: var(--color-text-tertiary); font-size: 13px;"
										>@{aliasDomain}</span
									>
								{/if}
							</div>
						</div>
						<div class="field">
							<label for="new-alias-display-name"
								>{$i18nText('web.routes.settings.page.svelte.7c0e34e80c')}</label
							>
							<input
								id="new-alias-display-name"
								type="text"
								bind:value={newAliasDisplayName}
								placeholder={$i18nText('web.routes.settings.page.svelte.ec84ab9c22')}
							/>
						</div>
					</div>
					<button
						onclick={handleCreateAlias}
						class="btn btn--primary"
						disabled={aliasCreating || !newAliasLocal.trim() || !aliasDomain}
						>{aliasCreating
							? $i18nText('context.09a0a4c58c5c5fec')
							: $i18nText('context.e633ab65ef6bad37')}</button
					>
				{/if}
			</div>
		{:else if activeSection === 'mail'}
			<div class="content-header">
				<h1 class="content-title">{$i18nText('web.routes.settings.page.svelte.902e642a24')}</h1>
				<p class="content-desc">{$i18nText('web.routes.settings.page.svelte.25746be4bf')}</p>
			</div>

			<!-- Filter Rules -->
			<div class="card">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.f151864f49')}</h2>
						<p class="card-subtitle">
							{$i18nText('dynamic.107f533103e34201', { p0: String(rulesList.length) })}
						</p>
					</div>
				</div>

				{#if rulesList.length > 0}
					<div style="margin-bottom: 12px;">
						{#each rulesList as rule}
							{@const def = rulesDecrypted.get(rule.id)}
							<div
								class="account-row"
								style="display: flex; align-items: center; justify-content: space-between; gap: 8px;"
							>
								<div style="flex: 1; min-width: 0;">
									<span class="account-value">{def?.name ?? rule.name}</span>
									{#if def}
										<span
											style="color: var(--color-text-tertiary); font-size: 12px; margin-left: 8px;"
										>
											{$i18nText('count.conditions', { count: def.conditions.length })} → {def.actions
												.map((a) => a.type)
												.join(', ')}
										</span>
									{/if}
								</div>
								<button onclick={() => editRule(rule.id)} class="btn btn--ghost btn--sm"
									>{$i18nText('web.routes.settings.page.svelte.3dc94a3571')}</button
								>
								<button
									onclick={() => handleDeleteRule(rule.id)}
									class="btn btn--danger-ghost btn--sm"
									>{$i18nText('web.routes.settings.page.svelte.b1e48ac4de')}</button
								>
							</div>
						{/each}
					</div>
				{/if}

				{#if ruleError}
					<div class="msg msg--error">{ruleError}</div>
				{/if}

				{#if showAddRule}
					<div
						style="border: 1px solid var(--color-border-primary); border-radius: var(--radius-md); padding: 16px; margin-bottom: 12px;"
					>
						<div class="field-grid">
							<div class="field">
								<label for="rule-name"
									>{$i18nText('web.routes.settings.page.svelte.fb81be26c1')}</label
								>
								<input
									id="rule-name"
									type="text"
									bind:value={ruleName}
									placeholder={$i18nText('web.routes.settings.page.svelte.2239242f89')}
								/>
							</div>
						</div>

						<div style="margin-bottom: 12px;">
							<div style="display: flex; align-items: center; gap: 8px; margin-bottom: 8px;">
								<span style="font-size: 12px; font-weight: 500; color: var(--color-text-secondary);"
									>{$i18nText('web.routes.settings.page.svelte.4e56d9ec92')}</span
								>
								<Select
									bind:value={ruleLogic}
									ariaLabel={$i18nText('rules.aria.match')}
									size="sm"
									style="font-size: 12px;"
									options={[
										{
											value: 'and' as const,
											label: $i18nText('web.routes.settings.page.svelte.d5d46cbcb4')
										},
										{
											value: 'or' as const,
											label: $i18nText('web.routes.settings.page.svelte.632dda6fca')
										}
									]}
								/>
							</div>
							{#each ruleConditions as cond, i}
								<div style="display: flex; gap: 6px; align-items: center; margin-bottom: 6px;">
									<Select
										bind:value={cond.field}
										ariaLabel={$i18nText('rules.aria.field', { number: i + 1 })}
										style="font-size: 13px;"
										options={[
											{
												value: 'from',
												label: $i18nText('web.routes.settings.page.svelte.bb979d3685')
											},
											{
												value: 'to',
												label: $i18nText('web.routes.settings.page.svelte.392a5b2714')
											},
											{
												value: 'subject',
												label: $i18nText('web.routes.settings.page.svelte.e62d4feba2')
											},
											{
												value: 'cc',
												label: $i18nText('web.routes.settings.page.svelte.ba83e6c343')
											},
											{ value: 'list-id', label: 'List-Id' }
										]}
									/>
									<Select
										bind:value={cond.operator}
										ariaLabel={$i18nText('rules.aria.operator', { number: i + 1 })}
										style="font-size: 13px;"
										options={[
											{
												value: 'is',
												label: $i18nText('web.routes.settings.page.svelte.1df449b4a2')
											},
											{
												value: 'contains',
												label: $i18nText('web.routes.settings.page.svelte.587a633805')
											},
											{
												value: 'starts-with',
												label: $i18nText('web.routes.settings.page.svelte.45c8469c33')
											},
											{
												value: 'ends-with',
												label: $i18nText('web.routes.settings.page.svelte.fc36727677')
											},
											{
												value: 'matches',
												label: $i18nText('web.routes.settings.page.svelte.4235506947')
											}
										]}
									/>
									<input
										type="text"
										bind:value={cond.value}
										placeholder={$i18nText('web.routes.settings.page.svelte.018b4f11af')}
										style="flex: 1; font-size: 13px; padding: 5px 8px; border-radius: 4px; border: 1px solid var(--color-border-primary); background: transparent; color: var(--color-text-primary);"
									/>
									{#if ruleConditions.length > 1}
										<button
											onclick={() => (ruleConditions = ruleConditions.filter((_, j) => j !== i))}
											style="color: var(--color-danger); background: none; border: none; cursor: pointer; font-size: 16px; padding: 0 4px;"
											>×</button
										>
									{/if}
								</div>
							{/each}
							<button
								onclick={() =>
									(ruleConditions = [
										...ruleConditions,
										{ field: 'from', operator: 'contains', value: '' }
									])}
								class="btn btn--ghost btn--sm"
								style="margin-top: 4px;"
								>{$i18nText('web.routes.settings.page.svelte.c0ffd2ded0')}</button
							>
						</div>

						<div style="margin-bottom: 12px;">
							<span
								style="font-size: 12px; font-weight: 500; color: var(--color-text-secondary); display: block; margin-bottom: 8px;"
								>{$i18nText('web.routes.settings.page.svelte.9b5960baf6')}</span
							>
							{#each ruleActions as action, i}
								<div style="display: flex; gap: 6px; align-items: center; margin-bottom: 6px;">
									<Select
										bind:value={action.type}
										ariaLabel={$i18nText('rules.aria.action', { number: i + 1 })}
										style="font-size: 13px;"
										options={[
											{
												value: 'move',
												label: $i18nText('web.routes.settings.page.svelte.14d6a7ebac')
											},
											{
												value: 'mark-read',
												label: $i18nText('web.routes.settings.page.svelte.d9a7434c7c')
											},
											{
												value: 'forward',
												label: $i18nText('web.routes.settings.page.svelte.f606b3bdb8')
											},
											{
												value: 'delete',
												label: $i18nText('web.routes.settings.page.svelte.f42a5b8322')
											}
										]}
									/>
									{#if action.type === 'move'}
										<Select
											bind:value={action.value}
											ariaLabel={$i18nText('rules.aria.folder', { number: i + 1 })}
											style="flex: 1; font-size: 13px;"
											options={[
												{
													value: '',
													label: $i18nText('web.routes.settings.page.svelte.5686b2fa02')
												},
												...mail.mailboxes
													.filter(
														(m) => m.role !== 'sent' && m.role !== 'drafts' && m.role !== 'outbox'
													)
													.map((mb) => ({ value: mb.name, label: $mailboxLabel(mb) }))
											]}
										/>
									{:else if action.type === 'forward'}
										<input
											type="text"
											bind:value={action.value}
											placeholder={$i18nText('web.routes.settings.page.svelte.75f40fb4b6')}
											style="flex: 1; font-size: 13px; padding: 5px 8px; border-radius: 4px; border: 1px solid var(--color-border-primary); background: transparent; color: var(--color-text-primary);"
										/>
									{/if}
									{#if ruleActions.length > 1}
										<button
											onclick={() => (ruleActions = ruleActions.filter((_, j) => j !== i))}
											style="color: var(--color-danger); background: none; border: none; cursor: pointer; font-size: 16px; padding: 0 4px;"
											>×</button
										>
									{/if}
								</div>
							{/each}
							<button
								onclick={() => (ruleActions = [...ruleActions, { type: 'move', value: '' }])}
								class="btn btn--ghost btn--sm"
								style="margin-top: 4px;"
								>{$i18nText('web.routes.settings.page.svelte.66c83c438a')}</button
							>
						</div>

						<div class="btn-row">
							<button onclick={handleSaveRule} class="btn btn--primary" disabled={ruleSaving}
								>{ruleSaving
									? $i18nText('context.da902bb30a387429')
									: editingRuleId
										? $i18nText('context.00243cc39284789d')
										: $i18nText('context.7aeb1f57b0bb528a')}</button
							>
							<button onclick={resetRuleForm} class="btn btn--ghost"
								>{$i18nText('web.routes.settings.page.svelte.663b31c210')}</button
							>
						</div>
					</div>
				{:else}
					<button onclick={() => (showAddRule = true)} class="btn btn--primary"
						>{$i18nText('web.routes.settings.page.svelte.b304cda101')}</button
					>
				{/if}
			</div>

			<!-- Blocked senders -->
			<div class="card" style="margin-top: 16px;">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<circle cx="12" cy="12" r="10" />
							<line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.2450aa2efd')}</h2>
						<p class="card-subtitle">{$i18nText('web.routes.settings.page.svelte.2b6f0ce6e4')}</p>
					</div>
				</div>

				{#if blockedList.length > 0}
					<div style="margin-bottom: 12px;">
						{#each blockedList as entry (entry.id)}
							<div
								class="account-row"
								style="display: flex; align-items: center; justify-content: space-between; gap: 8px;"
							>
								<span
									class="account-value"
									style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis;"
									>{entry.address}</span
								>
								<button
									onclick={() => handleUnblockSender(entry)}
									class="btn btn--ghost btn--sm"
									disabled={blockedBusy}
									aria-label={$i18nText('dynamic.29e5d13aeef5d853', { p0: String(entry.address) })}
									>Unblock</button
								>
							</div>
						{/each}
					</div>
				{:else}
					<p style="color: var(--color-text-tertiary); font-size: 13px; margin-bottom: 12px;">
						{$i18nText('web.routes.settings.page.svelte.66bed4e0f1')}
					</p>
				{/if}

				{#if blockedError}
					<div class="msg msg--error">{blockedError}</div>
				{/if}

				<div class="field-grid">
					<div class="field">
						<label for="blocked-address"
							>{$i18nText('web.routes.settings.page.svelte.4cb7db6f89')}</label
						>
						<input
							id="blocked-address"
							type="email"
							bind:value={blockedInput}
							placeholder={$i18nText('web.routes.settings.page.svelte.418af35e6e')}
							autocomplete="off"
						/>
					</div>
				</div>
				<div class="btn-row">
					<button
						onclick={handleBlockSender}
						class="btn btn--primary"
						disabled={blockedBusy || !blockedInput.trim()}
						>{blockedBusy
							? $i18nText('context.da902bb30a387429')
							: $i18nText('context.0eff700ae9cc02a2')}</button
					>
				</div>
			</div>

			<!-- Active Sieve Preview (hidden from regular users — system filter is internal) -->

			<!-- Email Signatures -->
			<div class="card" style="margin-top: 16px;">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.0b94350fd6')}</h2>
						<p class="card-subtitle">{$i18nText('web.routes.settings.page.svelte.fb4709c508')}</p>
					</div>
				</div>

				<div class="field-grid" style="max-width: 100%;">
					<div class="field">
						<label for="sig-edit-alias"
							>{$i18nText('web.routes.settings.page.svelte.9a63034b8a')}</label
						>
						<Select
							id="sig-edit-alias"
							bind:value={sigEditAlias}
							onchange={() => loadSignatureForEdit(sigEditAlias)}
							style="font-size: 13px;"
							options={[
								{
									value: 'default',
									label: $i18nText('web.routes.settings.page.svelte.36723ca356')
								},
								...aliasList.map((alias) => ({ value: alias.id, label: alias.alias }))
							]}
						/>
					</div>
				</div>

				<!-- Template picker -->
				{#if !showTemplateForm}
					<button
						onclick={() => {
							showTemplateForm = true;
							tplName = tplName || auth.user?.name || '';
							tplTitle = tplTitle || profileDetails.title;
							tplCompany = tplCompany || profileDetails.company;
							tplPhone = tplPhone || profileDetails.phone;
							tplWebsite = tplWebsite || profileDetails.website;
						}}
						class="btn btn--ghost btn--sm"
						style="margin-bottom: 12px;"
						>{$i18nText('web.routes.settings.page.svelte.17c4d8b14f')}</button
					>
				{:else}
					<div
						style="border: 1px solid var(--color-border-primary); border-radius: var(--radius-md); padding: 16px; margin-bottom: 12px;"
					>
						<div style="display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap;">
							{#each signatureTemplates as tpl}
								<button
									onclick={() => (tplSelectedId = tpl.id)}
									class="btn btn--sm"
									style="{tplSelectedId === tpl.id
										? 'background-color: var(--color-accent-subtle); color: var(--color-accent); border: 1px solid var(--color-accent);'
										: 'background: transparent; color: var(--color-text-secondary); border: 1px solid var(--color-border-primary);'} border-radius: 6px; cursor: pointer;"
									>{tpl.label}</button
								>
							{/each}
						</div>
						<p style="font-size: 12px; color: var(--color-text-tertiary); margin-bottom: 12px;">
							{signatureTemplates.find((t) => t.id === tplSelectedId)?.preview}
						</p>

						<div
							style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px;"
						>
							<div class="field">
								<label for="sig-tpl-name"
									>{$i18nText('web.routes.settings.page.svelte.8202a20e75')}</label
								>
								<input
									id="sig-tpl-name"
									type="text"
									bind:value={tplName}
									placeholder={$i18nText('web.routes.settings.page.svelte.13be845023')}
								/>
							</div>
							<div class="field">
								<label for="sig-tpl-title"
									>{$i18nText('web.routes.settings.page.svelte.a9c7fe8baf')}</label
								>
								<input
									id="sig-tpl-title"
									type="text"
									bind:value={tplTitle}
									placeholder={$i18nText('web.routes.settings.page.svelte.d09ba4d6bb')}
								/>
							</div>
							<div class="field">
								<label for="sig-tpl-company"
									>{$i18nText('web.routes.settings.page.svelte.16900a9981')}</label
								>
								<input
									id="sig-tpl-company"
									type="text"
									bind:value={tplCompany}
									placeholder={$i18nText('web.routes.settings.page.svelte.d2ae24155d')}
								/>
							</div>
							<div class="field">
								<label for="sig-tpl-phone"
									>{$i18nText('web.routes.settings.page.svelte.58c02e5eac')}</label
								>
								<input
									id="sig-tpl-phone"
									type="text"
									bind:value={tplPhone}
									placeholder={$i18nText('web.routes.settings.page.svelte.81b975ffb0')}
								/>
							</div>
							<div class="field">
								<label for="sig-tpl-website"
									>{$i18nText('web.routes.settings.page.svelte.b1597fcbf2')}</label
								>
								<input
									id="sig-tpl-website"
									type="text"
									bind:value={tplWebsite}
									placeholder={$i18nText('web.routes.settings.page.svelte.2e73c83aad')}
								/>
							</div>
						</div>

						<div class="btn-row">
							<button onclick={applyTemplate} class="btn btn--primary" disabled={!tplName.trim()}
								>{$i18nText('web.routes.settings.page.svelte.b60ed840cf')}</button
							>
							<button onclick={() => (showTemplateForm = false)} class="btn btn--ghost"
								>{$i18nText('web.routes.settings.page.svelte.7abf5137b0')}</button
							>
						</div>
					</div>
				{/if}

				<!-- Preview -->
				{#if sigHtml}
					<div style="margin-bottom: 12px;">
						<span
							style="font-size: 12px; font-weight: 500; color: var(--color-text-secondary); display: block; margin-bottom: 6px;"
							>{$i18nText('web.routes.settings.page.svelte.05c90d1905')}</span
						>
						<div
							style="border: 1px solid var(--color-border-secondary); border-radius: var(--radius-sm); padding: 16px; background: var(--color-bg-primary); color: var(--color-text-primary);"
						>
							<!-- eslint-disable-next-line svelte/no-at-html-tags -- the user's own signature, sanitized for the page -->
							{@html sanitizeHTML(sigHtml, { styles: 'none' })}
						</div>
					</div>
				{/if}

				<!-- Raw HTML editor -->
				<div class="field-grid" style="max-width: 100%;">
					<div class="field">
						<label for="sig-html">{$i18nText('signature.htmlLabel')}</label>
						<textarea
							id="sig-html"
							bind:value={sigHtml}
							rows="5"
							placeholder={$i18nText('web.routes.settings.page.svelte.2469612012')}
							style="font-size: 13px; padding: 8px 10px; border-radius: var(--radius-sm); border: 1px solid var(--color-border-primary); background: var(--color-bg-secondary); color: var(--color-text-primary); resize: vertical; font-family: var(--font-mono); width: 100%;"
						></textarea>
					</div>
				</div>

				{#if sigError}
					<div class="msg msg--error">{sigError}</div>
				{/if}

				<div class="btn-row">
					<button onclick={handleSaveSignature} class="btn btn--primary" disabled={sigSaving}
						>{sigSaving
							? $i18nText('context.da902bb30a387429')
							: $i18nText('context.d49fb512cc6b1fdc')}</button
					>
					{#if signaturesDecrypted.has(sigEditAlias)}
						{@const sig = signaturesList.find((s) => (s.aliasId ?? 'default') === sigEditAlias)}
						{#if sig}
							<button onclick={() => handleDeleteSignature(sig.id)} class="btn btn--danger-ghost"
								>{$i18nText('web.routes.settings.page.svelte.a6baab7552')}</button
							>
						{/if}
					{/if}
				</div>
			</div>
		{:else if activeSection === 'advanced'}
			<div class="content-header">
				<h1 class="content-title">{$i18nText('web.routes.settings.page.svelte.35374f61df')}</h1>
				<p class="content-desc">{$i18nText('web.routes.settings.page.svelte.bd59c188bd')}</p>
			</div>

			<div class="card">
				<div class="card-header">
					<div class="card-icon">
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" />
						</svg>
					</div>
					<div>
						<h2 class="card-title">{$i18nText('web.routes.settings.page.svelte.bbe1834369')}</h2>
						<p class="card-subtitle">{$i18nText('web.routes.settings.page.svelte.8f2c0c86f7')}</p>
					</div>
					{#if indexState.indexing}
						<span class="badge">{$i18nText('web.routes.settings.page.svelte.1042c75a09')}</span>
					{:else if indexState.ready}
						<span class="badge badge--success"
							>{$i18nText('web.routes.settings.page.svelte.30145d2f83')}</span
						>
					{/if}
				</div>

				{#if reindexError}
					<div class="msg msg--error">{reindexError}</div>
				{/if}
				{#if mailboxCountError}
					<div class="msg msg--error">
						{$i18nText('dynamic.34dd0ca614570015', { p0: String(mailboxCountError) })}
					</div>
				{/if}

				<div class="account-info">
					<div class="account-row">
						<span class="account-label"
							>{$i18nText('web.routes.settings.page.svelte.ccef11c6d5')}</span
						>
						<span class="account-value">
							{#if indexState.indexing}
								{$i18nText('search.indexing', {
									count: indexState.indexedCount
								})}{#if indexState.indexTotal > 0}
									/ {indexState.indexTotal.toLocaleString($languageLocale)}{/if}
							{:else if indexState.ready}
								{$i18nText('web.routes.settings.page.svelte.2eff813b7c')}
							{:else}
								{$i18nText('web.routes.settings.page.svelte.8732456c5c')}
							{/if}
						</span>
					</div>
					<div class="account-row">
						<span class="account-label"
							>{$i18nText('web.routes.settings.page.svelte.2393175f53')}</span
						>
						<span class="account-value"
							>{indexState.indexedCount.toLocaleString($languageLocale)}</span
						>
					</div>
					<div class="account-row">
						<span class="account-label"
							>{$i18nText('web.routes.settings.page.svelte.b794c5bff3')}</span
						>
						<span class="account-value">
							{#if mailboxCountLoading}…{:else if mailboxCount === null}—{:else}{mailboxCount.toLocaleString(
									$languageLocale
								)}{/if}
						</span>
					</div>
					{#if mailboxCount !== null && mailboxCount > 0 && indexState.ready}
						<div class="account-row">
							<span class="account-label"
								>{$i18nText('web.routes.settings.page.svelte.a4a0005c2b')}</span
							>
							<span class="account-value"
								>{Math.min(100, Math.round((indexState.indexedCount / mailboxCount) * 100))}%</span
							>
						</div>
					{/if}
				</div>

				<div class="card-actions">
					<button
						type="button"
						class="btn btn--primary"
						onclick={handleReindex}
						disabled={reindexing || indexState.indexing}
					>
						{reindexing || indexState.indexing
							? $i18nText('context.b1950497d0b6046e')
							: $i18nText('context.84c844caa5582bba')}
					</button>
					<button
						type="button"
						class="btn btn--ghost"
						onclick={loadMailboxCount}
						disabled={mailboxCountLoading}
					>
						{$i18nText('web.routes.settings.page.svelte.1389d37bee')}
					</button>
				</div>
				<p class="card-subtitle" style="margin-top: 10px;">
					{$i18nText('web.routes.settings.page.svelte.f5dd26ad5a')}
				</p>
			</div>
		{/if}
	</div>
</div>

{#if confirmAction}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="confirm-overlay" onkeydown={(e) => e.key === 'Escape' && closeConfirm()}>
		<div class="confirm-dialog" role="dialog" aria-modal="true">
			<h3 class="confirm-title">{confirmTitle}</h3>
			<p class="confirm-desc">{$i18nText('web.routes.settings.page.svelte.81b47b29d8')}</p>

			{#if confirmError}
				<div class="msg msg--error">{confirmError}</div>
			{/if}

			{#if confirmAuthMode === 'passkey'}
				<button
					type="button"
					class="btn btn--primary confirm-btn"
					onclick={confirmWithPasskey}
					disabled={confirmLoading}
				>
					{confirmLoading
						? $i18nText('context.b0fd6fad8339feae')
						: $i18nText('context.8cbcec33690b10b3')}
				</button>
				{#if totpEnabled}
					<button
						type="button"
						class="confirm-switch"
						onclick={() => {
							confirmAuthMode = 'totp';
							confirmError = '';
						}}
					>
						{$i18nText('web.routes.settings.page.svelte.54c85b3f1e')}
					</button>
				{/if}
			{:else}
				<div class="field" style="margin-bottom: 12px;">
					<label for="confirm-totp">{$i18nText('web.routes.settings.page.svelte.e779881e7d')}</label
					>
					<input
						id="confirm-totp"
						type="text"
						inputmode="numeric"
						autocomplete="one-time-code"
						maxlength="6"
						pattern="[0-9]*"
						placeholder="000000"
						bind:value={confirmTotpCode}
						disabled={confirmLoading}
						onkeydown={(e) => e.key === 'Enter' && confirmWithTOTP()}
					/>
				</div>
				<button
					type="button"
					class="btn btn--primary confirm-btn"
					onclick={confirmWithTOTP}
					disabled={confirmLoading}
				>
					{confirmLoading
						? $i18nText('context.b0fd6fad8339feae')
						: $i18nText('context.2c3e8a1da1a5e827')}
				</button>
				{#if passkeys.length > 0}
					<button
						type="button"
						class="confirm-switch"
						onclick={() => {
							confirmAuthMode = 'passkey';
							confirmError = '';
						}}
					>
						{$i18nText('web.routes.settings.page.svelte.33a59f57a9')}
					</button>
				{/if}
			{/if}

			<button type="button" class="confirm-cancel" onclick={closeConfirm}>Cancel</button>
		</div>
	</div>
{/if}

{#if pendingAliasDelete}
	{@const alias = pendingAliasDelete}
	<ConfirmDialog
		title={$i18nText('context.92ae6d2e2407cad9', { p0: String(alias.email) })}
		message={$i18nText('web.routes.settings.page.svelte.71586e7745')}
		onconfirm={() => {
			// Read the target before clearing it: {@const} values follow the state they come from.
			const id = alias.id;
			pendingAliasDelete = null;
			void deleteAliasConfirmed(id);
		}}
		oncancel={() => (pendingAliasDelete = null)}
	/>
{/if}
{#if pendingRuleDelete}
	{@const ruleId = pendingRuleDelete}
	<ConfirmDialog
		title={$i18nText('web.routes.settings.page.svelte.c12eadf5a3')}
		onconfirm={() => {
			const id = ruleId;
			pendingRuleDelete = null;
			void deleteRuleConfirmed(id);
		}}
		oncancel={() => (pendingRuleDelete = null)}
	/>
{/if}

<style>
	/* ── Layout ── */
	.settings-layout {
		display: flex;
		width: 100%;
		height: 100%;
		overflow: hidden;
	}

	/* ── Sidebar ── */
	.settings-sidebar {
		width: var(--density-sidebar-width);
		min-width: 200px;
		flex-shrink: 0;
		background-color: var(--color-pane-sidebar);
		border-right: 1px solid var(--color-border-secondary);
		padding: 16px 8px;
		overflow-y: auto;
	}

	.sidebar-header {
		font-size: 11px;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--color-text-tertiary);
		padding: 0 10px 12px;
	}

	.sidebar-item {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 8px 10px;
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-secondary);
		background: none;
		border: none;
		border-radius: var(--radius-md);
		cursor: pointer;
		transition:
			background-color var(--transition-fast),
			color var(--transition-fast);
		text-align: left;
	}

	.sidebar-item:hover {
		background-color: var(--color-row-hover);
		color: var(--color-text-primary);
	}

	.sidebar-item--active {
		background-color: var(--color-accent-subtle);
		color: var(--color-accent);
	}

	.sidebar-icon {
		width: 16px;
		height: 16px;
		flex-shrink: 0;
	}

	/* ── Content ── */
	.settings-content {
		flex: 1;
		overflow-y: auto;
		padding: 32px 40px;
		background-color: var(--color-pane-reader);
	}

	.content-header {
		margin-bottom: 24px;
	}

	.content-title {
		font-size: 18px;
		font-weight: 600;
		color: var(--color-text-primary);
		margin-bottom: 4px;
	}

	.content-desc {
		font-size: 13px;
		color: var(--color-text-secondary);
	}

	/* ── Cards ── */
	.card {
		border: 1px solid var(--color-border-secondary);
		border-radius: var(--radius-md);
		background-color: var(--color-bg-elevated);
		padding: 20px;
		margin-bottom: 16px;
	}

	.card-header {
		display: flex;
		align-items: flex-start;
		gap: 14px;
		margin-bottom: 16px;
	}

	.card-icon {
		width: 32px;
		height: 32px;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		border-radius: var(--radius-md);
		background-color: var(--color-accent-subtle);
		color: var(--color-accent);
		padding: 6px;
	}

	.card-icon svg {
		width: 100%;
		height: 100%;
	}

	.card-title {
		font-size: 14px;
		font-weight: 600;
		color: var(--color-text-primary);
		margin-bottom: 2px;
	}

	.card-subtitle {
		font-size: 13px;
		color: var(--color-text-secondary);
		line-height: 1.4;
	}

	.escrow-text {
		font-size: 13px;
		color: var(--color-text-secondary);
		line-height: 1.6;
		margin: 0 0 10px;
	}

	.escrow-text:last-child {
		margin-bottom: 0;
	}

	.escrow-text :global(strong) {
		color: var(--color-text-primary);
		font-weight: 600;
	}

	.card-actions {
		display: flex;
		gap: 8px;
	}

	.badge {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: var(--radius-full);
		margin-left: auto;
		flex-shrink: 0;
		align-self: center;
	}

	.badge--success {
		background-color: var(--color-success-subtle);
		color: var(--color-success);
	}

	/* ── Fields ── */
	.field-grid {
		display: flex;
		flex-direction: column;
		gap: 12px;
		margin-bottom: 16px;
		max-width: 400px;
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.field label {
		font-size: 12px;
		font-weight: 500;
		color: var(--color-text-secondary);
	}

	.field input {
		padding: 7px 10px;
		font-size: 13px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-secondary);
		color: var(--color-text-primary);
		outline: none;
		transition: border-color 120ms ease;
	}

	/* A dropdown alone under its label is as high as the text fields. */
	.field :global(.faral-select-trigger) {
		min-height: 36px;
	}

	.field input:focus {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px var(--color-accent-subtle);
	}

	.field input:disabled {
		opacity: 0.5;
	}

	/* ── Buttons ── */
	.btn {
		padding: 7px 14px;
		font-size: 13px;
		font-weight: 500;
		border-radius: var(--radius-sm);
		border: none;
		cursor: pointer;
		transition:
			opacity var(--transition-fast),
			background-color var(--transition-fast);
	}

	.btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.btn--primary {
		background-color: var(--color-accent);
		color: #fff;
	}

	.btn--primary:hover:not(:disabled) {
		opacity: 0.9;
	}

	.btn--danger-ghost {
		background-color: transparent;
		color: var(--color-danger);
		border: 1px solid var(--color-danger);
	}

	.btn--danger-ghost:hover:not(:disabled) {
		background-color: var(--color-danger-subtle);
	}

	.btn--ghost {
		background-color: transparent;
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-primary);
	}

	.btn--sm {
		padding: 4px 10px;
		font-size: 12px;
	}

	.btn-row {
		display: flex;
		gap: 8px;
	}

	/* ── Messages ── */
	.msg {
		padding: 8px 12px;
		border-radius: var(--radius-sm);
		font-size: 13px;
		margin-bottom: 12px;
	}

	.msg--success {
		background-color: var(--color-success-subtle);
		color: var(--color-success);
	}

	.msg--error {
		background-color: var(--color-danger-subtle);
		color: var(--color-danger);
	}

	/* ── TOTP setup ── */
	.totp-setup {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.totp-instruction {
		font-size: 13px;
		color: var(--color-text-secondary);
	}

	.totp-row {
		display: flex;
		gap: 24px;
		align-items: flex-start;
	}

	.totp-qr {
		flex-shrink: 0;
		padding: 12px;
		background-color: #fff;
		border-radius: var(--radius-md);
	}

	/* The SVG is injected, so the compiler cannot see it to scope these. It carries only a
	   viewBox, which is what lets it stay crisp at any size. Black on the white container
	   above in both themes: an inverted QR code does not reliably scan. */
	.totp-qr :global(svg) {
		display: block;
		width: 180px;
		height: 180px;
	}

	.totp-qr :global(svg rect) {
		fill: #000;
	}

	.totp-manual {
		display: flex;
		flex-direction: column;
		gap: 12px;
		flex: 1;
	}

	.totp-secret {
		padding: 8px 12px;
		border-radius: var(--radius-sm);
		background-color: var(--color-bg-tertiary);
		font-family: var(--font-mono, monospace);
		font-size: 13px;
		color: var(--color-text-primary);
		letter-spacing: 0.5px;
		word-break: break-all;
		user-select: all;
	}

	/* ── Passkeys ── */
	.passkey-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-bottom: 16px;
	}

	.passkey-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 10px 12px;
		border-radius: var(--radius-sm);
		background-color: var(--color-bg-secondary);
		border: 1px solid var(--color-border-secondary);
	}

	.passkey-info {
		display: flex;
		align-items: center;
		gap: 10px;
	}

	.passkey-item-icon {
		width: 16px;
		height: 16px;
		color: var(--color-text-tertiary);
		flex-shrink: 0;
	}

	.passkey-name {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-primary);
	}
	.passkey-date {
		font-size: 12px;
		color: var(--color-text-tertiary);
		margin-left: 8px;
	}

	.passkey-add {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	/* ── Account info ── */
	.account-info {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.account-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 8px 0;
		border-bottom: 1px solid var(--color-border-secondary);
	}

	.account-row:last-child {
		border-bottom: none;
	}
	.account-label {
		font-size: 13px;
		color: var(--color-text-secondary);
	}
	.account-value {
		font-size: 13px;
		font-weight: 500;
		color: var(--color-text-primary);
	}

	/* ── Confirm dialog ── */
	.confirm-overlay {
		position: fixed;
		inset: 0;
		z-index: 100;
		display: flex;
		align-items: center;
		justify-content: center;
		background-color: var(--color-bg-overlay);
	}

	.confirm-dialog {
		width: 100%;
		max-width: 360px;
		padding: 24px;
		border-radius: var(--radius-md);
		background-color: var(--color-bg-elevated);
		border: 1px solid var(--color-border-primary);
		box-shadow: var(--shadow-dropdown);
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.confirm-title {
		font-size: 15px;
		font-weight: 600;
		color: var(--color-text-primary);
	}
	.confirm-desc {
		font-size: 13px;
		color: var(--color-text-secondary);
		margin-bottom: 8px;
	}
	.confirm-btn {
		width: 100%;
	}

	.confirm-switch {
		background: none;
		border: none;
		color: var(--color-text-tertiary);
		font-size: 12px;
		cursor: pointer;
		padding: 4px 0;
		text-align: center;
	}
	.confirm-switch:hover {
		color: var(--color-accent);
	}

	.confirm-cancel {
		background: none;
		border: none;
		color: var(--color-text-tertiary);
		font-size: 13px;
		cursor: pointer;
		padding: 6px 0;
		text-align: center;
		margin-top: 4px;
	}
	.confirm-cancel:hover {
		color: var(--color-text-secondary);
	}

	/* ── Mobile ── */
	@media (max-width: 768px) {
		.settings-sidebar {
			display: none;
		}
		.settings-content {
			padding: 20px 16px;
		}
		.totp-row {
			flex-direction: column;
		}

		.field-grid {
			max-width: 100%;
		}
		.field input {
			min-height: var(--mobile-touch-target);
			font-size: 16px;
		}
		.btn {
			min-height: var(--mobile-touch-target);
			width: 100%;
		}
		.btn-row {
			flex-direction: column;
		}
		.card-actions {
			flex-direction: column;
		}
		.sidebar-item {
			min-height: var(--mobile-touch-target);
		}
	}
</style>
