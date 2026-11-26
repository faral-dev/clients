import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { setLocale } from '@faral/i18n';
import UnencryptedMark from './UnencryptedMark.svelte';

afterEach(() => setLocale('en'));

describe('unencrypted mark', () => {
	it('shows the label, and gives the explanation as tooltip and accessible name', () => {
		const { body } = render(UnencryptedMark);
		const hint =
			'This message was stored on the server without encryption. It may not come from the person shown.';
		expect(body).toContain('role="img"');
		expect(body).toContain(`title="${hint}"`);
		expect(body).toContain(`aria-label="Not encrypted. ${hint}"`);
		expect(body).toMatch(/<span class="text[^"]*" aria-hidden="true">Not encrypted<\/span>/);
	});

	it('keeps the tooltip and the accessible name when it shows only the icon', () => {
		const { body } = render(UnencryptedMark, { props: { compact: true } });
		expect(body).toContain('aria-label="Not encrypted. This message was stored');
		expect(body).toContain('title="This message was stored');
		expect(body).not.toContain('>Not encrypted<');
		expect(body).toMatch(/class="unencrypted-mark[^"]*compact/);
	});

	it.each([
		['nl-NL', 'Niet versleuteld', 'zonder versleuteling op de server opgeslagen'],
		['de-DE', 'Nicht verschlüsselt', 'ohne Verschlüsselung auf dem Server gespeichert'],
		['fr-FR', 'Non chiffré', 'stocké sur le serveur sans chiffrement'],
		['es-ES', 'Sin cifrar', 'se guardó en el servidor sin cifrar'],
		['pt-PT', 'Sem encriptação', 'guardada no servidor sem encriptação']
	])('is translated in %s', (locale, label, hint) => {
		setLocale(locale);
		const { body } = render(UnencryptedMark);
		expect(body).toContain(`>${label}<`);
		expect(body).toContain(`aria-label="${label}. `);
		expect(body).toContain(hint);
		expect(body).not.toContain('Not encrypted');
	});
});
