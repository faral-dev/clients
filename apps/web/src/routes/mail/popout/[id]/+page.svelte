<script lang="ts">
	import { escapeHtml as escapeLocalizedHtml } from '@faral/i18n';

	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import { getEmail } from '$lib/api/mail.js';
	import { authFetch } from '$lib/api/client.js';
	import { formatRelativeDate } from '$lib/utils/date.js';
	import { plainTextToHTML } from '$lib/utils/sanitize.js';
	import {
		isPGPEncrypted,
		decryptMessage,
		decryptBinaryMessage,
		detectPGPMIME,
		parseMIMEBody,
		looksLikeMIMEMessage
	} from '$lib/vault/openpgp.js';
	import type { Email, EmailAddress } from '$lib/api/types.js';
	import type { Key } from 'openpgp';
	import { verifySignedMail } from '$lib/vault/signature-keys.js';
	import EncryptionMark from '$lib/components/EncryptionMark.svelte';
	import { mailEncryptionMark } from '$lib/utils/mail-encryption.js';
	import { ICON_ATTACHMENT, ICON_REPLY, ICON_REPLY_ALL, ICON_FORWARD } from '$lib/icons.js';
	import { compose } from '$lib/stores/compose.svelte.js';
	import { mail } from '$lib/stores/mail.svelte.js';
	import ComposePanel from '../../ComposePanel.svelte';
	import Toast from '$lib/components/Toast.svelte';
	import { imageCSP } from '$lib/utils/remote-content.js';
	import {
		messageForDisplay,
		readAllowedImages,
		rememberAllowedImages,
		sanitizeMessageHTML
	} from '$lib/utils/message-display.js';

	let email = $state<Email | null>(null);
	let loading = $state(true);
	let error = $state('');
	let decryptedHtml = $state('');
	let decrypting = $state(false);
	let decryptedAttachments = $state<
		Array<{ name: string; type: string; size: number; data: Uint8Array }>
	>([]);

	const emailId = $derived(page.params.id);

	function displayName(addrs: EmailAddress[] | undefined): string {
		if (!addrs?.length) return '';
		return addrs.map((a) => a.name || a.email).join(', ');
	}

	function displayAddresses(addrs: EmailAddress[] | undefined): string {
		if (!addrs?.length) return '';
		return addrs.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ');
	}

	function getRawTextBody(e: Email): string {
		if (!e?.bodyValues || !e.textBody?.length) return '';
		const partId = e.textBody[0].partId;
		return e.bodyValues[partId]?.value ?? '';
	}

	function getHtmlBody(e: Email): string {
		if (!e?.bodyValues || !e.htmlBody?.length) return '';
		const partId = e.htmlBody[0].partId;
		return e.bodyValues[partId]?.value ?? '';
	}

	function isEncrypted(e: Email): boolean {
		return isPGPEncrypted(getRawTextBody(e)) || detectPGPMIME(e.attachments) !== null;
	}

	// Remote images stay out until the reader allows them for this message; the decision is the
	// same one the main viewer remembers.
	let imagesAllowed = $state<Set<string>>(new Set(readAllowedImages()));

	function allowImages(id: string) {
		imagesAllowed = new Set([...imagesAllowed, id]);
		rememberAllowedImages(id);
	}

	function formatFileSize(bytes: number): string {
		if (bytes === 0) return '';
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	}

	/**
	 * Decrypt the message, and check its signature against `senderKeys` when they are given.
	 * `mime` says the content is a whole MIME message (PGP/MIME). Null when the message is
	 * not encrypted in a form this page reads.
	 */
	async function openEncrypted(
		e: Email,
		senderKeys?: Key[]
	): Promise<{ text: string; signatureValid: boolean | null; mime: boolean } | null> {
		const pgpMimeBlobId = detectPGPMIME(e.attachments);
		if (pgpMimeBlobId) {
			const encPart = e.attachments?.find((a) => a.blobId === pgpMimeBlobId);
			const blobName = encPart?.name || 'encrypted.asc';
			const resp = await authFetch(
				`/api/emails/attachments/download/${encodeURIComponent(pgpMimeBlobId)}/${encodeURIComponent(blobName)}`
			);
			if (!resp.ok) throw new Error($i18nText('label.cbcbff78bd154c2bc6c7.0'));
			const rawBytes = new Uint8Array(await resp.arrayBuffer());
			const textContent = new TextDecoder().decode(rawBytes);
			const result = textContent.includes('-----BEGIN PGP MESSAGE-----')
				? await decryptMessage({
						armoredMessage: textContent,
						privateKey: vault.mailPrivateKeys,
						senderPublicKey: senderKeys
					})
				: await decryptBinaryMessage({
						binaryMessage: rawBytes,
						privateKey: vault.mailPrivateKeys,
						senderPublicKey: senderKeys
					});
			return { ...result, mime: true };
		}
		const rawText = getRawTextBody(e);
		if (!isPGPEncrypted(rawText)) return null;
		const result = await decryptMessage({
			armoredMessage: rawText,
			privateKey: vault.mailPrivateKeys,
			senderPublicKey: senderKeys
		});
		return { ...result, mime: false };
	}

	// The sender's signature: true when it holds, false when it does not, null when the
	// message carries none or it was not checked yet. Checked as the main viewer checks it,
	// against the sender's key and the keys their identity vouches for (verifySignedMail).
	let signatureValid = $state<boolean | null>(null);
	let signatureChecked = $state(false);

	async function checkSignature(e: Email) {
		const sender = e.from?.[0]?.email;
		if (!sender) return;
		try {
			const own = sender.toLowerCase() === auth.user?.email?.toLowerCase();
			const verified = await verifySignedMail(sender, own, (keys) => openEncrypted(e, keys));
			if (verified) signatureValid = verified.signatureValid;
		} catch {
			// The check could not run: the message stays without a verified signature.
		} finally {
			signatureChecked = true;
		}
	}

	async function decryptEmail(e: Email) {
		decrypting = true;
		await vault.ensureMailKey();
		if (!vault.mailPrivateKey) {
			decryptedHtml =
				'<p>' + escapeLocalizedHtml($i18nText('htmlLabel.cbcbff78bd154c2bc6c7.1')) + '</p>';
			decrypting = false;
			return;
		}

		try {
			const opened = await openEncrypted(e);
			if (opened) {
				const trimmed = opened.text.trim();
				// A PGP/MIME part, and Stalwart's encryption at rest, both hold a whole MIME
				// message, not a body: parse it before falling back to showing the text.
				if (opened.mime || looksLikeMIMEMessage(trimmed)) {
					const mime = parseMIMEBody(opened.text);
					decryptedAttachments = mime.attachments ?? [];
					decryptedHtml =
						mime.html || (mime.text ? plainTextToHTML(mime.text) : plainTextToHTML(opened.text));
				} else {
					decryptedHtml = trimmed.startsWith('<') ? trimmed : plainTextToHTML(trimmed);
				}
				// Before the sender's key is checked: null for no signature, false for one not checked yet.
				signatureValid = opened.signatureValid;
				void checkSignature(e);
			}
		} catch (err) {
			// Shown as text: an error message is not HTML to render.
			decryptedHtml = plainTextToHTML(
				$i18nText('bound.47d7960f9c8ee51ecf21.0', {
					p0: String(err instanceof Error ? err.message : $i18nText('fallback.context.8'))
				})
			);
		} finally {
			decrypting = false;
		}
	}

	function getBodyHtml(e: Email): string {
		if (isEncrypted(e)) {
			if (decrypting)
				return (
					'<p style="color:var(--color-text-tertiary);">' +
					escapeLocalizedHtml($i18nText('htmlLabel.47d7960f9c8ee51ecf21.1')) +
					'</p>'
				);
			if (decryptedHtml) return sanitizeMessageHTML(decryptedHtml);
			return (
				'<p style="color:var(--color-text-tertiary);">' +
				escapeLocalizedHtml($i18nText('htmlLabel.47d7960f9c8ee51ecf21.2')) +
				'</p>'
			);
		}

		const htmlValue = getHtmlBody(e);
		const textValue = getRawTextBody(e);
		if (htmlValue) return sanitizeMessageHTML(htmlValue);
		if (textValue) return plainTextToHTML(textValue);
		return (
			'<p style="color:var(--color-text-tertiary);">' +
			escapeLocalizedHtml($i18nText('htmlLabel.47d7960f9c8ee51ecf21.3')) +
			'</p>'
		);
	}

	/** The body for the frame: sanitized, without tracking pixels, remote content withheld until allowed. */
	const shown = $derived(
		email
			? messageForDisplay(getBodyHtml(email), imagesAllowed.has(email.id))
			: { html: '', blocked: 0 }
	);

	function htmlToPlainText(html: string): string {
		return html
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<\/p>/gi, '\n')
			.replace(/<\/div>/gi, '\n')
			.replace(/<[^>]+>/g, '')
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&amp;/g, '&')
			.replace(/\n{3,}/g, '\n\n')
			.trim();
	}

	function handleAction(action: 'Reply' | 'Reply All' | 'Forward') {
		if (!email) return;
		const decText = decryptedHtml ? htmlToPlainText(decryptedHtml) : undefined;
		const decHtml = decryptedHtml || undefined;
		// No signature inside the encryption: the message arrived unencrypted (see EmailViewer).
		const arrivedEncrypted = signatureValid != null;
		switch (action) {
			case 'Reply':
				compose.openReply(email, decText, decHtml, arrivedEncrypted);
				break;
			case 'Reply All':
				compose.openReplyAll(email, auth.user?.email ?? '', decText, decHtml, arrivedEncrypted);
				break;
			case 'Forward':
				compose.openForward(
					email,
					decText,
					decHtml,
					decryptedAttachments.length > 0 ? decryptedAttachments : undefined,
					arrivedEncrypted
				);
				break;
		}
	}

	function downloadAttachment(att: { name: string; type: string; data: Uint8Array }) {
		const blob = new Blob([att.data as BlobPart], { type: att.type });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = att.name;
		a.click();
		URL.revokeObjectURL(url);
	}

	onMount(async () => {
		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}

		try {
			// Restore vault from session cookie + load mail context for compose
			await vault.checkStatus();
			await mail.loadMailboxes();
			await Promise.all([mail.loadIdentities(), vault.ensureMailKey()]);

			email = await getEmail(emailId!);
			document.title = `${email.subject || $i18nText('web.routes.mail.popout.id.page.svelte.64c3dd6012')} — Faral`;
			if (isEncrypted(email)) {
				await decryptEmail(email);
			}
		} catch (err) {
			error =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.mail.popout.id.page.svelte.237da4d004');
		} finally {
			loading = false;
		}
	});
