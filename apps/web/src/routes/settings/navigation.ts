const sections = new Set(['account', 'security', 'mail', 'advanced']);

export function settingsSection(search: string): string {
	const section = new URLSearchParams(search).get('section') ?? 'account';
	return sections.has(section) ? section : 'account';
}
