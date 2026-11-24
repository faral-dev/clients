import { api } from './client.js';
import type { User } from './types.js';

export function logout(): Promise<void> {
	return api.post<void>('/auth/logout');
}

export function getSession(): Promise<User> {
	return api.get<User>('/auth/session');
}

export function exchangeAuthCode(
	code: string
): Promise<{ session_token: string; expires_in: number }> {
	return api.post<{ session_token: string; expires_in: number }>('/auth/token-exchange', { code });
}
