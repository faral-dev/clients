import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Select from '@faral/ui/Select.svelte';
import Combobox from '@faral/ui/Combobox.svelte';

// The app's own dropdowns take the place of the browser's. A browser draws its own list and
// handles the keys itself; here the component does both, so both are held.

let component: ReturnType<typeof mount> | undefined;
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const fonts = [
	{ value: 'arial', label: 'Arial' },
	{ value: 'georgia', label: 'Georgia' },
	{ value: 'garamond', label: 'Garamond', disabled: true },
	{ value: 'gill', label: 'Gill Sans' },
	{ value: 'times', label: 'Times New Roman' }
];

function select(props: Record<string, unknown> = {}) {
	component = mount(Select, {
		target: document.body,
		props: { value: 'arial', options: fonts, ariaLabel: 'Font', ...props }
	});
	flushSync();
	return document.querySelector<HTMLButtonElement>('[role="combobox"]')!;
}
const listbox = () => document.querySelector<HTMLElement>('[role="listbox"]');
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
const activeLabel = () => document.querySelector('.option.active')?.textContent?.trim();

async function key(el: HTMLElement, name: string) {
	const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
	el.dispatchEvent(event);
	await tick();
	flushSync();
	return event;
}
async function click(el: HTMLElement) {
	el.click();
	await tick();
	flushSync();
}

it('shows the chosen option and opens a list of all of them', async () => {
	const control = select();
	expect(control.textContent?.trim()).toBe('Arial');
	expect(control.getAttribute('aria-label')).toBe('Font');
	expect(control.getAttribute('aria-expanded')).toBe('false');
	expect(listbox()).toBeNull();

	await click(control);
	expect(control.getAttribute('aria-expanded')).toBe('true');
	expect(control.getAttribute('aria-controls')).toBe(listbox()!.id);
	expect(options().map((o) => o.textContent?.trim())).toEqual(fonts.map((f) => f.label));
	expect(options().map((o) => o.getAttribute('aria-selected'))).toEqual([
		'true',
		'false',
		'false',
		'false',
		'false'
	]);
	// The list is the app's, not the browser's.
	expect(document.querySelector('select, datalist, option')).toBeNull();
});

it('a click on an option chooses it, reports it once and closes the list', async () => {
	const onchange = vi.fn();
	const control = select({ onchange });
	await click(control);
	await click(options()[1]);
	expect(onchange).toHaveBeenCalledExactlyOnceWith('georgia');
	expect(control.textContent?.trim()).toBe('Georgia');
	expect(listbox()).toBeNull();

	// The option that is already chosen is not a change.
	await click(control);
	await click(options()[1]);
	expect(onchange).toHaveBeenCalledTimes(1);
});

it('an option that is disabled cannot be chosen', async () => {
	const onchange = vi.fn();
	const control = select({ onchange });
	await click(control);
	expect(options()[2].getAttribute('aria-disabled')).toBe('true');
	await click(options()[2]);
	expect(onchange).not.toHaveBeenCalled();
	expect(control.textContent?.trim()).toBe('Arial');
});

it('the arrow keys move through the options and Enter chooses', async () => {
	const onchange = vi.fn();
	const control = select({ onchange });
	control.focus();
	await key(control, 'ArrowDown');
	expect(activeLabel()).toBe('Arial');
	expect(control.getAttribute('aria-activedescendant')).toBe(options()[0].id);

	await key(control, 'ArrowDown');
	expect(activeLabel()).toBe('Georgia');
	// The disabled option is passed over.
	await key(control, 'ArrowDown');
	expect(activeLabel()).toBe('Gill Sans');
	await key(control, 'End');
	expect(activeLabel()).toBe('Times New Roman');
	await key(control, 'ArrowDown');
	expect(activeLabel()).toBe('Times New Roman');
	await key(control, 'Home');
	expect(activeLabel()).toBe('Arial');
	await key(control, 'ArrowUp');
	expect(activeLabel()).toBe('Arial');

	await key(control, 'End');
	await key(control, 'Enter');
	expect(onchange).toHaveBeenCalledExactlyOnceWith('times');
	expect(listbox()).toBeNull();
	// The focus never left the control.
	expect(document.activeElement).toBe(control);
});

