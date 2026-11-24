// Tests assert navigation through a mock; no browser router runs under jsdom.
export function goto(_url: string) {
	throw new Error('Mock navigation in route tests');
}
