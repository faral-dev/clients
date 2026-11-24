import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { existsSync } from 'node:fs';
import path from 'node:path';

// The app rail shows one brand mark for each app, as an image from /app-icons. The marks are
// the supplied files and keep their own colours, so the button carries the name.
const h = vi.hoisted(() => ({ organization: true, goto: vi.fn(), info: vi.fn(), feedback: '' }));
vi.mock('$app/navigation', () => ({ goto: h.goto }));
vi.mock('$lib/stores/auth.svelte.js', () => ({
	auth: {
		get isOrganization() {
			return h.organization;
		}
	}
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { info: h.info } }));
vi.mock('$lib/config.js', () => ({
	get FEEDBACK_URL() {
		return h.feedback;
	}
}));
import AppRail from './AppRail.svelte';

let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
	vi.clearAllMocks();
	h.organization = true;
	h.feedback = '';
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

function appButtons() {
	return [...document.querySelectorAll<HTMLButtonElement>('nav button')].filter((b) =>
		b.querySelector('img')
	);
}

it('shows the supplied mark of each app, and names the button', () => {
	component = mount(AppRail, { target: document.body, props: { activeApp: 'mail' } });
	const buttons = appButtons();
	expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
		'Mail',
		'Calendar',
		'Chat',
		'Contacts',
		'Drive',
		'Docs'
	]);
	const sources = buttons.map((b) => b.querySelector('img')!.getAttribute('src'));
	expect(sources).toEqual([
		'/app-icons/faral-mail.svg',
		'/app-icons/faral-calendar.svg',
		'/app-icons/faral-meet.svg',
		'/app-icons/faral-contacts.svg',
		'/app-icons/faral-drive.svg',
		'/app-icons/faral-docs.svg'
	]);
	// Every mark the rail names is a file the app serves.
	for (const src of sources) {
		expect(existsSync(path.resolve(import.meta.dirname, '../../../static' + src)), src!).toBe(true);
	}
	// The image is decorative: the name is on the button, not read twice.
	for (const b of buttons) expect(b.querySelector('img')!.getAttribute('alt')).toBe('');
});

it('leaves Chat out for an account with no organization', () => {
	h.organization = false;
	component = mount(AppRail, { target: document.body });
	expect(appButtons().map((b) => b.getAttribute('aria-label'))).toEqual([
		'Mail',
		'Calendar',
		'Contacts',
		'Drive',
		'Docs'
	]);
});

it('opens another app, and does nothing for the app that is open', async () => {
	component = mount(AppRail, { target: document.body, props: { activeApp: 'mail' } });
	const [mail, calendar] = appButtons();
	mail.click();
	await tick();
	expect(h.goto).not.toHaveBeenCalled();
	calendar.click();
	await tick();
	expect(h.goto).toHaveBeenCalledWith('/calendar');
});

it('shows the feedback button only when the deployment names a feedback page, and opens it in a new tab without access to this window', () => {
	component = mount(AppRail, { target: document.body });
	expect(document.querySelector('button[aria-label="Send feedback"]')).toBeNull();
	unmount(component);
	h.feedback = 'https://feedback.example.test/form';
	const open = vi.spyOn(window, 'open').mockReturnValue(null);
	component = mount(AppRail, { target: document.body });
	document.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]')!.click();
	expect(open).toHaveBeenCalledWith(
		'https://feedback.example.test/form',
		'_blank',
		'noopener,noreferrer'
	);
	open.mockRestore();
});
