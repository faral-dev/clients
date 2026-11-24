import { afterEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { setLocale } from '@faral/i18n';
import AISetting from '@faral/ui/AISetting.svelte';
let component: ReturnType<typeof mount>;
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
	setLocale('en');
});
const input = () => document.querySelector('input')!;
it('persists a personal opt-out and uses translated labels', async () => {
	setLocale('nl-NL');
	const save = vi.fn().mockResolvedValue({ enabled: false });
	component = mount(AISetting, {
		target: document.body,
		props: { load: async () => ({ enabled: true }), save }
	});
	await vi.waitFor(() => expect(input().disabled).toBe(false));
	expect(document.body.textContent).toContain('AI gebruiken voor mijn account');
	input().click();
	await vi.waitFor(() => expect(save).toHaveBeenCalledWith(false));
	await vi.waitFor(() => expect(input().checked).toBe(false));
});
it('locks an enabled personal preference when the organization disables AI', async () => {
	const save = vi.fn();
	component = mount(AISetting, {
		target: document.body,
		props: { load: async () => ({ enabled: true, locked: true }), save }
	});
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('AI is disabled by your organization.')
	);
	expect(input().disabled).toBe(true);
	expect(input().checked).toBe(false);
	input().click();
	expect(save).not.toHaveBeenCalled();
});
it('shows an organization control and preserves saved state after a failed update', async () => {
	const save = vi.fn().mockRejectedValue(new Error('offline'));
	component = mount(AISetting, {
		target: document.body,
		props: { organization: true, load: async () => ({ enabled: true }), save }
	});
	await vi.waitFor(() => expect(input().disabled).toBe(false));
	expect(document.body.textContent).toContain('Allow AI for this organization');
	input().click();
	await vi.waitFor(() => expect(document.querySelector('[role=alert]')).not.toBeNull());
	expect(input().checked).toBe(true);
});
it('retries a failed load without enabling an unknown policy', async () => {
	const load = vi
		.fn()
		.mockRejectedValueOnce(new Error('offline'))
		.mockResolvedValue({ enabled: false });
	component = mount(AISetting, { target: document.body, props: { load, save: vi.fn() } });
	await vi.waitFor(() => expect(document.querySelector('button')).not.toBeNull());
	expect(input().disabled).toBe(true);
	document.querySelector('button')!.click();
	await vi.waitFor(() => expect(input().disabled).toBe(false));
	expect(input().checked).toBe(false);
});
