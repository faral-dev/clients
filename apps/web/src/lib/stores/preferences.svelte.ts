import { browser } from '$app/env';

const THEMES = ['light', 'dark', 'system'] as const;
const DENSITIES = ['comfortable', 'default', 'compact'] as const;
const LAYOUT_MODES = ['right', 'bottom', 'off'] as const;

type Theme = (typeof THEMES)[number];
type Density = (typeof DENSITIES)[number];
type LayoutMode = (typeof LAYOUT_MODES)[number];

let theme = $state<Theme>('system');
let density = $state<Density>('default');
let layoutMode = $state<LayoutMode>('right');
let systemDark = $state(false);

// A stored value is only used when it is one the app knows: a stale or hand-edited entry
// would otherwise end up as data-theme / data-density on <html> and unstyle the whole app.
// Storage can also throw (private browsing, blocked site data); the defaults apply then.
function read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
	if (!browser) return fallback;
	try {
		const v = localStorage.getItem(key);
		return allowed.includes(v as T) ? (v as T) : fallback;
	} catch {
		return fallback;
	}
}

function write(key: string, value: string) {
	if (!browser) return;
	try {
		localStorage.setItem(key, value);
	} catch {
		// The choice still applies for this session.
	}
}

function applyTheme() {
	if (!browser) return;
	const resolved = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
	document.documentElement.setAttribute('data-theme', resolved);
}

function applyDensity() {
	if (!browser) return;
	document.documentElement.setAttribute('data-density', density);
}

// Initialize from localStorage
if (browser) {
	theme = read('faral-theme', THEMES, 'system');
	density = read('faral-density', DENSITIES, 'default');
	layoutMode = read('faral-layout', LAYOUT_MODES, 'right');
	systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;

	window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
		systemDark = e.matches;
		applyTheme();
	});

	// Apply initial values
	applyTheme();
	applyDensity();
}

export const preferences = {
	get theme() {
		return theme;
	},
	get density() {
		return density;
	},
	get layoutMode() {
		return layoutMode;
	},
	get resolvedTheme(): 'light' | 'dark' {
		if (theme === 'system') return systemDark ? 'dark' : 'light';
		return theme;
	},

	setTheme(value: Theme) {
		theme = value;
		write('faral-theme', value);
		applyTheme();
	},

	setDensity(value: Density) {
		density = value;
		write('faral-density', value);
		applyDensity();
	},

	setLayoutMode(value: LayoutMode) {
		layoutMode = value;
		write('faral-layout', value);
	},

	cycleTheme() {
		const order: Theme[] = ['light', 'dark', 'system'];
		const idx = order.indexOf(theme);
		this.setTheme(order[(idx + 1) % order.length]);
	}
};
