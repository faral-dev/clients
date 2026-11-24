/**
 * The style attributes of the editor's own extensions, checked before they reach the page.
 *
 * Colour, font, alignment and highlight come from extensions of the editor library. Each
 * joins the stored value into a `style` attribute as it is, and a person with edit rights
 * can store any text there (see `css-value.ts`). `checkedStyles` wraps such an extension:
 * a value that is not one plain CSS value is rendered as if it was not set. The stored
 * document is not changed.
 */

import type { AnyExtension, Attribute } from '@tiptap/core';
import { cssValue } from '$lib/utils/css-value.js';

const ALIGNMENTS = new Set(['left', 'right', 'center', 'justify', 'start', 'end']);

function checked(name: string, value: unknown): string | null {
	if (value === null || value === undefined) return null;
	const safe = cssValue(value);
	if (safe === null) return null;
	return name === 'textAlign' && !ALIGNMENTS.has(safe.toLowerCase()) ? null : safe;
}

type Attributes = Record<string, Partial<Attribute>>;

function wrap(attributes: Attributes): Attributes {
	return Object.fromEntries(
		Object.entries(attributes).map(([name, definition]) => {
			const render = definition.renderHTML;
			if (!render) return [name, definition];
			return [
				name,
				{
					...definition,
					renderHTML: (attrs: Record<string, unknown>) =>
						render({ ...attrs, [name]: checked(name, attrs[name]) }) ?? {}
				}
			];
		})
	);
}

type Parent<R> = { parent?: () => R };
type Group = { types: string[]; attributes: Attributes };

export function checkedStyles<T extends AnyExtension>(extension: T): T {
	return (extension as AnyExtension).extend({
		addAttributes(this: Parent<Attributes>) {
			return wrap(this.parent?.() ?? {});
		},
		addGlobalAttributes(this: Parent<Group[]>) {
			return (this.parent?.() ?? []).map((group) => ({
				...group,
				attributes: wrap(group.attributes)
			}));
		}
	} as never) as T;
}
