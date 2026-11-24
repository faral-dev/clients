// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { blockRemoteContent, imageCSP } from './remote-content';

// A message that fetches an image from the sender's server announces that it was opened, by
// whom and how often. Nothing remote loads until the reader asks for it.

describe('blockRemoteContent', () => {
	it('blocks a remote image and counts it', () => {
		const { html, blocked } = blockRemoteContent('<img src="https://tracker.example/pixel.gif">');

		expect(html).not.toContain('tracker.example');
		expect(html).not.toContain('src=');
		expect(blocked).toBe(1);
	});

	it('blocks http and protocol-relative URLs too', () => {
		expect(blockRemoteContent('<img src="http://x.example/a.png">').blocked).toBe(1);
		expect(blockRemoteContent('<img src="//x.example/a.png">').blocked).toBe(1);
	});

	it('leaves inline images alone', () => {
		// They arrived with the message; showing them costs the reader nothing.
		const inline = '<img src="data:image/png;base64,iVBORw0KGgo="><img src="cid:logo@example">';
		const { html, blocked } = blockRemoteContent(inline);

		expect(html).toContain('data:image/png');
		expect(html).toContain('cid:logo@example');
		expect(blocked).toBe(0);
	});

	it('keeps the alt text and the rest of the message', () => {
		const { html } = blockRemoteContent(
			'<p>Hello</p><img src="https://x.example/a.png" alt="A chart" width="400">'
		);

		expect(html).toContain('<p>Hello</p>');
		expect(html).toContain('alt="A chart"');
		expect(html).toContain('width="400"');
	});

	it('blocks a srcset, including when only one candidate is remote', () => {
		const { html, blocked } = blockRemoteContent(
			'<img srcset="https://x.example/a.png 1x, https://x.example/b.png 2x">'
		);
		expect(html).not.toContain('srcset');
		expect(blocked).toBe(1);
	});

	it('blocks a background attribute', () => {
		// The old way of doing background images, and still understood by every renderer.
		const { html, blocked } = blockRemoteContent(
			'<td background="https://x.example/bg.png">x</td>'
		);
		expect(html).not.toContain('x.example');
		expect(blocked).toBe(1);
	});

	it('blocks a background-image in an inline style but keeps the rest of it', () => {
		const { html, blocked } = blockRemoteContent(
			'<div style="color: red; background-image: url(https://x.example/bg.png); padding: 4px">x</div>'
		);

		expect(html).not.toContain('x.example');
		expect(html).toContain('color: red');
		expect(html).toContain('padding: 4px');
		expect(blocked).toBe(1);
	});

	it('blocks a remote url() inside a <style> block', () => {
		const { html, blocked } = blockRemoteContent(
			'<style>.a{background:url("https://x.example/bg.png")}</style><p>hi</p>'
		);

		expect(html).not.toContain('x.example');
		expect(html).toContain('<p>hi</p>');
		expect(blocked).toBe(1);
	});

	it('blocks a remote stylesheet, which could fetch anything', () => {
		const { html, blocked } = blockRemoteContent(
			'<link rel="stylesheet" href="https://x.example/s.css">'
		);
		expect(html).not.toContain('x.example');
		expect(blocked).toBe(1);
	});

	it('blocks a video poster', () => {
		expect(blockRemoteContent('<video poster="https://x.example/p.jpg"></video>').blocked).toBe(1);
	});

	it('counts one per element however many of its attributes were remote', () => {
		const { blocked } = blockRemoteContent(
			'<img src="https://x.example/a.png" srcset="https://x.example/b.png 2x">'
		);
		expect(blocked).toBe(1);
	});

	it('reports nothing blocked for a message with no remote content', () => {
		const { html, blocked } = blockRemoteContent('<p>Just words</p>');
		expect(blocked).toBe(0);
		expect(html).toContain('Just words');
	});

	it('handles an empty body', () => {
		expect(blockRemoteContent('')).toEqual({ html: '', blocked: 0 });
	});

	it('does not mangle an unclosed tag into something else', () => {
		const { html } = blockRemoteContent('<p>one<p>two');
		expect(html).toContain('one');
		expect(html).toContain('two');
	});
});

describe('imageCSP', () => {
	it('allows no remote images while they are blocked', () => {
		const policy = imageCSP(false);
		// The second line of defence: whatever the rewriting above misses still cannot reach
		// the network from inside the frame.
		expect(policy).toContain('img-src data: cid:');
		expect(policy).not.toContain('https:');
		expect(policy).toContain("default-src 'none'");
	});

	it('allows them once the reader has asked for them', () => {
		expect(imageCSP(true)).toContain('img-src data: cid: https: http:');
	});

	it('never allows scripts either way', () => {
		for (const policy of [imageCSP(true), imageCSP(false)]) {
			expect(policy).toContain("default-src 'none'");
			expect(policy).not.toContain('script-src');
		}
	});
});
