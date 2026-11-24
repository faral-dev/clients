import { browser } from '$app/env';

const MOBILE_BREAKPOINT = 768;

let mobile = $state(browser ? window.innerWidth <= MOBILE_BREAKPOINT : false);

if (browser) {
	const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
	mql.addEventListener('change', (e) => {
		mobile = e.matches;
	});
}

export const isMobile = {
	get value() {
		return mobile;
	}
};
