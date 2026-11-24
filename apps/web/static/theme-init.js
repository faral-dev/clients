// Apply the theme and density before the first paint, to prevent a flash of the wrong theme.
// A file rather than an inline script, so the Content-Security-Policy allows it from 'self'.
(function () {
	try {
		var t = localStorage.getItem('faral-theme');
		var d = localStorage.getItem('faral-density');
		var el = document.documentElement;
		if (t === 'dark') el.setAttribute('data-theme', 'dark');
		else if (t === 'system' || !t) {
			if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
				el.setAttribute('data-theme', 'dark');
			}
		}
		if (d === 'comfortable' || d === 'compact') el.setAttribute('data-density', d);
	} catch (e) {
		// Storage can be disabled; the defaults in app.html apply.
	}
})();
