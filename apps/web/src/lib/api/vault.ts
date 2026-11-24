import { api } from './client.js';

export interface VaultStatus {
	hasKey: boolean;
	fingerprint?: string;
	createdAt?: string;
}

export function getStatus(): Promise<VaultStatus> {
	return api.get<VaultStatus>('/vault/status');
}
