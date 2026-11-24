import { tick } from 'svelte';

// Helpers for the app's own dropdown (@faral/ui Select) in component tests. The control is a
// button with role="combobox"; its list exists only while it is open.

/** Every dropdown on the page. */
export const SELECT = 'button[role="combobox"]';

function control(selector: string): HTMLButtonElement {
	const el = document.querySelector<HTMLButtonElement>(selector);
	if (!el || el.getAttribute('role') !== 'combobox') throw new Error(`no dropdown at ${selector}`);
	return el;
}

/** The value that is chosen now. */
export const chosen = (selector: string): string => control(selector).dataset.value ?? '';

/** The values and names the dropdown offers. */
export async function choices(selector: string): Promise<{ value: string; label: string }[]> {
	const el = control(selector);
	el.click();
	await tick();
	const list = [
		...document.querySelectorAll<HTMLElement>(
			`#${el.getAttribute('aria-controls')} [role="option"]`
		)
	].map((o) => ({
		value: o.dataset.value ?? '',
		label: o.textContent?.trim() ?? ''
	}));
	el.click();
	await tick();
	return list;
}

/** Open the dropdown and click the option with this value, as a person does. */
export async function choose(selector: string, value: string): Promise<void> {
	const el = control(selector);
	el.click();
	await tick();
	const option = [
		...document.querySelectorAll<HTMLElement>(
			`#${el.getAttribute('aria-controls')} [role="option"]`
		)
	].find((o) => o.dataset.value === value);
	if (!option) throw new Error(`${selector} has no option "${value}"`);
	option.click();
	await tick();
}
