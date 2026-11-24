import { locale } from '@faral/i18n';

/** Changes existing menu labels, preserving checked items, IDs and accelerators. */
export function startDesktopLanguage(): () => void {
	if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return () => {};
	let stopped = false;
	let unsubscribe: (() => void) | undefined;
	void import('@tauri-apps/api/core').then(({ invoke }) => {
		if (stopped) return;
		let pending = Promise.resolve();
		unsubscribe = locale.subscribe((language) => {
			pending = pending
				.then(async () => {
					if (!stopped) await invoke('set_language', { language });
				})
				.catch((error) => console.warn('Could not update desktop menu language', error));
		});
	});
	return () => {
		stopped = true;
		unsubscribe?.();
	};
}
