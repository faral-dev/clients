import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));

import { generateTitle, sanitizeTitle } from './title.js';
import type { ChatMessage } from './types.js';

/** An SSE response the way the /api/agent/chat proxy streams it. */
function sse(...contents: string[]): Response {
	const lines = contents.map(
		(c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`
	);
	return new Response(lines.join('') + 'data: [DONE]\n\n', {
		headers: { 'Content-Type': 'text/event-stream' }
	});
}

function sentBody(): { model: string; messages: ChatMessage[]; stream: boolean } {
	const [, init] = h.authFetch.mock.calls[0];
	return JSON.parse((init as RequestInit).body as string);
}

describe('generateTitle', () => {
	beforeEach(() => {
		h.authFetch.mockReset();
	});

	it('asks the small model for a title from the first exchange and cleans the answer', async () => {
		h.authFetch.mockResolvedValue(sse('"Reply to ', 'Bob about Q3"', '.'));
		const long = 'x'.repeat(500);
		const messages: ChatMessage[] = [
			{ role: 'system', content: 'You are Amal' },
			{ role: 'user', content: 'Help me answer Bob about the Q3 numbers' },
			{ role: 'assistant', content: long },
			{ role: 'user', content: 'shorter please' },
			{ role: 'assistant', content: 'second answer' }
		];

		expect(await generateTitle(messages)).toBe('Reply to Bob about Q3');

		expect(h.authFetch).toHaveBeenCalledWith(
			'/api/agent/chat',
			expect.objectContaining({ method: 'POST' })
		);
		const body = sentBody();
		expect(body.model).toBe('mistral-small-latest');
		expect(body.stream).toBe(true);
		expect(body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
		expect(body.messages[1].content).toBe('Help me answer Bob about the Q3 numbers');
		// Only a short excerpt of the assistant's reply leaves the device for titling.
		expect(body.messages[2].content).toHaveLength(200);
		expect(JSON.stringify(body)).not.toContain('second answer');
		expect(JSON.stringify(body)).not.toContain('You are Amal');
	});

	it('titles from the user message alone when there is no assistant reply yet', async () => {
		h.authFetch.mockResolvedValue(sse('Lunch plans'));
		expect(await generateTitle([{ role: 'user', content: 'where should we eat?' }])).toBe(
			'Lunch plans'
		);
		expect(sentBody().messages.map((m) => m.role)).toEqual(['system', 'user', 'user']);
	});

	it('returns null without calling the model when there is no user message', async () => {
		expect(await generateTitle([{ role: 'system', content: 'x' }])).toBeNull();
		expect(h.authFetch).not.toHaveBeenCalled();
	});

	it('returns null when the model call fails or answers nothing usable', async () => {
		h.authFetch.mockResolvedValueOnce(
			new Response('{"error":"daily token cap reached"}', { status: 429 })
		);
		expect(await generateTitle([{ role: 'user', content: 'hi' }])).toBeNull();

		h.authFetch.mockRejectedValueOnce(new TypeError('offline'));
		expect(await generateTitle([{ role: 'user', content: 'hi' }])).toBeNull();

		h.authFetch.mockResolvedValueOnce(sse('""', '  '));
		expect(await generateTitle([{ role: 'user', content: 'hi' }])).toBeNull();
	});
});

describe('sanitizeTitle', () => {
	it('trims surrounding whitespace and quotes', () => {
		expect(sanitizeTitle('   "Q3 numbers"   ')).toBe('Q3 numbers');
		expect(sanitizeTitle("'urgent reply'")).toBe('urgent reply');
		expect(sanitizeTitle('“fancy quotes”')).toBe('fancy quotes');
	});

	it('strips a leading "Title:" prefix', () => {
		expect(sanitizeTitle('Title: Q3 strategy')).toBe('Q3 strategy');
		expect(sanitizeTitle('title - meeting tomorrow')).toBe('meeting tomorrow');
		expect(sanitizeTitle('Subject: invoice question')).toBe('invoice question');
	});

	it('takes only the first line when the model adds explanation', () => {
		expect(sanitizeTitle('Q3 numbers\n\nThis title summarizes...')).toBe('Q3 numbers');
	});

	it('strips trailing punctuation', () => {
		expect(sanitizeTitle('Reply to Bob.')).toBe('Reply to Bob');
		expect(sanitizeTitle('Hello world!')).toBe('Hello world');
	});

	it('collapses internal whitespace', () => {
		expect(sanitizeTitle('Q3   strategy\treview')).toBe('Q3 strategy review');
	});

	it('caps length at 60 chars', () => {
		const long = 'a '.repeat(50);
		expect(sanitizeTitle(long).length).toBeLessThanOrEqual(60);
	});

	it('leaves no stray quote when the title is quoted and followed by an explanation', () => {
		expect(sanitizeTitle('"Budget review"\nThis title captures the topic.')).toBe('Budget review');
		expect(sanitizeTitle('“Offsite planning”\r\n\r\nExplanation…')).toBe('Offsite planning');
	});

	it('strips quotes inside a prefix and around trailing punctuation', () => {
		expect(sanitizeTitle('Title: "Q3 budget"')).toBe('Q3 budget');
		expect(sanitizeTitle('"Q3 budget".')).toBe('Q3 budget');
		expect(sanitizeTitle('"Title: Q3 budget."')).toBe('Q3 budget');
	});

	it('returns empty string for empty input (caller treats as no title)', () => {
		expect(sanitizeTitle('')).toBe('');
		expect(sanitizeTitle('   ')).toBe('');
		expect(sanitizeTitle('""')).toBe('');
	});
});
