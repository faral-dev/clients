import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import { JSDOM } from 'jsdom';
const testStorage = new JSDOM('', { url: 'https://app.faral.test' }).window.localStorage;
Object.defineProperty(window, 'localStorage', { configurable: true, value: testStorage });
import InputDialog from '@faral/ui/InputDialog.svelte';
import MnemonicReveal from '@faral/ui/MnemonicReveal.svelte';
import RichMessage from '@faral/i18n/RichMessage.svelte';
import LanguageSetting from '@faral/i18n/LanguageSetting.svelte';
import {
	getLocale,
	setLocale,
	startLanguage,
	storageKey,
	translate,
	translateHtml,
	formatMessage,
	persistenceFailed
} from '@faral/i18n';
import { get } from 'svelte/store';

let cleanup: (() => void) | undefined;
const mounted: ReturnType<typeof mount>[] = [];
beforeEach(() => {
	window.localStorage.clear();
	Object.defineProperty(navigator, 'language', { configurable: true, value: 'nl-NL' });
	Object.defineProperty(navigator, 'languages', { configurable: true, value: ['nl-NL', 'nl'] });
	cleanup = startLanguage();
	HTMLDialogElement.prototype.showModal = function () {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function () {
		this.open = false;
	};
});
afterEach(async () => {
	for (const component of mounted.splice(0)) await unmount(component);
	cleanup?.();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});
describe('explicit language preference', () => {
	it('starts in English on a Dutch device and rejects an unsupported saved choice', () => {
		expect(getLocale()).toBe('en');
		expect(document.documentElement.lang).toBe('en');
		window.localStorage.setItem(storageKey, 'system');
		cleanup?.();
		cleanup = startLanguage();
		expect(getLocale()).toBe('en');
	});
	it('persists an explicit selection and restores it on startup', async () => {
		mounted.push(mount(LanguageSetting, { target: document.body }));
		(document.querySelector('summary') as HTMLElement).click();
		await tick();
		(document.querySelector('button[lang="nl-NL"]') as HTMLButtonElement).click();
		await tick();
		expect(window.localStorage.getItem(storageKey)).toBe('nl-NL');
		expect(document.documentElement.lang).toBe('nl-NL');
		cleanup?.();
		cleanup = startLanguage();
		expect(getLocale()).toBe('nl-NL');
		expect(document.querySelector('.language-label')!.textContent).toContain('Taal');
	});
	it('switches an open dialog without losing typed content', async () => {
		mounted.push(
			mount(InputDialog, {
				target: document.body,
				props: { title: 'Test', label: 'Draft', onconfirm: vi.fn() }
			})
		);
		await tick();
		const input = document.querySelector('input')!;
		input.value = 'Unsent draft';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		setLocale('de-DE');
		await tick();
		expect(document.querySelector('input')).toBe(input);
		expect(input.value).toBe('Unsent draft');
		expect(document.querySelector('button.cancel')!.textContent).toBe('Abbrechen');
	});
	it('keeps a session choice when persistent storage fails', () => {
		vi.spyOn(Object.getPrototypeOf(testStorage), 'setItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		setLocale('fr-FR');
		expect(getLocale()).toBe('fr-FR');
		expect(get(persistenceFailed)).toBe(true);
	});
	it('updates other windows sharing storage', () => {
		const event = new Event('storage');
		Object.assign(event, { key: storageKey, newValue: 'pt-PT', storageArea: window.localStorage });
		window.dispatchEvent(event);
		expect(getLocale()).toBe('pt-PT');
		expect(document.documentElement.lang).toBe('pt-PT');
	});
	it('updates recovery defaults without translating the recovery phrase or overriding caller text', async () => {
		const phrase =
			'abandon ability able about above absent absorb abstract absurd abuse access accident';
		mounted.push(
			mount(MnemonicReveal, {
				target: document.body,
				props: { phrase, title: 'My recovery', onContinue: vi.fn() }
			})
		);
		await tick();
		const english = document.body.textContent;
		setLocale('nl-NL');
		await tick();
		expect(document.body.textContent).toContain('My recovery');
		for (const word of phrase.split(' ')) expect(document.body.textContent).toContain(word);
		expect(document.body.textContent).not.toBe(english);
	});
	it('retains emphasis in translated security explanations without injecting HTML', async () => {
		mounted.push(
			mount(RichMessage, { target: document.body, props: { id: 'rich.be199c6c1387ee85fb51.0' } })
		);
		await tick();
		const english = document.body.textContent;
		expect(document.querySelectorAll('strong')).toHaveLength(1);
		setLocale('de-DE');
		await tick();
		expect(document.querySelectorAll('strong')).toHaveLength(1);
		expect(document.body.textContent).not.toBe(english);
		expect(document.querySelector('script,iframe,img')).toBeNull();
	});
	it('handles plural messages and treats interpolation as data', () => {
		setLocale('en');
		expect(translate('date.hoursAgo', { count: 1 })).toBe('1 hour ago');
		expect(translate('date.hoursAgo', { count: 2 })).toBe('2 hours ago');
		const title = '<img src=x onerror=alert(1)>{nested}';
		expect(translate('docs.delete.message', { title })).toContain(title);
		setLocale('nl-NL');
		expect(translate('date.yesterday')).toBe('Gisteren');
	});
});

it('escapes notification parameters while preserving the reviewed link structure', () => {
	const sender = '<img src=x onerror=alert(1)>{sender}';
	const url = 'https://faral.test/portal?q=" onmouseover="alert(1)&x=1';
	for (const language of ['en', 'nl-NL', 'de-DE', 'fr-FR', 'es-ES', 'pt-PT'] as const) {
		setLocale(language);
		for (const id of ['html.portalNew', 'html.portalUpdate'] as const) {
			const template = document.createElement('template');
			template.innerHTML = translateHtml(id, { sender, url, date: '2026-11-21' });
			expect(template.content.querySelector('strong')?.textContent).toBe(sender);
			expect(template.content.querySelector('a')?.getAttribute('href')).toBe(url);
			expect(template.content.querySelector('img,script,[onmouseover]')).toBeNull();
		}
	}
});
it('uses locale plural rules for zero, one and two members', () => {
	for (const [language, expected] of [
		['en', ['0 members', '1 member', '2 members']],
		['nl-NL', ['0 leden', '1 lid', '2 leden']],
		['fr-FR', ['0 membre', '1 membre', '2 membres']]
	] as const) {
		for (const count of [0, 1, 2])
			expect(formatMessage(language, 'count.members', { count })).toBe(expected[count]);
	}
});

it('supports keyboard selection, restores focus and dismisses outside the picker', async () => {
	mounted.push(mount(LanguageSetting, { target: document.body }));
	const trigger = document.querySelector('summary')!;
	const control = document.querySelector('details')!;
	trigger.focus();
	trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
	await tick();
	await tick();
	expect(control.open).toBe(true);
	expect(document.activeElement).toBe(document.querySelector('button[lang="en"]'));
	document.activeElement!.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })
	);
	await tick();
	await tick();
	expect(document.activeElement).toBe(document.querySelector('button[lang="pt-PT"]'));
	(document.activeElement as HTMLButtonElement).click();
	await tick();
	expect(getLocale()).toBe('pt-PT');
	expect(control.open).toBe(false);
	expect(document.activeElement).toBe(trigger);
	trigger.click();
	await tick();
	trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	await tick();
	expect(control.open).toBe(false);
	trigger.click();
	await tick();
	document.body.click();
	await tick();
	expect(control.open).toBe(false);
});
it('keeps the picker open during the pointer focus transfer before a language click', async () => {
	mounted.push(mount(LanguageSetting, { target: document.body }));
	const trigger = document.querySelector('summary')!;
	const control = document.querySelector('details')!;
	trigger.click();
	await tick();
	const option = document.querySelector('button[lang="fr-FR"]') as HTMLButtonElement;
	// Chrome dispatches focusout before the new activeElement is visible to a microtask.
	trigger.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: option }));
	await Promise.resolve();
	await tick();
	expect(control.open).toBe(true);
	option.click();
	await tick();
	expect(getLocale()).toBe('fr-FR');
	expect(control.open).toBe(false);
});
