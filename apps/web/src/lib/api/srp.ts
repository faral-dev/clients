import { api } from './client.js';

// Sign-in and registration live in the login app; the mail app only changes the password.

export interface ChangePasswordRequest {
	current_verifier: string;
	srp_verifier: string;
	srp_salt: string;
	encryption_salt: string;
	encrypted_private_key: string;
	key_iv: string;
	key_params: { time: number; mem: number; parallelism: number };
}

export interface SRPCredentialsResponse {
	srp_salt: string;
	encryption_salt: string;
	key_params: { time: number; mem: number; parallelism: number };
}

export function getCredentials(): Promise<SRPCredentialsResponse> {
	return api.get<SRPCredentialsResponse>('/kms/auth/credentials');
}

export function changePassword(req: ChangePasswordRequest): Promise<{ status: string }> {
	return api.put<{ status: string }>('/auth/password', req);
}
