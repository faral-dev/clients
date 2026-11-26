import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Unit tests for the admin portal's own logic, run without SvelteKit.
//
// The crypto here mints the keys that shared mailboxes are addressed by, and had no tests at all:
// the only ones lived on a copy of the module in the web app, which stopped being the live code
// when resource creation moved to this portal. A stale test on a dead copy guards nothing.
//
// $lib is resolved by hand because SvelteKit is not doing it, and the svelte plugin is here so
// that importing a module which reaches a `.svelte.ts` rune file does not fail to compile.
export default defineConfig({
	plugins: [svelte({ hot: false })],
	resolve: {
		alias: {
			$lib: path.resolve(__dirname, 'src/lib'),
			'$app/state': path.resolve(__dirname, 'src/test/app-state.ts'),
			'$app/navigation': path.resolve(__dirname, 'src/test/app-navigation.ts'),
			'$app/env': path.resolve(__dirname, 'src/test/app-environment.ts')
		},
		conditions: ['browser']
	},
	test: {
		// Post-quantum key generation is slow on a shared CI runner: the default of 5 s
		// was passed by a test that takes 3 s on a workstation.
		testTimeout: 30_000,
		environment: 'node',
		include: ['src/**/*.test.ts'],
		coverage: {
			provider: 'v8',
			reporter: ['text', 'json', 'json-summary'],
			reportsDirectory: '../../coverage/admin',
			include: [
				'src/lib/components/AccountMenu.svelte',
				'src/lib/components/ThemeSelect.svelte',
				'src/routes/+page.svelte',
				'src/routes/groups/+page.svelte',
				'src/routes/invites/+page.svelte',
				'src/routes/settings/+page.svelte',
				'src/routes/shared-resources/+page.svelte',
				'src/lib/api/access.ts',
				'src/lib/crypto/access.ts',
				'src/lib/crypto/invite-link.ts',
				'src/lib/api/groups.ts',
				'src/lib/api/shared-resources.ts',
				'src/lib/components/PageHeader.svelte',
				'src/lib/components/Toast.svelte',
				'src/lib/stores/toast.svelte.ts',
				'src/lib/components/AccessManagement.svelte',
				'src/lib/components/PersonalMailboxes.svelte',
				'src/routes/domains/+page.svelte',
				'src/lib/components/Groups.svelte',
				'src/lib/components/SharedResources.svelte',
				'src/lib/components/OrgKey.svelte',
				'src/lib/components/FaralBrand.svelte',
				'src/routes/departments/+page.svelte',
				'src/routes/members/[id]/+page.svelte',
				'src/routes/members/+page.svelte',
				'src/lib/api/org-key.ts',
				'src/lib/api/org-ownership.ts',
				'src/lib/crypto/org-ownership.ts',
				'src/lib/stores/org-ownership.svelte.ts',
				'src/lib/components/OrgRecoveryPhrase.svelte',
				'src/lib/components/OrgOwnershipNotice.svelte',
				'src/lib/crypto/org-replace.ts',
				'src/lib/api.ts',
				'src/lib/icons.ts',
				'src/lib/api/app-registrations.ts',
				'src/lib/components/Applications.svelte',
				'src/routes/applications/+page.svelte',
				'src/lib/portal-session.ts',
				'src/lib/stores/session.svelte.ts',
				'src/lib/crypto/vault.svelte.ts',
				'src/lib/components/UnlockKeys.svelte',
				'src/lib/crypto/key-trust.ts',
				'src/lib/crypto/org-rotation.ts',
				'src/lib/crypto/org-certify.ts',
				'src/lib/crypto/trust-store.ts',
				'src/lib/crypto/trust-notice.svelte.ts',
				'src/lib/components/TrustNoticeHost.svelte',
				'src/lib/components/SafetyCode.svelte',
				'src/lib/crypto/personal-mailbox-crypto.ts',
				'src/lib/crypto/resource-crypto.ts',
				'src/routes/+layout.svelte'
			]
		}
	}
});
