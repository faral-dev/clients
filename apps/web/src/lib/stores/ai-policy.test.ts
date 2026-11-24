import { beforeEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ api }));
import {
	aiSettings,
	loadAISettings,
	saveAISettings,
	resetAISettings,
	aiControlState
} from './ai-policy';
const enabled = {
	available: true,
	organization_allowed: true,
	personal_enabled: true,
	enabled: true
};
beforeEach(() => {
	vi.clearAllMocks();
	resetAISettings();
});
it('starts closed and loads persisted settings', async () => {
	expect(get(aiSettings)).toBeNull();
	api.get.mockResolvedValue(enabled);
	await loadAISettings();
	expect(get(aiSettings)).toEqual(enabled);
	expect(api.get).toHaveBeenCalledWith('/agent/settings');
});
it('saves only the current user preference and exposes the organization lock', async () => {
	const disabled = { ...enabled, personal_enabled: false, enabled: false };
	api.put.mockResolvedValue(disabled);
	await saveAISettings(false);
	expect(api.put).toHaveBeenCalledWith('/agent/settings', { enabled: false });
	expect(get(aiSettings)).toEqual(disabled);
	expect(aiControlState({ ...enabled, organization_allowed: false, enabled: false })).toEqual({
		enabled: true,
		locked: true
	});
});
it('fails closed when policy cannot be loaded', async () => {
	api.get.mockResolvedValueOnce(enabled);
	await loadAISettings();
	api.get.mockRejectedValueOnce(new Error('offline'));
	await expect(loadAISettings()).rejects.toThrow();
	expect(get(aiSettings)).toBeNull();
});
it('does not restore a previous account response after sign-out', async () => {
	let finish!: (value: typeof enabled) => void;
	api.get.mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		})
	);
	const pending = loadAISettings();
	resetAISettings();
	finish(enabled);
	await pending;
	expect(get(aiSettings)).toBeNull();
});
it('ignores older refreshes after a preference was saved', async () => {
	let finish!: (value: typeof enabled) => void;
	api.get.mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		})
	);
	const pending = loadAISettings();
	const disabled = { ...enabled, personal_enabled: false, enabled: false };
	api.put.mockResolvedValue(disabled);
	await saveAISettings(false);
	finish(enabled);
	await pending;
	expect(get(aiSettings)).toEqual(disabled);
});

it('a focus refresh waits for a pending save instead of restoring the old preference', async () => {
	let finish!: (value: typeof enabled) => void;
	api.put.mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		})
	);
	const saving = saveAISettings(false);
	const refreshing = loadAISettings();
	const disabled = { ...enabled, personal_enabled: false, enabled: false };
	finish(disabled);
	await Promise.all([saving, refreshing]);
	expect(api.get).not.toHaveBeenCalled();
	expect(get(aiSettings)).toEqual(disabled);
});
