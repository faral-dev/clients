// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '$lib/api/types.js';

// Compose lifecycle: opening new/reply/reply-all/forward/draft, how the original is quoted,
// attachments, autosave, and closing. The mail store is only touched on close, so it is mocked.

const h = vi.hoisted(() => ({
	clearSelection: vi.fn(),
	refreshDraftThreadIndex: vi.fn(async () => {})
}));
vi.mock('$lib/stores/mail.svelte.js', () => ({
	mail: { clearSelection: h.clearSelection, refreshDraftThreadIndex: h.refreshDraftThreadIndex }
}));

import { compose } from './compose.svelte.js';

const ME = { name: 'Me', email: 'me@faral.test' };
const ALICE = { name: 'Alice', email: 'alice@example.com' };
const BOB = { name: '', email: 'bob@example.com' };
const CAROL = { name: 'Carol', email: 'carol@example.com' };

function email(over: Partial<Email> = {}): Email {
	return {
		id: 'orig-1',
		blobId: 'blob',
		threadId: 't-1',
		mailboxIds: { inbox: true },
		keywords: { $seen: true },
		from: [ALICE],
		to: [ME, BOB],
		cc: [CAROL],
		subject: 'Quarterly numbers',
		receivedAt: '2026-05-01T10:00:00Z',
		preview: '',
		hasAttachment: false,
		size: 1,
		textBody: [{ partId: 't', type: 'text/plain' }],
		bodyValues: { t: { value: 'The numbers are in.' } },
		...over
	} as Email;
}

beforeEach(() => {
	h.clearSelection.mockClear();
	h.refreshDraftThreadIndex.mockClear();
});

afterEach(() => {
	compose.dismiss();
	vi.useRealTimers();
});

describe('compose — new message and field edits', () => {
	it('opens empty and clean, and every edit marks it dirty', () => {
		compose.openWithDraft({ to: 'x@y.z', subject: 'old' });
		const rev = compose.revision;

		compose.openNew();

		expect(compose.isOpen).toBe(true);
		expect(compose.mode).toBe('new');
		expect(compose.revision).toBe(rev + 1);
		expect([
			compose.to,
			compose.cc,
			compose.bcc,
			compose.subject,
			compose.body,
			compose.htmlBody
		]).toEqual(['', '', '', '', '', '']);
		expect(compose.draftId).toBeNull();
		expect(compose.dirty).toBe(false);

		for (const edit of [
			() => (compose.to = 'a@b.c'),
			() => (compose.cc = 'c@d.e'),
			() => (compose.bcc = 'e@f.g'),
			() => (compose.subject = 'Hi'),
			() => (compose.body = 'Hello')
		]) {
			compose.dirty = false;
			edit();
			expect(compose.dirty).toBe(true);
		}
		expect(compose.to).toBe('a@b.c');
		expect(compose.cc).toBe('c@d.e');
		expect(compose.bcc).toBe('e@f.g');
		expect(compose.subject).toBe('Hi');
		expect(compose.body).toBe('Hello');
	});

	it('tracks draft id, encrypted body and save state set by the panel', () => {
		compose.openNew();
		compose.draftId = 'd-1';
		compose.encryptedDraftBody = '-----BEGIN PGP MESSAGE-----';
		compose.sending = true;
		compose.saving = true;
		const at = new Date('2026-05-01T10:00:00Z');
		compose.lastSavedAt = at;

		expect(compose.draftId).toBe('d-1');
		expect(compose.encryptedDraftBody).toBe('-----BEGIN PGP MESSAGE-----');
		expect(compose.sending).toBe(true);
		expect(compose.saving).toBe(true);
		expect(compose.lastSavedAt).toBe(at);

		compose.openNew(); // a fresh compose never inherits the previous one's state
		expect(compose.draftId).toBeNull();
		expect(compose.encryptedDraftBody).toBe('');
		expect(compose.sending).toBe(false);
		expect(compose.saving).toBe(false);
		expect(compose.lastSavedAt).toBeNull();
	});

	it('openWithDraft fills only the fields given and is dirty only if it filled any', () => {
		compose.openWithDraft({
			to: 'a@b.c',
			cc: 'c@d.e',
			bcc: 'e@f.g',
			subject: 'S',
			bodyText: 'T',
			bodyHtml: '<p>T</p>'
		});
		expect([
			compose.to,
			compose.cc,
			compose.bcc,
			compose.subject,
			compose.body,
			compose.htmlBody
		]).toEqual(['a@b.c', 'c@d.e', 'e@f.g', 'S', 'T', '<p>T</p>']);
		expect(compose.mode).toBe('new');
		expect(compose.dirty).toBe(true);

		compose.openWithDraft({});
		expect(compose.to).toBe('');
		expect(compose.dirty).toBe(false);
		expect(compose.isOpen).toBe(true);
	});

	it('applyRevision changes only the fields it names and asks the editor to resync', () => {
		compose.openWithDraft({ to: 'a@b.c', subject: 'Keep', bodyText: 'old' });
		const rev = compose.revision;

		compose.applyRevision({ bodyText: 'new', bodyHtml: '<p>new</p>' });

		expect(compose.to).toBe('a@b.c');
		expect(compose.subject).toBe('Keep');
		expect(compose.body).toBe('new');
		expect(compose.htmlBody).toBe('<p>new</p>');
		expect(compose.revision).toBe(rev + 1);
		expect(compose.dirty).toBe(true);

		compose.applyRevision({ to: '', cc: 'x@y.z', bcc: 'b@c.d', subject: 'S2' });
		expect([compose.to, compose.cc, compose.bcc, compose.subject]).toEqual([
			'',
			'x@y.z',
			'b@c.d',
			'S2'
		]);
	});
});

