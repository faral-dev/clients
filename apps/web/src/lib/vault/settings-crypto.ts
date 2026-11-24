/**
 * Encrypt/decrypt mail rules and signatures using AES-256-GCM content keys.
 * Follows the same pattern as contact-crypto.ts.
 */

import { vault } from '$lib/vault/vault.svelte.js';
import { encryptContent, decryptContent } from '$lib/kms/content-crypto.js';
import { auth } from '$lib/stores/auth.svelte.js';
import type { RuleDefinition } from '$lib/api/rules.js';
import type { SignatureContent } from '$lib/api/signatures.js';

function rulesKeyRef(): string {
	return `rules:${auth.user?.email}`;
}

function signaturesKeyRef(): string {
	return `signatures:${auth.user?.email}`;
}

// --- Rules ---

export async function encryptRule(def: RuleDefinition): Promise<string> {
	await vault.ensureContentKey();
	const plaintext = JSON.stringify(def);
	return encryptContent(rulesKeyRef(), 'rule', plaintext);
}

export async function decryptRule(encrypted: string): Promise<RuleDefinition> {
	await vault.ensureContentKey();
	const plaintext = await decryptContent(rulesKeyRef(), encrypted);
	return JSON.parse(plaintext);
}

// --- Blocked senders ---
// They share the rules key: both feed the same Sieve script.

export async function encryptBlockedSender(address: string): Promise<string> {
	await vault.ensureContentKey();
	return encryptContent(rulesKeyRef(), 'rule', JSON.stringify({ address }));
}

export async function decryptBlockedSender(encrypted: string): Promise<string> {
	await vault.ensureContentKey();
	const { address } = JSON.parse(await decryptContent(rulesKeyRef(), encrypted)) as {
		address?: unknown;
	};
	if (typeof address !== 'string') throw new Error('Unreadable blocked sender');
	return address;
}

// --- Signatures ---

export async function encryptSignature(sig: SignatureContent): Promise<string> {
	await vault.ensureContentKey();
	const plaintext = JSON.stringify(sig);
	return encryptContent(signaturesKeyRef(), 'signature', plaintext);
}

export async function decryptSignature(encrypted: string): Promise<SignatureContent> {
	await vault.ensureContentKey();
	const plaintext = await decryptContent(signaturesKeyRef(), encrypted);
	return JSON.parse(plaintext);
}
