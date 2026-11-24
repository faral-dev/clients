import { describe, expect, it } from 'vitest';
import type { Email, EmailBodyPart } from '$lib/api/types.js';
import {
	buildSyntheticSource,
	emailTimestamp,
	htmlBodyValue,
	htmlToPlainText,
	isSignaturePart,
	processBody,
	replyTextFromHTML,
	shouldPreferTextBody,
	textBodyValue
} from './viewer-body';

function email(overrides: Partial<Email> = {}): Email {
	return {
		id: 'm1',
		blobId: 'b1',
		threadId: 't1',
		mailboxIds: {},
		keywords: {},
		from: [],
		to: [],
		cc: [],
		subject: '',
		receivedAt: '',
		preview: '',
		hasAttachment: false,
		size: 0,
		...overrides
	};
}

const part = (partId: string) => ({ partId }) as EmailBodyPart;

function withBodies(text?: string, html?: string): Email {
	return email({
		textBody: text === undefined ? [] : [part('t')],
		htmlBody: html === undefined ? [] : [part('h')],
		bodyValues: {
			...(text === undefined ? {} : { t: { value: text } }),
			...(html === undefined ? {} : { h: { value: html } })
		} as Email['bodyValues']
	});
}

describe('body parts', () => {
	it('reads the first text and HTML parts', () => {
		const msg = withBodies('plain', '<p>rich</p>');
		expect(textBodyValue(msg)).toBe('plain');
		expect(htmlBodyValue(msg)).toBe('<p>rich</p>');
	});

	it('is empty when a part, its value or the body values are missing', () => {
		expect(textBodyValue(email())).toBe('');
		expect(htmlBodyValue(withBodies('plain'))).toBe('');
		expect(textBodyValue(email({ textBody: [part('gone')], bodyValues: {} }))).toBe('');
	});
});

describe('choosing the text part over the HTML part', () => {
	it('prefers the text part when there is no HTML part', () => {
		expect(shouldPreferTextBody('line one\nline two', '')).toBe(true);
	});

	it('never prefers a missing text part', () => {
		expect(shouldPreferTextBody('', '<p>rich</p>')).toBe(false);
	});

	it('prefers the text part when the HTML has no structure to keep line breaks', () => {
		expect(shouldPreferTextBody('one\ntwo', 'one two')).toBe(true);
		expect(shouldPreferTextBody('one', '<span>one</span>')).toBe(true);
	});

	it('prefers the text part when the HTML only repeats a multi-line text', () => {
		expect(shouldPreferTextBody('one\ntwo', '<div>one two</div>')).toBe(true);
	});

	it('keeps real HTML', () => {
		expect(shouldPreferTextBody('one\ntwo', '<p>one</p><p>two and more</p>')).toBe(false);
		expect(shouldPreferTextBody('one two', '<div>one two</div>')).toBe(false);
	});
});

describe('signature parts', () => {
	it.each([
		{ type: 'application/pgp-signature', name: 'x' },
		{ type: 'application/pkcs7-signature' },
		{ type: 'application/x-pkcs7-signature' },
		{ type: 'application/pgp-encrypted' },
		{ type: 'text/plain', name: 'SMIME.P7S' },
		{ name: 'signature.asc' },
		{ type: 'application/octet-stream', name: 'encrypted.asc' },
		{ type: 'application/octet-stream', size: 12 }
	])('leaves %j out of the attachments', (a) => {
		expect(isSignaturePart(a)).toBe(true);
	});

	it.each([
		{ type: 'application/pdf', name: 'report.pdf', size: 12_000 },
		{ type: 'text/plain', name: 'notes.asc' },
		{ type: 'image/png', name: 'tiny.png', size: 10 },
		{ type: 'application/octet-stream', size: 21 }
	])('keeps %j as an attachment', (a) => {
		expect(isSignaturePart(a)).toBe(false);
	});
});

describe('message time', () => {
	it('uses the receive time, then the send time, then zero', () => {
		expect(
			emailTimestamp(email({ receivedAt: '2026-11-14T10:00:00Z', sentAt: '2026-11-13T10:00:00Z' }))
		).toBe(Date.UTC(2026, 10, 14, 10));
		expect(emailTimestamp(email({ receivedAt: '', sentAt: '2026-11-13T10:00:00Z' }))).toBe(
			Date.UTC(2026, 10, 13, 10)
		);
		expect(emailTimestamp(email({ receivedAt: 'garbage', sentAt: 'also garbage' }))).toBe(0);
	});
});

