import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('./client.js', () => ({ api: { get: h.get, post: h.post } }));

import {
	checkPortal,
	createPortalMessage,
	getPortalMessages,
	getPortalMetadata,
	sendPortalReply
} from './portal.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn();

beforeEach(() => {
	h.get.mockReset().mockResolvedValue({});
	h.post.mockReset().mockResolvedValue({});
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe('portal API — sender side (authenticated)', () => {
	it('posts the encrypted message; the passphrase itself is never part of the request', async () => {
		h.post.mockResolvedValueOnce({ token: 'tok', isNew: true });
		const req = {
			recipientEmail: 'r@x.test',
			subject: 'S',
			encryptedBlob: 'blob',
			keyIV: 'iv',
			keySalt: 'salt'
		};
		expect(await createPortalMessage(req)).toEqual({ token: 'tok', isNew: true });
		expect(h.post).toHaveBeenCalledWith('/vault/portal', req);
	});

	it('checks for an existing portal with the recipient encoded into the query', async () => {
		await checkPortal('a+b&c=d@x.test');
		expect(h.get).toHaveBeenCalledWith('/vault/portal/check?recipient=a%2Bb%26c%3Dd%40x.test');
	});
});

describe('portal API — recipient side (public, no session)', () => {
	it('fetches metadata and messages by token, with the token kept in its path segment', async () => {
		fetchMock.mockResolvedValueOnce(json({ senderEmail: 's@x.test', messageCount: 2 }));
		expect(await getPortalMetadata('t/../x')).toEqual({ senderEmail: 's@x.test', messageCount: 2 });
		expect(fetchMock).toHaveBeenLastCalledWith('/api/portal/t%2F..%2Fx');

		fetchMock.mockResolvedValueOnce(json({ keySalt: 'salt', messages: [] }));
		expect(await getPortalMessages('tok')).toEqual({ keySalt: 'salt', messages: [] });
		expect(fetchMock).toHaveBeenLastCalledWith('/api/portal/tok/messages');
	});

	it('explains an expired or unknown portal using the server message, else the status', async () => {
		fetchMock.mockResolvedValueOnce(json({ error: 'portal expired' }, 410));
		await expect(getPortalMetadata('tok')).rejects.toThrow('portal expired');

		fetchMock.mockResolvedValueOnce(new Response('gateway', { status: 502 }));
		await expect(getPortalMetadata('tok')).rejects.toThrow('HTTP 502');

		fetchMock.mockResolvedValueOnce(json({ error: 'not found' }, 404));
		await expect(getPortalMessages('tok')).rejects.toThrow('not found');

		fetchMock.mockResolvedValueOnce(new Response('', { status: 500 }));
		await expect(getPortalMessages('tok')).rejects.toThrow('HTTP 500');
	});

	it('sends an encrypted reply as JSON', async () => {
		fetchMock.mockResolvedValueOnce(json({ ok: 'true', messageId: '<m@x>' }));
		const opts = {
			encryptedReply: 'pgp',
			encryptedBlob: 'b',
			keyIV: 'iv',
			replyToMessageId: '<p@x>',
			subject: 'Re: S'
		};

		expect(await sendPortalReply('tok', opts)).toEqual({ ok: 'true', messageId: '<m@x>' });

		const [url, init] = fetchMock.mock.calls.at(-1)!;
		expect(url).toBe('/api/portal/tok/reply');
		expect(init.method).toBe('POST');
		expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
		expect(JSON.parse(init.body)).toEqual(opts);
	});

	it('a refused reply surfaces the reason', async () => {
		fetchMock.mockResolvedValueOnce(json({ error: 'portal expired' }, 410));
		await expect(sendPortalReply('tok', { encryptedReply: 'x' })).rejects.toThrow('portal expired');
		fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
		await expect(sendPortalReply('tok', { encryptedReply: 'x' })).rejects.toThrow('HTTP 503');
	});
});
