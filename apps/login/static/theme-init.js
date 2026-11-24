// Resolve the theme before first paint, matching $lib/theme.svelte.ts. The key is shared with the
// main app, which may also store 'system'. A file rather than an inline script, so the
// Content-Security-Policy allows it from 'self'.
(function () {
	try {
		var t = localStorage.getItem('faral-theme');
		var dark = t === 'dark' || (t !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
		document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
	} catch (e) {
		document.documentElement.setAttribute('data-theme', 'dark');
	}
})();
