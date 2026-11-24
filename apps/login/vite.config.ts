import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

// The API server the dev proxy forwards to. Override it to run against a second copy of the
// stack, for example when another checkout already holds port 8092.
const API = process.env.FARAL_API_URL ?? 'http://localhost:8092';

export default defineConfig({
    plugins: [
        tailwindcss(),
        sveltekit({
            adapter: adapter({
                pages: 'build',
                assets: 'build',
                fallback: 'index.html',
                precompress: false,
                strict: true
            }),
            alias: { $lib: 'src/lib' },
            // Script runs only from this origin or as an inline script SvelteKit hashed at build time:
            // injected markup cannot run script, and so cannot reach the keys this app holds. Argon2
            // and other WebAssembly need 'wasm-unsafe-eval'; no JavaScript eval is allowed. The other
            // directives are left open for now (docs/backlog/security.md).
            csp: {
                mode: 'hash',
                directives: {
                    'script-src': ['self', 'wasm-unsafe-eval'],
                    'object-src': ['none'],
                    'base-uri': ['self']
                }
            }
        })
    ],
    test: {
    	// Post-quantum key generation is slow on a shared CI runner: the default of 5 s
    	// was passed by a test that takes 3 s on a workstation.
    	testTimeout: 30_000,
        include: ['src/**/*.test.ts'],
        environment: 'node',
    },
    // The workspace packages are TypeScript source. Vite must compile them for the development
    // server too; Node.js cannot load them as they are.
    ssr: { noExternal: [/^@faral\//] },
    server: {
        port: 5175,
        proxy: {
            '/api': {
                target: API,
                changeOrigin: true,
            }
        }
    }
});