it('typed letters go to the option that starts with them', async () => {
	const control = select();
	await key(control, 'g');
	expect(activeLabel()).toBe('Georgia');
	// The same letter again: the next one that starts with it, not the disabled one.
	await key(control, 'g');
	expect(activeLabel()).toBe('Gill Sans');
	await key(control, 'g');
	expect(activeLabel()).toBe('Georgia');
});

it('typed words can hold a space', async () => {
	const onchange = vi.fn();
	const control = select({ onchange });
	for (const letter of 'gill s') await key(control, letter);
	expect(activeLabel()).toBe('Gill Sans');
	// The space was part of the name, not a choice.
	expect(onchange).not.toHaveBeenCalled();
});

it('Space chooses when nothing was typed', async () => {
	const onchange = vi.fn();
	const control = select({ onchange });
	await key(control, ' ');
	await key(control, 'ArrowDown');
	await key(control, ' ');
	expect(onchange).toHaveBeenCalledExactlyOnceWith('georgia');
});

it('Escape closes the list and nothing else', async () => {
	const onchange = vi.fn();
	const outer = vi.fn();
	document.body.addEventListener('keydown', outer);
	const control = select({ onchange });
	await click(control);
	await key(control, 'ArrowDown');
	const escape = await key(control, 'Escape');
	expect(listbox()).toBeNull();
	expect(onchange).not.toHaveBeenCalled();
	// A dialog around the control, or a page shortcut, must not act on this key.
	expect(escape.defaultPrevented).toBe(true);
	expect(outer).not.toHaveBeenCalled();

	// With the list closed, Escape is for whatever is around the control.
	const second = await key(control, 'Escape');
	expect(second.defaultPrevented).toBe(false);
	expect(outer).toHaveBeenCalledTimes(1);
	document.body.removeEventListener('keydown', outer);
});

it('the keys of the list do not reach the shortcuts of the page', async () => {
	const outer = vi.fn();
	document.body.addEventListener('keydown', outer);
	const control = select();
	for (const name of ['t', 'ArrowDown', 'Home', 'Enter']) await key(control, name);
	expect(outer).not.toHaveBeenCalled();
	// A shortcut with a modifier is not for the list.
	control.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
	expect(outer).toHaveBeenCalledTimes(1);
	document.body.removeEventListener('keydown', outer);
});

it('a press outside, Tab and a second click close the list without a change', async () => {
	const onchange = vi.fn();
	const control = select({ onchange });
	await click(control);
	document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
	flushSync();
	expect(listbox()).toBeNull();

	await click(control);
	// A press inside the list is not "outside".
	listbox()!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
	flushSync();
	expect(listbox()).not.toBeNull();
	const tab = await key(control, 'Tab');
	expect(tab.defaultPrevented).toBe(false);
	expect(listbox()).toBeNull();

	await click(control);
	await click(control);
	expect(listbox()).toBeNull();
	expect(onchange).not.toHaveBeenCalled();
});

it('does not open when it is disabled', async () => {
	const control = select({ disabled: true });
	expect(control.disabled).toBe(true);
	await key(control, 'ArrowDown');
	expect(listbox()).toBeNull();
});

it('shows the placeholder when the value is not one of the options', () => {
	expect(select({ value: 'comic', placeholder: 'Choose' }).textContent?.trim()).toBe('Choose');
});

it('shows the icon of an option apart from its name', async () => {
	const control = select({
		value: 'nl',
		options: [
			{ value: 'nl', label: 'Netherlands', icon: '🇳🇱' },
			{ value: 'be', label: 'Belgium', icon: '🇧🇪' }
		]
	});
	expect(control.querySelector('.icon')?.textContent).toBe('🇳🇱');
	// The name still starts with its first letter, so typing finds it.
	await key(control, 'b');
	expect(activeLabel()).toContain('Belgium');
});