describe('compose — reply, reply all, forward', () => {
	it('reply addresses the sender, prefixes the subject once, and threads to the original', () => {
		compose.openReply(email({ subject: 'RE: Fwd: Quarterly numbers' }));

		expect(compose.mode).toBe('reply');
		expect(compose.to).toBe('Alice <alice@example.com>');
		expect(compose.cc).toBe('');
		expect(compose.subject).toBe('Re: Quarterly numbers');
		expect(compose.parentEmailId).toBe('orig-1');
		expect(compose.inReplyTo).toEqual(['orig-1']);
		expect(compose.references).toEqual(['orig-1']);
		expect(compose.htmlBody).toBe('');
		expect(compose.body.startsWith('\n\n-----Original Message-----\n')).toBe(true);
		expect(compose.body).toContain('From: Alice <alice@example.com>');
		expect(compose.body).toContain('To: Me <me@faral.test>, bob@example.com');
		expect(compose.body).toContain('Subject: RE: Fwd: Quarterly numbers');
		expect(compose.body.endsWith('The numbers are in.')).toBe(true);
		expect(compose.dirty).toBe(false);
	});

	it('reply quotes the decrypted text when the original was encrypted', () => {
		compose.openReply(
			email({ bodyValues: { t: { value: '-----BEGIN PGP MESSAGE-----\nxyz' } } }),
			'Decrypted words'
		);
		expect(compose.body.endsWith('Decrypted words')).toBe(true);
		expect(compose.body).not.toContain('BEGIN PGP');
	});

	it('reply to a sender without a display name uses the bare address; no subject reads (no subject)', () => {
		compose.openReply(email({ from: [BOB], subject: '' }));
		expect(compose.to).toBe('bob@example.com');
		expect(compose.subject).toBe('Re: ');
		expect(compose.body).toContain('Subject: (no subject)');
	});

	it('reply with an HTML original keeps it as HTML below the reply, without the document envelope', () => {
		const html =
			'<!DOCTYPE html><html><head><title>x</title><style>.box { max-width: 600px; }</style></head>' +
			'<body class="b"><div class="box" style="color: red;">Hello <b>there</b></div></body></html>';
		compose.openReply(
			email({
				htmlBody: [{ partId: 'h', type: 'text/html' }],
				bodyValues: { t: { value: 'Hello there' }, h: { value: html } }
			})
		);

		expect(compose.htmlBody).toContain('-----Original Message-----');
		expect(compose.htmlBody).toContain('<b>From:</b> Alice &lt;alice@example.com&gt;');
		expect(compose.htmlBody).toContain('Hello <b>there</b>');
		expect(compose.htmlBody).not.toMatch(/<!doctype|<html|<body|<head|<title/i);
		// The class rule is inlined so the layout survives the editor; the element's own inline
		// style comes last so it still wins.
		const box = compose.htmlBody.match(/<div class="box" style="([^"]*)"/);
		expect(box?.[1]).toMatch(/max-width: 600px;.*color: red/);
		expect(compose.body).toContain('Hello there'); // plain-text alternative still quotes it
	});

	it('reply prefers the decrypted HTML handed in by the viewer', () => {
		compose.openReply(email(), 'plain', '<p>Secret <i>html</i></p>');
		expect(compose.htmlBody).toContain('<p>Secret <i>html</i></p>');
		expect(compose.body.endsWith('plain')).toBe(true);
	});

	// Regression: the quote header put the sender's name and the subject into the HTML verbatim,
	// so a subject could inject markup into the editor and into the reply that is sent.
	it('escapes the sender, recipients and subject in the HTML quote header', () => {
		compose.openReply(
			email({
				from: [{ name: 'Mallory "<img src=https://t.example/p.gif>"', email: 'm@evil.example' }],
				subject: 'Hi <img src=https://t.example/s.gif onerror=alert(1)> & bye'
			}),
			undefined,
			'<p>body</p>'
		);

		const header = compose.htmlBody.slice(0, compose.htmlBody.indexOf('</div>'));
		expect(header).not.toContain('<img');
		expect(header).toContain(
			'Hi &lt;img src=https://t.example/s.gif onerror=alert(1)&gt; &amp; bye'
		);
		expect(header).toContain('Mallory &quot;&lt;img');
	});

	it('reply all copies everyone except me and the sender, matching addresses case-insensitively', () => {
		compose.openReplyAll(
			email({
				to: [{ name: 'Me', email: 'ME@Faral.Test' }, BOB],
				cc: [CAROL, { name: 'A', email: 'ALICE@example.com' }]
			}),
			'me@faral.test'
		);

		expect(compose.mode).toBe('replyAll');
		expect(compose.to).toBe('Alice <alice@example.com>');
		expect(compose.cc).toBe('bob@example.com, Carol <carol@example.com>');
		expect(compose.subject).toBe('Re: Quarterly numbers');
		expect(compose.inReplyTo).toEqual(['orig-1']);
	});

	it('reply all to a message sent only to me has no Cc, and keeps the HTML quote', () => {
		compose.openReplyAll(email({ to: [ME], cc: [] }), ME.email, undefined, '<p>hi</p>');
		expect(compose.cc).toBe('');
		expect(compose.htmlBody).toContain('<p>hi</p>');
	});

	it('forward has no recipients, a Fwd: subject, and hands its attachments to the panel once', () => {
		const att = {
			name: 'a.pdf',
			type: 'application/pdf',
			size: 3,
			data: new Uint8Array([1, 2, 3])
		};
		compose.openForward(email({ subject: 'Re: Quarterly numbers' }), undefined, undefined, [att]);

		expect(compose.mode).toBe('forward');
		expect(compose.to).toBe('');
		expect(compose.subject).toBe('Fwd: Quarterly numbers');
		expect(compose.inReplyTo).toEqual([]);
		expect(compose.parentEmailId).toBeNull();
		expect(compose.body).toContain('The numbers are in.');
		expect(compose.consumePendingForwardAttachments()).toEqual([att]);
		expect(compose.consumePendingForwardAttachments()).toEqual([]);
	});

	it('forward of an HTML message keeps the formatting under a forwarded-message header', () => {
		compose.openForward(
			email(),
			undefined,
			'<html><body><table><tr><td>cell</td></tr></table></body></html>'
		);
		expect(compose.htmlBody).toContain('---------- Forwarded message ----------');
		expect(compose.htmlBody).toContain('<td>cell</td>');
		expect(compose.htmlBody).not.toMatch(/<html|<body/i);
	});

	it('an original without any body quotes nothing but the header', () => {
		compose.openReply(email({ bodyValues: undefined, textBody: undefined }));
		expect(compose.body.trimEnd().endsWith('Subject: Quarterly numbers')).toBe(true);
	});
});

