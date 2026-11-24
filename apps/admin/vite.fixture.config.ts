// Browser fixture support for isolated worktrees sharing installed dependencies.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mergeConfig, searchForWorkspaceRoot } from 'vite';
import base from './vite.config';
export default mergeConfig(base, {
 server: { fs: { allow: [
  searchForWorkspaceRoot(process.cwd()),
  realpathSync(fileURLToPath(new URL('../../node_modules/@sveltejs/kit', import.meta.url)))
 ] } }
});