it('leaves the focus where it is on a press, when asked to', () => {
	const press = () => {
		const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		document.querySelector('[role="combobox"]')!.dispatchEvent(event);
		return event.defaultPrevented;
	};
	select({ keepFocus: true });
	// A text editor keeps its selection: the format is applied to it.
	expect(press()).toBe(true);
	document.body.innerHTML = '';
	select();
	expect(press()).toBe(false);
});

it('a press in the list does not take the focus from the control', async () => {
	const control = select();
	await click(control);
	const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
	options()[1].dispatchEvent(event);
	expect(event.defaultPrevented).toBe(true);
});

// ---- Combobox: a text field with suggestions

const people = [
	{ value: 'anna@example.test', label: 'Anna de Vries', detail: 'anna@example.test' },
	{ value: 'bram@example.test', label: 'Bram Jansen', detail: 'bram@example.test' },
	{ value: 'anne@example.test', label: 'Anne Bakker', detail: 'anne@example.test' }
];

function combobox(props: Record<string, unknown> = {}) {
	component = mount(Combobox, {
		target: document.body,
		props: { suggestions: people, placeholder: 'Name', ...props }
	});
	flushSync();
	return document.querySelector<HTMLInputElement>('input')!;
}
async function type(input: HTMLInputElement, text: string) {
	input.value = text;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	flushSync();
}

it('suggests the entries that hold the typed text, by name or by address', async () => {
	const input = combobox();
	expect(input.getAttribute('placeholder')).toBe('Name');
	expect(input.getAttribute('aria-expanded')).toBe('false');
	expect(listbox()).toBeNull();

	await type(input, 'ann');
	expect(input.getAttribute('aria-expanded')).toBe('true');
	expect(options().map((o) => o.querySelector('.label')?.textContent)).toEqual([
		'Anna de Vries',
		'Anne Bakker'
	]);
	await type(input, 'BRAM@');
	expect(options().map((o) => o.querySelector('.detail')?.textContent)).toEqual([
		'bram@example.test'
	]);
	await type(input, 'nobody');
	expect(listbox()).toBeNull();
	expect(document.querySelector('datalist')).toBeNull();
});

it('a suggestion fills the field, by key or by click', async () => {
	const input = combobox();
	await type(input, 'ann');
	await key(input, 'ArrowDown');
	await key(input, 'ArrowDown');
	expect(input.getAttribute('aria-activedescendant')).toBe(options()[1].id);
	await key(input, 'Enter');
	expect(input.value).toBe('anne@example.test');
	expect(listbox()).toBeNull();

	await type(input, 'bram');
	await click(options()[0]);
	expect(input.value).toBe('bram@example.test');
	// The field holds the one match: there is nothing more to suggest.
	await click(input);
	expect(listbox()).toBeNull();
});

it('Enter without a highlighted suggestion is for the form', async () => {
	const onenter = vi.fn();
	const input = combobox({ onenter });
	await type(input, 'ann');
	await key(input, 'Enter');
	expect(onenter).toHaveBeenCalledTimes(1);
	expect(input.value).toBe('ann');
	expect(listbox()).toBeNull();
});

it('Escape closes the suggestions first, and the dialog only after that', async () => {
	const outer = vi.fn();
	document.body.addEventListener('keydown', outer);
	const input = combobox();
	await type(input, 'ann');
	const first = await key(input, 'Escape');
	expect(listbox()).toBeNull();
	expect(first.defaultPrevented).toBe(true);
	expect(outer).not.toHaveBeenCalled();
	await key(input, 'Escape');
	expect(outer).toHaveBeenCalledTimes(1);
	document.body.removeEventListener('keydown', outer);
});

it('the arrow keys open the full list in an empty field and go around', async () => {
	const input = combobox();
	await key(input, 'ArrowUp');
	expect(options()).toHaveLength(3);
	expect(input.getAttribute('aria-activedescendant')).toBe(options()[2].id);
	await key(input, 'ArrowDown');
	expect(input.getAttribute('aria-activedescendant')).toBe(options()[0].id);
});
