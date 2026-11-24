import { expect, test } from '@playwright/test';

for (const error of ['session_expired', 'auth_failed']) {
	test(`${error} offers recovery instead of an endless spinner`, async ({ page }) => {
		await page.goto(`/?error=${error}`);
		await expect(page.getByRole('alert')).toContainText(
			error === 'session_expired' ? 'Your sign-in attempt expired' : 'Authentication failed'
		);
		await expect(page.getByText('Redirecting...')).toHaveCount(0);
		await expect(page.getByRole('link', { name: 'Continue to app' })).toHaveAttribute(
			'href',
			'http://localhost:5173'
		);
	});
}

test('a fresh challenge still offers sign-in with the previous error', async ({ page }) => {
	await page.goto('/?login_challenge=fresh&error=session_expired');
	await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
	await expect(page.getByRole('alert')).toContainText('Your sign-in attempt expired');
});