describe('compose — quoting the original as text', () => {
	const quoted = () => compose.body.slice(compose.body.indexOf('\n\n', 2) + 2);

	it('turns an HTML-only original into readable text', () => {
		compose.openReply(
			email({
				textBody: undefined,
				htmlBody: [{ partId: 'h', type: 'text/html' }],
				bodyValues: {
					h: {
						value:
							'<style>p{color:red}</style><h1>Title</h1><p>One&nbsp;&amp;&nbsp;two</p><ul><li>a</li><li>b</li></ul>' +
							'<blockquote>quoted</blockquote><div>x &lt;y&gt; &quot;z&quot; &#39;w&#39;</div><br><br><br><br>end<script>bad()</script>'
					}
				}
			})
		);
		const text = quoted();
		expect(text).toContain('Title\n');
		expect(text).toContain('One & two');
		expect(text).toContain('- a\n- b');
		expect(text).toContain('quoted');
		expect(text).toContain('x <y> "z" \'w\'');
		expect(text).not.toMatch(/color:red|bad\(\)/);
		expect(text).not.toMatch(/<\/?(p|h1|ul|li|div|br|style|script|blockquote)\b/);
		expect(text).not.toMatch(/\n{3,}/);
	});

	it('normalizes an HTML-ish text part to plain text', () => {
		compose.openReply(email({ bodyValues: { t: { value: '<p>Hi</p><p>there</p>' } } }));
		expect(quoted()).toBe('Hi\nthere');
	});

	it('keeps inline PGP armor so the panel can decrypt it, from the text or the HTML part', () => {
		const armor = '-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----';
		compose.openReply(email({ bodyValues: { t: { value: armor } } }));
		expect(quoted()).toBe(armor);

		compose.openReply(
			email({
				textBody: undefined,
				htmlBody: [{ partId: 'h', type: 'text/html' }],
				bodyValues: { h: { value: armor } }
			})
		);
		expect(compose.body).toContain(armor);
	});

	it('marks a PGP/MIME original with its encrypted part for the panel to decrypt', () => {
		compose.openReply(
			email({
				attachments: [
					{ partId: '1', type: 'application/pgp-encrypted', size: 12 },
					{ partId: '2', type: 'application/octet-stream', blobId: 'enc-blob' }
				]
			})
		);
		expect(quoted()).toBe('[PGPMIME:enc-blob]');

		compose.openReply(
			email({
				attachments: [{ partId: '3', type: 'text/plain', name: 'msg.asc', blobId: 'asc-blob' }]
			})
		);
		expect(quoted()).toBe('[PGPMIME:asc-blob]');

		compose.openReply(
			email({ attachments: [{ partId: '4', type: 'image/png', name: 'pic.png', blobId: 'img' }] })
		);
		expect(quoted()).toBe('The numbers are in.'); // an ordinary attachment is not PGP/MIME
	});
});