</script>

<svelte:head
	><title>{$i18nText('web.routes.mail.popout.id.page.svelte.eb2afee2cc')}</title></svelte:head
>

<div
	class="flex h-screen flex-col"
	style="background-color: var(--color-bg-primary); color: var(--color-text-primary);"
>
	{#if loading}
		<div class="flex flex-1 items-center justify-center">
			<div
				class="h-6 w-6 animate-spin rounded-full border-2 border-transparent"
				style="border-top-color: var(--color-accent);"
			></div>
		</div>
	{:else if error}
		<div class="flex flex-1 items-center justify-center">
			<p style="color: var(--color-danger);">{error}</p>
		</div>
	{:else if email}
		<!-- Header bar with actions -->
		<div
			class="flex items-center gap-2 border-b px-4 py-2"
			style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
		>
			<svg
				class="h-5 w-5 shrink-0"
				fill="none"
				stroke="var(--color-accent)"
				stroke-width="1.5"
				viewBox="0 0 24 24"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75"
				/>
			</svg>
			<span class="text-sm font-medium">Faral Mail</span>

			<div class="ml-4 flex items-center gap-1">
				<button
					onclick={() => handleAction('Reply')}
					class="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/5"
					style="color: var(--color-text-secondary);"
				>
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_REPLY} />
					</svg>
					{$i18nText('web.routes.mail.popout.id.page.svelte.63565cbef9')}
				</button>
				<button
					onclick={() => handleAction('Reply All')}
					class="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/5"
					style="color: var(--color-text-secondary);"
				>
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_REPLY_ALL} />
					</svg>
					{$i18nText('web.routes.mail.popout.id.page.svelte.dc3938f519')}
				</button>
				<button
					onclick={() => handleAction('Forward')}
					class="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/5"
					style="color: var(--color-text-secondary);"
				>
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FORWARD} />
					</svg>
					{$i18nText('web.routes.mail.popout.id.page.svelte.c6111ba756')}
				</button>
			</div>
		</div>

		<!-- Email content -->
		<div class="flex-1 overflow-y-auto">
			<div class="mx-auto max-w-4xl px-8 py-6">
				<!-- Subject -->
				<h1 class="mb-4 text-xl font-semibold" style="color: var(--color-text-primary);">
					{email.subject || $i18nText('web.routes.mail.popout.id.page.svelte.ad24b95ae4')}
				</h1>

				<!-- Sender row -->
				<div class="mb-6 flex items-start gap-3">
					<div
						class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white"
						style="background-color: var(--color-accent);"
					>
						{(email.from?.[0]?.name || email.from?.[0]?.email || '?')[0].toUpperCase()}
					</div>
					<div class="min-w-0 flex-1">
						<div class="flex items-baseline gap-2">
							<span class="text-sm font-semibold" style="color: var(--color-text-primary);">
								{displayName(email.from)}
							</span>
							<span class="text-xs" style="color: var(--color-text-tertiary);">
								{formatRelativeDate(email.receivedAt, $languageLocale)}
							</span>
							{#if isEncrypted(email) && signatureChecked}
								<!-- The same shield as in the main viewer. This window does not look at the recipient packets, so a valid signature shows as PGP. -->
								{@const mark = mailEncryptionMark({
									inSent: false,
									sentEncrypted: false,
									sentPostQuantum: false,
									signatureValid,
									postQuantum: false
								})}
								<EncryptionMark level={mark.level} hint={mark.hint} />
							{/if}
						</div>
						<div class="text-xs" style="color: var(--color-text-secondary);">
							{$i18nText('bound.32402efd8825227190a8.0', {
								p0: String(displayAddresses(email.to))
							})}
							{#if email.cc?.length}
								<br />{$i18nText('bound.32402efd8825227190a8.1', {
									p0: String(displayAddresses(email.cc))
								})}
							{/if}
						</div>
					</div>
				</div>

				<!-- Body -->
				<div class="email-body" style="overflow-x: auto;">
					{#if shown.blocked > 0}
						<!-- Say what was withheld and let the reader have it. -->
						<div
							class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md px-3 py-2 text-sm"
							style="background-color: var(--color-bg-secondary); color: var(--color-text-secondary);"
							role="status"
						>
							<span>
								{shown.blocked === 1
									? $i18nText('web.routes.mail.popout.id.page.svelte.b338b2492b')
									: $i18nText('dynamic.0fd7ebdf8b1ee1b5', { p0: String(shown.blocked) })}
							</span>
							<button
								onclick={() => email && allowImages(email.id)}
								class="shrink-0 cursor-pointer rounded-md border px-2 py-1 text-xs font-medium"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
							>
								{$i18nText('web.routes.mail.popout.id.page.svelte.9b5f057214')}
							</button>
						</div>
					{/if}
					<iframe
						sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
						srcdoc={`<!doctype html><html><head><meta charset="utf-8"/><meta http-equiv="Content-Security-Policy" content="${imageCSP(imagesAllowed.has(email.id))}"/><base target="_blank"/><style>body{margin:0;padding:0;color:${document.documentElement.getAttribute('data-theme') === 'dark' ? '#e8eaf0' : '#111827'};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.5;}img{max-width:100%;height:auto;}hr{border:none!important;border-top:1px solid #e5e7eb!important;height:0!important;margin:16px 0!important;background:none!important;}</style></head><body>${shown.html}</body></html>`}
						title=""
						class="border-0"
						style="height: 0; overflow: hidden; min-width: 100%;"
						scrolling="no"
						onload={(e) => {
							const iframe = e.currentTarget as HTMLIFrameElement;
							const doc = iframe.contentDocument;
							if (doc?.body) {
								iframe.style.height = doc.body.scrollHeight + 2 + 'px';
								doc.querySelectorAll('img').forEach((img) => {
									img.addEventListener('load', () => {
										iframe.style.height = doc.body!.scrollHeight + 2 + 'px';
									});
								});
							}
						}}
					></iframe>
				</div>

				<!-- Attachments (decrypted from PGP/MIME) -->
				{#if decryptedAttachments.length > 0}
					<div class="mt-6 border-t pt-4" style="border-color: var(--color-border-secondary);">
						<div class="mb-2 text-xs font-medium" style="color: var(--color-text-secondary);">
							{$i18nText('count.attachments', { count: decryptedAttachments.length })}
						</div>
						<div class="flex flex-wrap gap-2">
							{#each decryptedAttachments as att}
								<button
									onclick={() => downloadAttachment(att)}
									class="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/5"
									style="border-color: var(--color-border-primary); color: var(--color-text-secondary); background-color: var(--color-bg-secondary);"
								>
									<svg
										class="h-4 w-4 shrink-0"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_ATTACHMENT} />
									</svg>
									<span class="max-w-[200px] truncate">{att.name}</span>
									{#if att.size > 0}
										<span style="color: var(--color-text-tertiary);"
											>{formatFileSize(att.size)}</span
										>
									{/if}
								</button>
							{/each}
						</div>
					</div>
				{/if}

				<!-- JMAP attachments (non-PGP emails) -->
				{#if email.attachments?.length && !isEncrypted(email)}
					<div class="mt-6 border-t pt-4" style="border-color: var(--color-border-secondary);">
						<div class="mb-2 text-xs font-medium" style="color: var(--color-text-secondary);">
							{$i18nText('count.attachments', { count: email.attachments.length })}
						</div>
						<div class="flex flex-wrap gap-2">
							{#each email.attachments as att}
								<a
									href="/api/emails/attachments/download/{encodeURIComponent(
										att.blobId || ''
									)}/{encodeURIComponent(att.name || 'attachment')}"
									target="_blank"
									class="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs no-underline transition-colors hover:bg-black/5 dark:hover:bg-white/5"
									style="border-color: var(--color-border-primary); color: var(--color-text-secondary); background-color: var(--color-bg-secondary);"
								>
									<svg
										class="h-4 w-4 shrink-0"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_ATTACHMENT} />
									</svg>
									<span class="max-w-[200px] truncate"
										>{att.name || $i18nText('web.routes.mail.EmailViewer.svelte.32d7d1a9f4')}</span
									>
								</a>
							{/each}
						</div>
					</div>
				{/if}
			</div>
		</div>
	{/if}

	{#if compose.isOpen}
		<div
			class="border-t"
			style="border-color: var(--color-border-primary); height: 50vh; min-height: 300px;"
		>
			<ComposePanel />
		</div>
	{/if}
</div>
<Toast />
