// Apply the admin theme preference before the first paint, independently of the app portal.
// A file rather than an inline script, so the Content-Security-Policy allows it from 'self'.
(function () {
	var theme = 'system';
	try {
		var saved = localStorage.getItem('faral:admin:theme');
		if (saved === 'light' || saved === 'dark') theme = saved;
	} catch (e) {
		// Storage can be disabled.
	}
	document.documentElement.dataset.theme =
		theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
})();