describe('compose — reopening a draft', () => {
	it('restores the fields, drops the appended signature, and keeps attachments and threading', () => {
		compose.openDraft(
			email({
				id: 'draft-9',
				to: [ALICE],
				cc: [BOB],
				subject: 'Re: Plan',
				inReplyTo: ['m-1', 'm-2'],
				references: ['m-0', 'm-1', 'm-2'],
				bodyValues: { t: { value: 'Sounds good.\n\n-- \nMe\nFaral' } },
				attachments: [
					{ partId: '1', type: 'application/pdf', blobId: 'b-1', name: 'plan.pdf', size: 10 },
					{ partId: '2', type: '', blobId: 'b-2' },
					{ partId: '3', type: 'text/plain' }
				]
			})
		);

		expect(compose.mode).toBe('draft');
		expect(compose.draftId).toBe('draft-9');
		expect(compose.to).toBe('Alice <alice@example.com>');
		expect(compose.cc).toBe('bob@example.com');
		expect(compose.subject).toBe('Re: Plan');
		expect(compose.body).toBe('Sounds good.');
		expect(compose.encryptedDraftBody).toBe('');
		expect(compose.attachments).toEqual([
			{ blobId: 'b-1', name: 'plan.pdf', size: 10, contentType: 'application/pdf' },
			{ blobId: 'b-2', name: 'attachment', size: 0, contentType: 'application/octet-stream' }
		]);
		expect(compose.inReplyTo).toEqual(['m-1', 'm-2']);
		expect(compose.references).toEqual(['m-0', 'm-1', 'm-2']);
		expect(compose.parentEmailId).toBe('m-2');
		expect(compose.dirty).toBe(false);
	});

	it('keeps an encrypted draft body out of the editor', () => {
		const armor = '-----BEGIN PGP MESSAGE-----\nsecret\n-----END PGP MESSAGE-----';
		compose.openDraft(
			email({
				id: 'd',
				to: undefined,
				cc: undefined,
				subject: undefined,
				bodyValues: { t: { value: armor } }
			})
		);

		expect(compose.body).toBe('');
		expect(compose.encryptedDraftBody).toBe(armor);
		expect(compose.to).toBe('');
		expect(compose.subject).toBe('');
		expect(compose.attachments).toEqual([]);
		expect(compose.parentEmailId).toBeNull();
	});
});

