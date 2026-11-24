import { writable } from 'svelte/store';
import { api } from '$lib/api/client.js';
export interface AISettings {
	available: boolean;
	organization_allowed: boolean;
	personal_enabled: boolean;
	enabled: boolean;
}
export const aiSettings = writable<AISettings | null>(null);
let generation = 0;
let pendingWrite: Promise<AISettings> | null = null;
export function resetAISettings() {
	generation++;
	pendingWrite = null;
	aiSettings.set(null);
}
export async function loadAISettings() {
	if (pendingWrite) return pendingWrite;
	const request = ++generation;
	try {
		const settings = await api.get<AISettings>('/agent/settings');
		if (request === generation) aiSettings.set(settings);
		return settings;
	} catch (error) {
		if (request === generation) aiSettings.set(null);
		throw error;
	}
}
export async function saveAISettings(enabled: boolean) {
	const request = ++generation;
	const write = api.put<AISettings>('/agent/settings', { enabled });
	pendingWrite = write;
	try {
		const settings = await write;
		if (request === generation) aiSettings.set(settings);
		return settings;
	} finally {
		if (pendingWrite === write) pendingWrite = null;
	}
}
export function aiControlState(settings: AISettings) {
	return { enabled: settings.personal_enabled, locked: !settings.organization_allowed };
}
