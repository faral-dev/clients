import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every workspace dependency an app declares must also be copied into its Docker build.
 *
 * `npm ci` resolves `@faral/*` to a path inside the repo, so a package that is not COPYed into
 * the image simply is not there — and the failure only appears in the container build, long
 * after type-checking, tests and the local build have all passed. That is exactly how adding
 * `@faral/keys` to the admin app broke its image: the Dockerfile still copied only
 * `packages/core`.
 *
 * Lives in the web workspace because that is what `npm test` runs; the invariant is
 * repo-wide.
 */

const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
const apps = ['web', 'login', 'admin'];

describe('Docker builds copy the workspace packages their app depends on', () => {
	for (const app of apps) {
		it(app, () => {
			const dockerfilePath = join(repoRoot, 'apps', app, 'Dockerfile');
			if (!existsSync(dockerfilePath)) return; // not every app ships an image

			const pkg = JSON.parse(readFileSync(join(repoRoot, 'apps', app, 'package.json'), 'utf8'));
			const dockerfile = readFileSync(dockerfilePath, 'utf8');

			const workspaceDeps = Object.keys(pkg.dependencies ?? {})
				.filter((name) => name.startsWith('@faral/'))
				.map((name) => name.replace('@faral/', ''));

			for (const dep of workspaceDeps) {
				// Both copies matter: the manifest before `npm ci` so the install resolves, and
				// the sources afterwards so the bundler can actually read them.
				expect(
					dockerfile,
					`apps/${app}/Dockerfile must copy packages/${dep}/package.json before npm ci`
				).toContain(`COPY packages/${dep}/package.json packages/${dep}/`);
				expect(
					dockerfile,
					`apps/${app}/Dockerfile must copy packages/${dep}/ for the build`
				).toContain(`COPY packages/${dep}/ packages/${dep}/`);
			}
		});
	}
});