describe('compose — attachments', () => {
	it('adds, removes and clears attachments together with their raw bytes', () => {
		compose.openNew();
		const a = { blobId: 'b-1', name: 'a.txt', size: 1, contentType: 'text/plain' };
		const b = { blobId: 'b-2', name: 'b.txt', size: 1, contentType: 'text/plain' };

		compose.addAttachment(a);
		compose.storeRawData('b-1', new Uint8Array([1]));
		compose.addAttachment(b);
		compose.storeRawData('b-2', new Uint8Array([2]));
		expect(compose.attachments).toEqual([a, b]);
		expect(compose.dirty).toBe(true);

		compose.removeAttachment('b-1');
		expect(compose.attachments).toEqual([b]);
		expect(compose.getRawData('b-1')).toBeUndefined();
		expect(compose.getRawData('b-2')).toEqual(new Uint8Array([2]));

		compose.clearAttachments();
		expect(compose.attachments).toEqual([]);
		expect(compose.getRawData('b-2')).toBeUndefined();

		compose.dirty = false;
		compose.attachments = [a];
		expect(compose.attachments).toEqual([a]);
		expect(compose.dirty).toBe(true);
	});

	it('a new compose forgets the previous one’s attachment bytes', () => {
		compose.openNew();
		compose.storeRawData('b-1', new Uint8Array([1]));
		compose.openNew();
		expect(compose.getRawData('b-1')).toBeUndefined();
	});
});

