/**
 * Where to send someone once login (or signup) is finished.
 *
 * The app lives on its own host, not the marketing domain. This was duplicated at four call
 * sites and the join flow's copy pointed at `https://faral.io/`, so a user who had just
 * created an account landed on the marketing site instead of their mailbox.
 */
export function appUrl(): string {
	if (typeof window !== 'undefined' && window.location.hostname === 'localhost') {
		return 'http://localhost:5173';
	}
	return 'https://app.faral.io';
}

/**
 * The address to go to after a sign-in step, when the server names it, or an error.
 *
 * The server names the address, and this page holds the password, so the address is checked
 * before the page follows it. It must be an https address on the same site as this page:
 * `login.faral.io` may go to any host under `faral.io` (the OAuth server, the app, the admin
 * portal). On localhost it must stay on the local stack. Anything else, and any other scheme
 * (`javascript:`, `data:`), is refused.
 */
export function checkedRedirect(
	target: unknown,
	pageHostname: string = window.location.hostname
): string {
	let url: URL;
	try {
		if (typeof target !== 'string' || !target) throw new Error('empty');
		url = new URL(target);
	} catch {
		throw new Error('The server answered with an address this page cannot follow.');
	}
	const local = (h: string) => h === 'localhost' || h === '127.0.0.1';
	const page = pageHostname.toLowerCase();
	const host = url.hostname.toLowerCase();
	let allowed: boolean;
	if (local(page)) {
		// Development: localhost, or a single-label name of the local stack (`hydra`), which no
		// outside server can have.
		allowed =
			(url.protocol === 'http:' || url.protocol === 'https:') &&
			(local(host) || !host.includes('.'));
	} else {
		// The site of this page: its hostname without the first label.
		const site = page.split('.').slice(1).join('.');
		allowed =
			url.protocol === 'https:' &&
			site.includes('.') &&
			(host === site || host.endsWith('.' + site));
	}
	if (!allowed)
		throw new Error('The server answered with an address outside Faral. Sign-in was stopped.');
	return url.href;
}
