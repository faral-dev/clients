/**
 * The mail section of the settings page: the signature templates, the signature content that
 * gets saved, and the filter rule built from the rule form.
 */
import type { RuleAction, RuleCondition, RuleDefinition } from '$lib/api/rules.js';
import type { SignatureContent } from '$lib/api/signatures.js';

export interface SigTemplate {
	id: string;
	label: string;
	preview: string;
	render: (d: Record<string, string>) => string;
}

/** Escapes text for HTML content and for a double-quoted attribute. */
function esc(s: string): string {
	return s
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/**
 * The signature templates. Each renders the fields `name`, `title`, `company`, `phone` and
 * `website` into HTML, escaping every value, and leaves out the lines for empty fields.
 */
export const signatureTemplates: SigTemplate[] = [
	{
		id: 'minimal',
		label: 'Minimal',
		preview: 'Clean text-only signature',
		render: (d) =>
			`<p style="margin:0;font-size:14px;font-weight:600;">${esc(d.name)}</p>` +
			(d.title ? `<p style="margin:2px 0 0;font-size:13px;">${esc(d.title)}</p>` : '')
	},
	{
		id: 'professional',
		label: 'Professional',
		preview: 'Structured with divider line',
		render: (d) =>
			`<table cellpadding="0" cellspacing="0" style="font-family:inherit;font-size:13px;"><tr><td style="padding-right:16px;border-right:2px solid #4A7BF7;">` +
			`<p style="margin:0;font-size:15px;font-weight:600;">${esc(d.name)}</p>` +
			(d.title ? `<p style="margin:2px 0 0;">${esc(d.title)}</p>` : '') +
			(d.company ? `<p style="margin:1px 0 0;font-weight:500;">${esc(d.company)}</p>` : '') +
			`</td><td style="padding-left:16px;">` +
			(d.phone ? `<p style="margin:0;">${esc(d.phone)}</p>` : '') +
			(d.website
				? `<p style="margin:2px 0 0;"><a href="${esc(d.website)}" style="color:#4A7BF7;text-decoration:none;">${esc(d.website)}</a></p>`
				: '') +
			`</td></tr></table>`
	},
	{
		id: 'card',
		label: 'Card',
		preview: 'Bordered card with accent',
		render: (d) =>
			`<table cellpadding="0" cellspacing="0" style="font-family:inherit;font-size:13px;border-radius:8px;overflow:hidden;"><tr>` +
			`<td style="width:4px;background:#4A7BF7;"></td>` +
			`<td style="padding:12px 16px;">` +
			`<p style="margin:0;font-size:15px;font-weight:600;">${esc(d.name)}</p>` +
			(d.title && d.company
				? `<p style="margin:3px 0 0;">${esc(d.title)} at ${esc(d.company)}</p>`
				: d.title
					? `<p style="margin:3px 0 0;">${esc(d.title)}</p>`
					: d.company
						? `<p style="margin:3px 0 0;">${esc(d.company)}</p>`
						: '') +
			(d.phone ? `<p style="margin:8px 0 0;">${esc(d.phone)}</p>` : '') +
			(d.website
				? `<p style="margin:2px 0 0;"><a href="${esc(d.website)}" style="color:#4A7BF7;text-decoration:none;font-size:12px;">${esc(d.website)}</a></p>`
				: '') +
			`</td></tr></table>`
	},
	{
		id: 'bold',
		label: 'Bold',
		preview: 'Large name with accent bar',
		render: (d) =>
			`<div style="font-family:inherit;">` +
			`<p style="margin:0;font-size:18px;font-weight:700;">${esc(d.name)}</p>` +
			(d.title
				? `<p style="margin:2px 0 0;font-size:13px;text-transform:uppercase;letter-spacing:0.05em;">${esc(d.title)}</p>`
				: '') +
			(d.company ? `<p style="margin:1px 0 0;font-size:13px;">${esc(d.company)}</p>` : '') +
			`<div style="margin:8px 0;width:40px;height:2px;background:#4A7BF7;"></div>` +
			`<p style="margin:0;font-size:12px;">` +
			[d.phone, d.website]
				.filter(Boolean)
				.map((v) => esc(v!))
				.join(' &middot; ') +
			`</p></div>`
	}
];

/**
 * The signature to save: the HTML, and the plain text the user wrote or, without it, the HTML
 * with its tags removed.
 */
export function signatureContent(html: string, text: string): SignatureContent {
	return {
		html: html.trim(),
		text: text.trim() || html.replace(/<[^>]+>/g, '').trim()
	};
}

/**
 * The rule the form describes, enabled. A blank name becomes "Untitled rule". Conditions
 * without a value are dropped, and so are actions without a value, except "mark read" and
 * "delete", which take none.
 */
export function ruleDefinition(
	name: string,
	logic: RuleDefinition['logic'],
	conditions: RuleCondition[],
	actions: RuleAction[]
): RuleDefinition {
	return {
		name: name.trim() || 'Untitled rule',
		enabled: true,
		logic,
		conditions: conditions.filter((c) => c.value.trim()),
		actions: actions.filter((a) => a.type === 'mark-read' || a.type === 'delete' || a.value.trim())
	};
}