describe('quoted history', () => {
	it('splits the body where the quote starts', () => {
		const body = '<p>Sounds good.</p><blockquote>On Mon, Ann wrote: earlier</blockquote>';
		const { main, quoted } = processBody(body);
		expect(main + quoted).toBe(body);
		expect(main).toContain('Sounds good.');
		expect(quoted).toContain('earlier');
		expect(main).not.toContain('earlier');
	});

	it('keeps the whole body as main text without a quote', () => {
		expect(processBody('<p>Just this.</p>')).toEqual({ main: '<p>Just this.</p>', quoted: '' });
		expect(processBody('')).toEqual({ main: '', quoted: '' });
	});
});

describe('plain text for the assistant', () => {
	it('keeps the structure as lines and bullets', () => {
		expect(htmlToPlainText('<p>Hi</p><ul><li>one</li><li>two</li></ul><div>end<br>bye</div>')).toBe(
			'Hi\n- one\n- two\nend\nbye'
		);
	});

	it('drops style and script content and decodes entities, non-breaking spaces included', () => {
		expect(
			htmlToPlainText(
				'<style>.a{}</style><p>a&nbsp;&lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;</p><script>x()</script>'
			)
		).toBe('a <b> & "c" \'d\'');
	});

	it('collapses blank lines and trims', () => {
		expect(htmlToPlainText('<br><br><p>a</p><br><br><br><p>b</p><br>')).toBe('a\n\nb');
	});
});

describe('plain text for a reply', () => {
	it('reads like the assistant text', () => {
		expect(replyTextFromHTML('<p>Hi</p><ul><li>one</li></ul>')).toBe('Hi\n- one');
	});

	it('leaves a non-breaking space entity as written', () => {
		expect(replyTextFromHTML('<p>a&nbsp;b</p>')).toBe('a&nbsp;b');
	});

	it('gives undefined for a body without text', () => {
		expect(replyTextFromHTML('<p> </p><br>')).toBeUndefined();
		expect(replyTextFromHTML('')).toBeUndefined();
	});
});

describe('reconstructed source', () => {
	const msg: Email = {
		...withBodies(undefined, '<p>See&nbsp;you</p><p>at <b>noon</b></p>'),
		id: 'm42',
		blobId: 'blob-42',
		from: [{ name: 'Ann', email: 'ann@tenant-a.test' }],
		to: [{ name: '', email: 'bob@tenant-a.test' }],
		cc: [],
		subject: '  Lunch?  ',
		receivedAt: '2026-11-14T12:00:00Z',
		messageId: ['<id-1@tenant-a.test>'],
		references: ['<id-0@tenant-a.test>', '<id-00@tenant-a.test>']
	};

	it('lists the headers that have a value, in order', () => {
		const src = buildSyntheticSource(msg);
		expect(src.headers.map((h) => h.name)).toEqual([
			'From',
			'To',
			'Subject',
			'Date',
			'Message-ID',
			'References',
			'MIME-Version',
			'Content-Type'
		]);
		expect(src.headers[0].value).toBe('Ann <ann@tenant-a.test>');
		expect(src.headers.find((h) => h.name === 'Subject')?.value).toBe('Lunch?');
		expect(src.headers.find((h) => h.name === 'Date')?.value).toBe('Sat, 14 Nov 2026 12:00:00 GMT');
		expect(src.headers.find((h) => h.name === 'References')?.value).toBe(
			'<id-0@tenant-a.test> <id-00@tenant-a.test>'
		);
	});

	it('writes headers, a blank line and the body with CRLF line ends', () => {
		const src = buildSyntheticSource(msg);
		const [head, body] = src.source.split('\r\n\r\n');
		expect(head.split('\r\n')[0]).toBe('From: Ann <ann@tenant-a.test>');
		expect(body).toBe('See you\n at  noon\r\n');
		expect(src.source.endsWith('\r\n')).toBe(true);
	});

	it('prefers the text part as the body', () => {
		const src = buildSyntheticSource(withBodies('plain body', '<p>rich</p>'));
		expect(src.source.endsWith('\r\n\r\nplain body\r\n')).toBe(true);
	});

	it('identifies the message and its blob', () => {
		const src = buildSyntheticSource(msg);
		expect(src).toMatchObject({ emailId: 'm42', blobId: 'blob-42', contentType: 'message/rfc822' });
	});
});
