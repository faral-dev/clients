import { api, authPost } from './client.js';

export interface SRPInitResponse {
	session_id: string;
	salt: string; // base64 SRP salt
	B: string; // base64 server public ephemeral
	encryption_salt: string; // base64 encryption salt
	key_params?: {
		time: number;
		mem: number;
		parallelism: number;
	};
}

export interface SRPVerifyResponse {
	M2: string; // base64 server proof
	redirect_to?: string; // Hydra redirect URL — present only when MFA is NOT required
	// Present only when MFA is NOT required; otherwise the MFA verify step returns them.
	encrypted_private_key?: string; // base64 — encrypted master key
	key_iv?: string; // base64 — IV for decryption
	vault_token?: string; // one-time token for vault-store endpoint
	app_login?: boolean; // a third-party application sign-in: no key material or vault token
	mfa_required?: boolean;
	mfa_methods?: string[]; // "totp", "passkey"
	mfa_token?: string; // present only when mfa_required — Bearer for /auth/mfa/login/*
}

export interface MFAVerifyResponse {
	status: string;
	redirect_to?: string; // Hydra redirect URL — set on success of TOTP verify or passkey finish
	// The key material SRP verify held back until the second factor was proven.
	encrypted_private_key?: string;
	key_iv?: string;
	vault_token?: string;
	app_login?: boolean; // a third-party application sign-in: no key material or vault token
}

export function srpInit(
	email: string,
	A: string,
	loginChallenge: string
): Promise<SRPInitResponse> {
	return api.post<SRPInitResponse>('/auth/srp/init', {
		email,
		A,
		login_challenge: loginChallenge
	});
}

export function srpVerify(sessionId: string, M1: string): Promise<SRPVerifyResponse> {
	return api.post<SRPVerifyResponse>('/auth/srp/verify', {
		session_id: sessionId,
		M1
	});
}

export function mfaLoginTOTPVerify(mfaToken: string, code: string): Promise<MFAVerifyResponse> {
	return authPost<MFAVerifyResponse>('/auth/mfa/login/totp/verify', mfaToken, { code });
}

export function mfaLoginPasskeyBegin(mfaToken: string): Promise<{ publicKey: any }> {
	return authPost<{ publicKey: any }>('/auth/mfa/login/passkey/begin', mfaToken);
}

export function mfaLoginPasskeyFinish(
	mfaToken: string,
	assertion: unknown
): Promise<MFAVerifyResponse> {
	return authPost<MFAVerifyResponse>('/auth/mfa/login/passkey/finish', mfaToken, assertion);
}

export interface SRPRegisterRequest {
	name: string;
	email?: string; // omitted when invite_token is present — backend forces invite email
	srp_salt: string;
	srp_verifier: string;
	encryption_salt: string;
	encrypted_private_key: string;
	key_iv: string;
	key_params: { time: number; mem: number; parallelism: number };
	public_key_armor: string;
	pgp_fingerprint: string;
	wkd_hash: string;
	encrypted_mail_key?: string;
	mail_public_key?: string;
	encrypted_content_key?: string;
	content_public_key?: string;
	recovery_blob?: string;
	recovery_salt?: string;
	recovery_params?: { time: number; mem: number; parallelism: number };
	invite_token?: string;
	// Org key hierarchy (Family/Business). Owner onboarding sends all three; a member sends
	// only org_encrypted_private_key. Ignored by the backend for personal signups.
	org_public_key?: string;
	encrypted_org_admin_key?: string;
	/** Which of the owner's keys that copy is encrypted to: always the Content key. */
	org_admin_key_wrapping?: 'content';
	org_encrypted_private_key?: string;
	// Key certification: the account's Master public key and its signed statements about the
	// keys it registers, so it is verifiable before its first sign-in.
	master_public_key?: string;
	key_certifications?: { purpose: string; ref: string; certification: string }[];
}

export function srpRegister(req: SRPRegisterRequest): Promise<{ ok: string }> {
	return api.post<{ ok: string }>('/auth/srp/register', req);
}

export interface PublicInvite {
	tenant_name: string;
	tenant_type: string;
	role: string;
	email: string;
	inviter_name: string;
	expires_at: string;
	// Org public key (Family/Business). Empty for an owner invite (owner generates it) or
	// personal tenants. A joining member wraps their Master key to this.
	org_public_key?: string;
	/** The organization the invite is for. Certifications of its key name this id. */
	org_id?: string;
	/** Administrators' certifications of `org_public_key`, checked before anything is encrypted to it. */
	org_key_certifications?: {
		certified_by: string;
		master_public_key: string;
		certification: string;
	}[];
}

export function getInvite(token: string): Promise<PublicInvite> {
	return api.get<PublicInvite>(`/invite/${encodeURIComponent(token)}`);
}
