// Places a menu under (or above) the control that opened it, and keeps it there.
//
// The menu goes into the browser's top layer (the Popover API) when the browser has one, so a
// scroll container or a modal <dialog> around the control cannot clip it. It is positioned
// against the viewport in both cases.

const GAP = 8;
const MIN_WIDTH = 200;
const MARGIN = 8;
const MAX_HEIGHT = 320;

export function place(anchor: HTMLElement, menu: HTMLElement): void {
	const rect = anchor.getBoundingClientRect();
	const below = window.innerHeight - rect.bottom - GAP - MARGIN;
	const above = rect.top - GAP - MARGIN;
	const up = below < Math.min(menu.scrollHeight, 200) && above > below;
	const style = menu.style;
	style.minWidth = `${Math.min(Math.max(rect.width, MIN_WIDTH), window.innerWidth - 2 * MARGIN)}px`;
	style.maxHeight = `${Math.max(120, Math.min(MAX_HEIGHT, up ? above : below))}px`;
	style.top = up ? 'auto' : `${rect.bottom + GAP}px`;
	style.bottom = up ? `${window.innerHeight - rect.top + GAP}px` : 'auto';
	const left = Math.min(rect.left, window.innerWidth - menu.offsetWidth - MARGIN);
	style.left = `${Math.max(MARGIN, left)}px`;
}

/** Svelte action for the menu element. The parameter is the control it belongs to. */
export function floating(menu: HTMLElement, anchor: HTMLElement) {
	try {
		menu.showPopover?.();
	} catch {
		// No top layer here: the menu stays a fixed element in the page.
	}
	const update = (event?: Event) => {
		// The menu's own scrolling does not move it.
		if (event?.target instanceof Node && menu.contains(event.target)) return;
		place(anchor, menu);
	};
	update();
	window.addEventListener('resize', update);
	window.addEventListener('scroll', update, true);
	return {
		destroy() {
			window.removeEventListener('resize', update);
			window.removeEventListener('scroll', update, true);
		}
	};
}

/**
 * Svelte action: a keydown listener on the element itself. Svelte runs an `onkeydown` attribute
 * from one listener higher in the page, so its stopPropagation() comes too late for a listener
 * between the element and that point. This one runs first.
 */
export function keys(node: HTMLElement, handler: (event: KeyboardEvent) => void) {
	node.addEventListener('keydown', handler);
	return {
		destroy() {
			node.removeEventListener('keydown', handler);
		}
	};
}
