import { defineConfig } from '@playwright/test';

export default defineConfig({
	testDir: './tests',
	use: { baseURL: 'http://localhost:5175' },
	webServer: {
		command: 'npm run dev -- --host 127.0.0.1',
		url: 'http://localhost:5175',
		reuseExistingServer: !process.env.CI
	}
});
