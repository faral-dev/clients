import { translate as faralTranslate } from '@faral/i18n';
import { authFetch } from '$lib/api/client.js';

export interface RuleCondition {
	field: 'from' | 'to' | 'subject' | 'list-id' | 'spam-score' | 'cc';
	operator: 'is' | 'contains' | 'starts-with' | 'ends-with' | 'matches';
	value: string;
}

export interface RuleAction {
	type: 'move' | 'mark-read' | 'forward' | 'delete' | 'keep';
	value: string;
}

export interface RuleDefinition {
	name: string;
	enabled: boolean;
	logic: 'and' | 'or';
	conditions: RuleCondition[];
	actions: RuleAction[];
}

export interface Rule {
	id: string;
	name: string;
	priority: number;
	enabled: boolean;
	encryptedData: string;
	createdAt: string;
	updatedAt: string;
}

export async function listRules(): Promise<Rule[]> {
	const resp = await authFetch('/api/rules');
	if (!resp.ok) throw new Error('Failed to list rules');
	return resp.json();
}

export async function createRule(
	name: string,
	priority: number,
	encryptedData: string
): Promise<Rule> {
	const resp = await authFetch('/api/rules', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ name, priority, encryptedData })
	});
	if (!resp.ok) throw new Error('Failed to create rule');
	return resp.json();
}

export async function updateRule(
	id: string,
	name: string,
	priority: number,
	enabled: boolean,
	encryptedData: string
): Promise<void> {
	const resp = await authFetch(`/api/rules/${encodeURIComponent(id)}`, {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ name, priority, enabled, encryptedData })
	});
	if (!resp.ok) throw new Error('Failed to update rule');
}

export async function deleteRule(id: string): Promise<void> {
	const resp = await authFetch(`/api/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
	if (!resp.ok) throw new Error('Failed to delete rule');
}

export async function reorderRules(ids: string[]): Promise<void> {
	const resp = await authFetch('/api/rules/reorder', {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ ids })
	});
	if (!resp.ok) throw new Error('Failed to reorder rules');
}

/** Compiles the rules, the blocked senders and the custom Sieve into one script and makes it the
 *  active script. Every deploy replaces the whole script, so always pass all three. */
export async function compileAndPush(
	rules: RuleDefinition[],
	customSieve: string,
	blockedSenders: string[] = []
): Promise<string> {
	const resp = await authFetch('/api/rules/compile', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ rules, customSieve, blockedSenders })
	});
	if (!resp.ok) {
		const data = await resp
			.json()
			.catch(() => ({ error: faralTranslate('helper.458d930b7fd74ef2') }));
		throw new Error(data.error || 'Failed to compile');
	}
	const data = await resp.json();
	return data.script;
}

export async function getActiveSieve(): Promise<{ name: string; script: string }> {
	const resp = await authFetch('/api/rules/sieve/active');
	if (!resp.ok) return { name: '', script: '' };
	return resp.json();
}

export async function getCustomSieve(): Promise<string> {
	const resp = await authFetch('/api/rules/sieve');
	if (!resp.ok) return '';
	const data = await resp.json();
	return data.encryptedScript || '';
}

export async function saveCustomSieve(encryptedScript: string): Promise<void> {
	const resp = await authFetch('/api/rules/sieve', {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ encryptedScript })
	});
	if (!resp.ok) throw new Error('Failed to save custom Sieve');
}

// --- Blocked senders ---

/**
 * One blocked address, stored in encryptedData. The server still reads the address: the
 * browser sends every rule and every blocked address readable when the filter is made
 * (`compileAndPush`), because the mail server runs the filter when mail arrives.
 */
export interface BlockedSender {
	id: string;
	encryptedData: string;
	createdAt: string;
}

export async function listBlockedSenders(): Promise<BlockedSender[]> {
	const resp = await authFetch('/api/rules/blocked-senders');
	if (!resp.ok) throw new Error('Failed to list blocked senders');
	return resp.json();
}

export async function createBlockedSender(encryptedData: string): Promise<BlockedSender> {
	const resp = await authFetch('/api/rules/blocked-senders', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ encryptedData })
	});
	if (resp.status === 409) throw new Error('You have blocked the maximum number of senders');
	if (!resp.ok) throw new Error('Failed to block sender');
	return resp.json();
}

export async function deleteBlockedSender(id: string): Promise<void> {
	const resp = await authFetch(`/api/rules/blocked-senders/${encodeURIComponent(id)}`, {
		method: 'DELETE'
	});
	if (!resp.ok) throw new Error('Failed to unblock sender');
}
