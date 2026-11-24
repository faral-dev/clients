import { browser } from '$app/env';

interface RuntimeConfig {
	apiUrl: string;
	wsUrl: string;
	feedbackUrl?: string;
}

const cfg: RuntimeConfig = browser ? ((window as any).__CONFIG__ ?? {}) : {};

function normalizeRuntimeURL(value: string | undefined): string {
	const v = (value ?? '').trim();
	// In local Vite dev, app.html placeholders are not runtime-replaced.
	if (!v || /^__.+__$/.test(v)) return '';
	return v;
}

// Tauri desktop app always connects to production
const isTauriEnv = browser && '__TAURI_INTERNALS__' in (window as any);

/** Base URL for API requests. Empty string means relative /api paths (local dev). */
export const API_URL: string = isTauriEnv
	? 'https://app.faral.io'
	: normalizeRuntimeURL(cfg.apiUrl);

/** Full WebSocket URL. Empty string means derive from current host (local dev). */
export const WS_URL: string = isTauriEnv ? 'wss://ws.faral.io/ws' : normalizeRuntimeURL(cfg.wsUrl);

/**
 * The page where a person sends feedback, set per deployment. Empty means the deployment has no
 * such page, and the app shows no feedback button. Only an https address is accepted.
 */
export const FEEDBACK_URL: string = feedbackURL(normalizeRuntimeURL(cfg.feedbackUrl));

export function feedbackURL(value: string): string {
	try {
		return new URL(value).protocol === 'https:' ? value : '';
	} catch {
		return '';
	}
}