describe('compose — autosave and closing', () => {
	it('asks for an autosave every 10 seconds while open with unsaved changes', () => {
		vi.useFakeTimers();
		const saves = vi.fn();
		window.addEventListener('compose-autosave', saves);
		try {
			compose.openNew();
			vi.advanceTimersByTime(10_000);
			expect(saves).not.toHaveBeenCalled(); // nothing to save yet

			compose.body = 'typing';
			vi.advanceTimersByTime(10_000);
			expect(saves).toHaveBeenCalledTimes(1);

			compose.dismiss();
			vi.advanceTimersByTime(30_000);
			expect(saves).toHaveBeenCalledTimes(1); // stopped once closed
		} finally {
			window.removeEventListener('compose-autosave', saves);
		}
	});

	it('close clears the reading pane; dismiss leaves it', () => {
		compose.openNew();
		compose.close();
		expect(compose.isOpen).toBe(false);
		expect(compose.view).toBe('closed');
		expect(h.clearSelection).toHaveBeenCalledTimes(1);
		expect(h.refreshDraftThreadIndex).not.toHaveBeenCalled();

		compose.openNew();
		compose.dismiss();
		expect(compose.isOpen).toBe(false);
		expect(h.clearSelection).toHaveBeenCalledTimes(1);
	});

	it('closing or dismissing a reopened draft refreshes the drafts index', () => {
		compose.openDraft(email({ id: 'd-1' }));
		compose.close();
		expect(h.refreshDraftThreadIndex).toHaveBeenCalledTimes(1);

		compose.openDraft(email({ id: 'd-2' }));
		compose.dismiss();
		expect(h.refreshDraftThreadIndex).toHaveBeenCalledTimes(2);
	});
});

describe('compose.quotesEncrypted', () => {
	afterEach(() => compose.close?.());

	it('is set when a reply or forward is opened with decrypted content, and only then', () => {
		compose.openReply(email({ subject: 'Plain' }));
		expect(compose.quotesEncrypted).toBe(false);

		compose.openReply(email({ subject: 'Secret' }), 'decrypted text', '<p>decrypted</p>');
		expect(compose.quotesEncrypted).toBe(true);

		compose.openReplyAll(
			email({ subject: 'Secret' }),
			'me@example.test',
			undefined,
			'<p>decrypted</p>'
		);
		expect(compose.quotesEncrypted).toBe(true);

		compose.openForward(email({ subject: 'Secret' }), 'decrypted text');
		expect(compose.quotesEncrypted).toBe(true);

		compose.openForward(email({ subject: 'Plain' }));
		expect(compose.quotesEncrypted).toBe(false);
	});

	// Nearly all mail arrives unencrypted and is only stored encrypted. A reply to it is ordinary
	// mail: asking "send unencrypted?" every time would teach people to click through.
	it('is not set for a message that arrived unencrypted and was only stored encrypted', () => {
		compose.openReply(email({ subject: 'Stored' }), 'decrypted text', '<p>decrypted</p>', false);
		expect(compose.quotesEncrypted).toBe(false);
		compose.openReplyAll(
			email({ subject: 'Stored' }),
			'me@example.test',
			'decrypted text',
			undefined,
			false
		);
		expect(compose.quotesEncrypted).toBe(false);
		compose.openForward(
			email({ subject: 'Stored' }),
			'decrypted text',
			undefined,
			undefined,
			false
		);
		expect(compose.quotesEncrypted).toBe(false);
	});

	it('is set for a message that arrived end-to-end encrypted', () => {
		compose.openReply(email({ subject: 'Secret' }), 'decrypted text', '<p>decrypted</p>', true);
		expect(compose.quotesEncrypted).toBe(true);
		compose.openForward(email({ subject: 'Secret' }), 'decrypted text', undefined, undefined, true);
		expect(compose.quotesEncrypted).toBe(true);
		// "Arrived encrypted" about a message with no decrypted content means nothing.
		compose.openReply(email({ subject: 'Plain' }), undefined, undefined, true);
		expect(compose.quotesEncrypted).toBe(false);
	});

	it('does not carry over into a new message', () => {
		compose.openReply(email({ subject: 'Secret' }), 'decrypted text');
		compose.openNew();
		expect(compose.quotesEncrypted).toBe(false);
	});
});
