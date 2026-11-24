import { describe, expect, it } from 'vitest';
import { settingsSection } from './navigation';

describe('settings section links', () => {
	it('opens known sections and falls back for missing or untrusted values', () => {
		for (const section of ['account', 'security', 'mail', 'advanced']) {
			expect(settingsSection(`?section=${section}`)).toBe(section);
		}
		for (const query of ['', '?section=unknown', '?section=https://evil.invalid']) {
			expect(settingsSection(query)).toBe('account');
		}
	});
});
