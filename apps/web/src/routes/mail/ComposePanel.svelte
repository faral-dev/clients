<script lang="ts">
	import { translateHtml } from '@faral/i18n';
	import { escapeHtml as escapeLocalizedHtml } from '@faral/i18n';

	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { unencryptedNotice } from '$lib/utils/mail-encryption.js';
	import { everyRecipientPostQuantum } from '@faral/keys/post-quantum';
	import { accountsStore } from '$lib/stores/accounts.svelte.js';
	import {
		encryptMailboxDraft,
		decryptMailboxDraft,
		encryptMailboxDraftAttachment,
		decryptMailboxDraftAttachment,
		mailboxSigningKey,
		ownCopyKeys
	} from '$lib/vault/draft-crypto.js';
	import DraftDecryptionNotice from '$lib/components/DraftDecryptionNotice.svelte';
	import { compose, stripTrailingSignature } from '$lib/stores/compose.svelte.js';
	import {
		editorCSS,
		editorDocument,
		linkHTML,
		prepareQuote,
		sanitizeEditorHTML
	} from '$lib/utils/compose-editor.js';
	import { signatureText } from '$lib/utils/signature-text.js';
	import {
		buildEditorHTML,
		htmlToText,
		normalizeHTML,
		textToHTML,
		wrapHTMLDocument
	} from './compose-html.js';
	import {
		parseAddresses,
		parseRecipients,
		participantEmail,
		formatRecipients,
		recipientsEqual,
		plaintextSendWarning,
		type PlaintextSendWarning
	} from './compose-recipients.js';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import Select from '@faral/ui/Select.svelte';
	import { formatBytes } from './mail-format.js';
	import { mail } from '$lib/stores/mail.svelte.js';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { authFetch } from '$lib/api/client.js';
	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import type { Participant } from '$lib/api/types.js';
	import AttendeeInput from '$lib/components/AttendeeInput.svelte';
	import { ICON_CLOSE } from '$lib/icons.js';

	import DriveFilePicker from '$lib/components/DriveFilePicker.svelte';
	import { onMount, onDestroy, untrack } from 'svelte';
	import MailToolbar from '$lib/components/rich-text/MailToolbar.svelte';
	import { vault } from '$lib/vault/vault.svelte.js';
	import {
		lookupRecipientKeys,
		getCachedKey,
		type RecipientKeyStatus,
		type RecipientKeyInfo
	} from '$lib/vault/keys.js';
	import { blockedRecipients } from '$lib/vault/blocked-recipient.js';
	import { trustNotice } from '$lib/kms/trust-notice.svelte.js';
	import { encryptMIMEMessage, decryptDraft, detectPGPMIME } from '$lib/vault/openpgp.js';
	import { postQuantumEncryptionKeyIDs } from '@faral/keys/post-quantum';
	import { encryptForPortal } from '$lib/vault/portal-crypto.js';
	import { sealPortalBody } from '$lib/vault/portal-envelope.js';
	import { createPortalMessage, checkPortal } from '$lib/api/portal.js';

	// Portal mode: force secure portal link for non-PGP external recipients
	let portalForced = $state(false);
	// A pending question before a send that is partly unencrypted (see plaintextSendWarning).
	let plaintextWarning = $state<PlaintextSendWarning | null>(null);
	let plaintextConfirmed = false;

	// Auto-decrypt quoted PGP content when replying to encrypted threads
	$effect(() => {
		if (compose.mode === 'reply' || compose.mode === 'replyAll') {
			const thread = mail.selectedThread;
			const isEncryptedThread = thread?.emails?.some(
				(e) =>
					detectPGPMIME(e.attachments) !== null ||
					(e.bodyValues &&
						e.textBody?.length &&
						(e.bodyValues[e.textBody[0].partId]?.value ?? '').includes(
							'-----BEGIN PGP MESSAGE-----'
						))
			);
			if (isEncryptedThread && vault.mailPrivateKey) {
				// Check for PGP/MIME blob reference [PGPMIME:blobId]
				const mimeMatch = compose.body.match(/\[PGPMIME:([^\]]+)\]/);
				if (mimeMatch) {
					const blobId = mimeMatch[1];
					(async () => {
						try {
							const { decryptBinaryMessage, parseMIMEBody } = await import('$lib/vault/openpgp.js');
							const blobUrl = `/api/blobs/${encodeURIComponent(blobId)}`;
							const res = await authFetch(blobUrl);
							if (!res.ok) throw new Error('Failed to fetch blob');
							const data = new Uint8Array(await res.arrayBuffer());
							const result = await decryptBinaryMessage({
								binaryMessage: data,
								privateKey: vault.mailPrivateKeys
							});
							const mime = parseMIMEBody(result.text);
							const content = mime.text || mime.html?.replace(/<[^>]+>/g, '') || '';
							compose.body = compose.body.replace(mimeMatch[0], content);
							{
								const z = getZone('compose');
								if (z) z.innerHTML = textToHTML(compose.body);
							}
							compose.dirty = false;
						} catch {
							compose.body = compose.body.replace(
								mimeMatch[0],
								$i18nText('web.routes.mail.ComposePanel.svelte.8279b34aa3')
							);
							{
								const z = getZone('compose');
								if (z) z.innerHTML = textToHTML(compose.body);
							}
						}
					})();
				}

				// Decrypt inline PGP ciphertext in the quoted original message
				const pgpMatch = compose.body.match(
					/-----BEGIN PGP MESSAGE-----[\s\S]*?-----END PGP MESSAGE-----/
				);
				if (pgpMatch) {
					decryptDraft({ armoredMessage: pgpMatch[0], privateKey: vault.mailPrivateKeys })
						.then((plaintext) => {
							let content = plaintext;
							const t = plaintext.trim();
							if (
								t.startsWith('<') &&
								(t.startsWith('<!') ||
									t.startsWith('<html') ||
									t.startsWith('<p') ||
									t.startsWith('<div'))
							) {
								content = t.replace(/<[^>]+>/g, '');
							} else {
								try {
									const parsed = JSON.parse(plaintext);
									if (parsed && typeof parsed.text === 'string') content = parsed.text;
								} catch {
									/* plain text */
								}
							}
							compose.body = compose.body.replace(pgpMatch[0], content);
							{
								const z = getZone('compose');
								if (z) z.innerHTML = textToHTML(compose.body);
							}
							compose.dirty = false;
						})
						.catch(() => {
							compose.body = compose.body.replace(
								pgpMatch[0],
								$i18nText('web.routes.mail.ComposePanel.svelte.648b60d3ae')
							);
							{
								const z = getZone('compose');
								if (z) z.innerHTML = textToHTML(compose.body);
							}
						});
				}
			}
		}
	});

	let draftSaveError = $state('');
	let draftDecryptError = $state('');
	let draftDecryptAttempt = $state(0);
	$effect(() => {
		const ciphertext = compose.encryptedDraftBody;
		const resourceId = accountsStore.selectedId;
		const revision = compose.revision;
		const editor = editorEl;
		void draftDecryptAttempt; // read so a retry re-runs this effect
		if (compose.mode !== 'draft' || !ciphertext || !editor) return;
		let active = true;
		draftDecryptError = '';
		decryptMailboxDraft(ciphertext, resourceId)
			.then((plaintext) => {
				if (!active || compose.revision !== revision) return;
				const html = sanitizeEditorHTML(plaintext.trim());
				editor.innerHTML = html;
				const zone = editor.querySelector('[data-zone="compose"]') as HTMLElement | null;
				compose.body = zone
					? htmlToText(zone.innerHTML)
					: stripTrailingSignature(html.replace(/<[^>]+>/g, ''));
				editorHTML = html;
				compose.encryptedDraftBody = '';
				compose.dirty = false;
			})
			.catch((error) => {
				if (!active) return;
				draftDecryptError =
					error instanceof Error
						? error.message
						: $i18nText('web.routes.mail.ComposePanel.svelte.be151fc84d');
			});
		return () => {
			active = false;
		};
	});

	// Process forwarded attachments when compose opens with mode=forward.
	// consumePendingForwardAttachments() clears the list so this won't re-trigger.
	{
		let forwardProcessed = false;
		$effect(() => {
			if (compose.view === 'open' && compose.mode === 'forward' && !forwardProcessed) {
				forwardProcessed = true;
				processForwardAttachments();
			}
			if (compose.view === 'closed') forwardProcessed = false;
		});
	}

	let showCcBcc = $state(false);
	let ccBccVisible = $derived(showCcBcc || !!compose.cc || !!compose.bcc);
	let editorMode = $state<'rich' | 'plain'>('rich');
	let editorHTML = $state('');
	let editorIframe = $state<HTMLIFrameElement | null>(null);
	let editorDoc = $state<Document | null>(null);
	let editorEl = $state<HTMLElement | null>(null); // iframe body

	function initIframeEditor() {
		if (!editorIframe) return;
		const doc = editorIframe.contentDocument;
		if (!doc) return;

		doc.open();
		// The policy keeps a quoted original's remote images from loading (see compose-editor.ts).
		doc.write(
			editorDocument(editorCSS(document.documentElement.getAttribute('data-theme') === 'dark'))
		);
		doc.close();

		editorDoc = doc;
		editorEl = doc.body;

		// Sync on input
		doc.body.addEventListener('input', () => syncComposeBodyFromEditor());

		// Ctrl/Cmd + click for links
		doc.body.addEventListener('click', (e) => {
			if ((e.ctrlKey || e.metaKey) && e.target instanceof HTMLAnchorElement) {
				e.preventDefault();
				window.open(e.target.href, '_blank', 'noopener,noreferrer');
			}
		});

		// Auto-link URLs on space/enter
		doc.body.addEventListener('keydown', (e) => {
			if (e.key === ' ' || e.key === 'Enter') {
				const sel = doc.getSelection();
				if (!sel || !sel.isCollapsed || !sel.anchorNode) return;
				const textNode = sel.anchorNode;
				if (textNode.nodeType !== Node.TEXT_NODE) return;
				const text = textNode.textContent ?? '';
				const offset = sel.anchorOffset;
				const before = text.slice(0, offset);
				const match = before.match(/(https?:\/\/\S+)$/);
				if (match) {
					const url = match[1];
					const start = offset - url.length;
					const range = doc.createRange();
					range.setStart(textNode, start);
					range.setEnd(textNode, offset);
					const link = doc.createElement('a');
					link.href = url;
					link.target = '_blank';
					link.rel = 'noopener noreferrer';
					link.textContent = url;
					range.deleteContents();
					range.insertNode(link);
					const after = doc.createTextNode('\u00A0');
					link.parentNode?.insertBefore(after, link.nextSibling);
					sel.collapse(after, 1);
					e.preventDefault();
					syncComposeBodyFromEditor();
				}
			}
		});

		// Paste handling
		doc.body.addEventListener('paste', (e) => {
			const items = e.clipboardData?.items;
			if (items) {
				for (const item of items) {
					if (item.type.startsWith('image/')) {
						e.preventDefault();
						const file = item.getAsFile();
						if (file) {
							const reader = new FileReader();
							reader.onload = () => {
								const dataUrl = reader.result as string;
								// Load image to get natural dimensions, account for HiDPI
								const img = new Image();
								img.onload = () => {
									const dpr = window.devicePixelRatio || 1;
									const realW = Math.round(img.naturalWidth / dpr);
									const realH = Math.round(img.naturalHeight / dpr);
									const maxW = Math.min(realW, (doc.body?.clientWidth ?? 600) - 32);
									const ratio = maxW / realW;
									const w = Math.round(realW * ratio);
									const h = Math.round(realH * ratio);
									doc.execCommand(
										'insertHTML',
										false,
										`<img src="${dataUrl}" width="${w}" height="${h}" style="max-width:100%;height:auto;" /><p><br></p>`
									);
									syncComposeBodyFromEditor();
								};
								img.src = dataUrl;
							};
							reader.readAsDataURL(file);
						}
						return;
					}
				}
			}

			const html = e.clipboardData?.getData('text/html');
			const text = e.clipboardData?.getData('text/plain') ?? '';
			if (html) {
				e.preventDefault();
				doc.execCommand('insertHTML', false, sanitizeEditorHTML(html, { styles: 'none' }));
			} else if (/^https?:\/\/\S+$/i.test(text.trim())) {
				e.preventDefault();
				doc.execCommand('insertHTML', false, linkHTML(text.trim()));
			}
			syncComposeBodyFromEditor();
		});

		// Outlook-style image resize with 8 handles
		let selectedImg: HTMLImageElement | null = null;
		let overlay: HTMLElement | null = null;
		let dragHandle: string | null = null;
		let dragStartX = 0;
		let dragStartW = 0;
		let dragStartH = 0;

		function removeOverlay() {
			if (overlay) {
				overlay.remove();
				overlay = null;
			}
			selectedImg = null;
		}

		function positionOverlay() {
			if (!overlay || !selectedImg) return;
			overlay.style.top = selectedImg.offsetTop - 1 + 'px';
			overlay.style.left = selectedImg.offsetLeft - 1 + 'px';
			overlay.style.width = selectedImg.offsetWidth + 2 + 'px';
			overlay.style.height = selectedImg.offsetHeight + 2 + 'px';
		}

		function showOverlay(img: HTMLImageElement) {
			removeOverlay();
			selectedImg = img;
			if (!doc) return;

			const el = doc.createElement('div');
			el.className = 'img-select-overlay';
			const handles = ['nw', 'ne', 'sw', 'se'];
			for (const h of handles) {
				const handle = doc.createElement('div');
				handle.className = 'img-handle ' + h;
				handle.setAttribute('data-handle', h);
				el.appendChild(handle);
			}
			img.parentElement?.appendChild(el);
			overlay = el;
			positionOverlay();
		}

		doc.body.addEventListener('mousedown', (e: MouseEvent) => {
			const target = e.target as HTMLElement;

			// Handle drag start
			if (target.classList?.contains('img-handle') && selectedImg) {
				e.preventDefault();
				e.stopPropagation();
				dragHandle = target.getAttribute('data-handle');
				dragStartX = e.clientX;
				dragStartW = selectedImg.offsetWidth;
				dragStartH = selectedImg.offsetHeight;
				return;
			}

			// Click on image — select it
			if (
				target instanceof doc.defaultView!.HTMLImageElement &&
				!target.closest('[data-zone="quoted"]') &&
				!target.closest('[data-zone="signature"]')
			) {
				e.preventDefault();
				showOverlay(target);
				return;
			}

			// Click elsewhere — deselect
			removeOverlay();
		});

		doc.addEventListener('mousemove', (e: MouseEvent) => {
			if (!dragHandle || !selectedImg) return;
			e.preventDefault();
			const dx = e.clientX - dragStartX;
			const ratio = dragStartH / dragStartW;

			let newW = dragStartW;
			let newH = dragStartH;

			if (dragHandle === 'se' || dragHandle === 'ne') {
				newW = Math.max(30, dragStartW + dx);
			} else if (dragHandle === 'nw' || dragHandle === 'sw') {
				newW = Math.max(30, dragStartW - dx);
			}
			newH = Math.round(newW * ratio);

			selectedImg.style.width = newW + 'px';
			selectedImg.style.height = newH + 'px';
			selectedImg.setAttribute('width', String(newW));
			selectedImg.setAttribute('height', String(newH));
			positionOverlay();
		});

		doc.addEventListener('mouseup', () => {
			if (dragHandle) {
				dragHandle = null;
				syncComposeBodyFromEditor();
			}
		});

		// Remove overlay on keyboard (Escape, Delete)
		doc.addEventListener('keydown', (e: KeyboardEvent) => {
			if (!selectedImg) return;
			if (e.key === 'Escape') {
				removeOverlay();
			}
			if (e.key === 'Delete' || e.key === 'Backspace') {
				e.preventDefault();
				selectedImg.remove();
				removeOverlay();
				syncComposeBodyFromEditor();
			}
		});

		// Auto-resize iframe to content height
		const resizeObserver = new ResizeObserver(() => {
			if (editorIframe && doc.body) {
				editorIframe.style.height = Math.max(56, doc.body.scrollHeight) + 'px';
			}
		});
		resizeObserver.observe(doc.body);
	}
	let fileInput = $state<HTMLInputElement | null>(null);
	let pendingUploads = $state<Array<{ id: string; name: string }>>([]);
	let dragDepth = $state(0);
	let isDragActive = $state(false);
	let toRecipients = $state<Participant[]>([]);
	let ccRecipients = $state<Participant[]>([]);
	let bccRecipients = $state<Participant[]>([]);

	// Vault key status for recipients (only active in vault mode)
	let recipientKeyMap = $state<Record<string, RecipientKeyStatus>>({});
	let recipientKeyInfoMap = $state<Map<string, RecipientKeyInfo>>(new Map());
	// Which recipients get a post-quantum encrypted message: their key has the ML-KEM subkey.
	let recipientPostQuantum = $derived(
		Object.fromEntries([...recipientKeyInfoMap].map(([email, info]) => [email, !!info.postQuantum]))
	);
	let portalPassphrases = $state<Record<string, { passphrase: string; confirm: string }>>({});
	// Track which portal recipients already have an existing portal (passphrase auto-decrypted from vault).
	let existingPortals = $state<
		Record<string, { token: string; keySalt: string; passphrase?: string }>
	>({});
	let portalRecipientEmails = $derived(
		Object.entries(recipientKeyMap)
			.filter(([, s]) => s === 'portal')
			.map(([e]) => e)
	);
	let newPortalRecipientEmails = $derived(portalRecipientEmails.filter((e) => !existingPortals[e]));
	let hasPortalRecipients = $derived(portalRecipientEmails.length > 0);
	let hasBlockedRecipients = $derived(Object.values(recipientKeyMap).some((s) => s === 'blocked'));
	// Recipients whose key lookup failed (network or server), as opposed to having no key. Their
	// mail would go out unencrypted, so sending waits until the lookup succeeds.
	let lookupErrorEmails = $derived(
		Object.entries(recipientKeyMap)
			.filter(([, s]) => s === 'error')
			.map(([e]) => e)
	);

	/** Each recipient that blocks the send, with one sentence about why and what to do. */
	let blockedList = $derived(blockedRecipients(recipientKeyInfoMap.values()));

	// The explanation of a refusal offers "They confirmed it". When it closes, the recipients
	// that were blocked are looked up again, so an accepted one becomes usable without typing
	// the address again. A lookup that is still refused comes from the cache and reports nothing.
	let noticeWasOpen = false;
	$effect(() => {
		const open = trustNotice.current !== null;
		if (noticeWasOpen && !open) {
			void untrack(() => relookup(blockedList.map((b) => b.email)));
		}
		noticeWasOpen = open;
	});

	/** Look up the failed recipients again and fold the results in. */
	function retryFailedLookups() {
		return relookup(lookupErrorEmails);
	}

	/** Look up these recipients again and fold the results in. */
	async function relookup(failed: string[]) {
		if (failed.length === 0) return;
		const results = await lookupRecipientKeys(failed);
		const statuses = { ...recipientKeyMap };
		const infos = new Map(recipientKeyInfoMap);
		for (const [email, info] of results) {
			if (!(email in statuses)) continue; // removed while the lookup ran
			statuses[email] = info.status;
			infos.set(email, info);
		}
		recipientKeyMap = statuses;
		recipientKeyInfoMap = infos;
	}
	let allKeysResolved = $derived(
		Object.keys(recipientKeyMap).length > 0 &&
			Object.values(recipientKeyMap).every((s) => s !== 'loading')
	);
	type FontOption = 'hanken' | 'arial' | 'helvetica' | 'georgia' | 'times' | 'courier';
	const FONT_OPTIONS: { value: FontOption; label: string }[] = [
		{ value: 'hanken', label: 'Hanken Grotesk' },
		{ value: 'arial', label: 'Arial' },
		{ value: 'helvetica', label: 'Helvetica' },
		{ value: 'georgia', label: 'Georgia' },
		{ value: 'times', label: 'Times New Roman' },
		{ value: 'courier', label: 'Courier New' }
	];
	let selectedFont = $state<FontOption>('hanken');
	const FONT_FAMILY_MAP: Record<FontOption, string> = {
		hanken:
			'Hanken Grotesk, -apple-system, BlinkMacSystemFont, Segoe UI, Helvetica, Arial, sans-serif',
		arial: 'Arial, Helvetica, sans-serif',
		helvetica: 'Helvetica, Arial, sans-serif',
		georgia: 'Georgia, serif',
		times: 'Times New Roman, serif',
		courier: 'Courier New, monospace'
	};

	const modeLabels: Record<string, string> = $derived({
		new: $i18nText('web.routes.mail.ComposePanel.svelte.e829a3248e'),
		reply: $i18nText('web.routes.mail.ComposePanel.svelte.674c8d991d'),
		replyAll: $i18nText('web.routes.mail.ComposePanel.svelte.43cfaf3270'),
		forward: $i18nText('web.routes.mail.ComposePanel.svelte.fcd5e33542'),
		draft: $i18nText('web.routes.mail.ComposePanel.svelte.6a66f8a782')
	});
	let suppressAutoSave = false;

	function normalizeMailboxRole(role?: string | null): string {
		return role?.trim().toLowerCase() ?? '';
	}

	function findMailboxByRole(role: string) {
		const target = normalizeMailboxRole(role);
		return mail.mailboxes.find((m) => normalizeMailboxRole(m.role) === target);
	}

	function updateToRecipients(next: Participant[]) {
		toRecipients = next;
		compose.to = formatRecipients(next);
	}

	function updateCCRecipients(next: Participant[]) {
		ccRecipients = next;
		compose.cc = formatRecipients(next);
	}

	function updateBCCRecipients(next: Participant[]) {
		bccRecipients = next;
		compose.bcc = formatRecipients(next);
	}

	$effect(() => {
		const parsed = parseRecipients(compose.to);
		if (!recipientsEqual(parsed, toRecipients)) {
			toRecipients = parsed;
		}
	});

	$effect(() => {
		const parsed = parseRecipients(compose.cc);
		if (!recipientsEqual(parsed, ccRecipients)) {
			ccRecipients = parsed;
		}
	});

	$effect(() => {
		const parsed = parseRecipients(compose.bcc);
		if (!recipientsEqual(parsed, bccRecipients)) {
			bccRecipients = parsed;
		}
	});

	// Always look up recipient PGP keys when vault is unlocked
	$effect(() => {
		const allEmails = [
			...toRecipients.map((r) => participantEmail(r)),
			...ccRecipients.map((r) => participantEmail(r)),
			...bccRecipients.map((r) => participantEmail(r))
		]
			.filter(Boolean)
			.map((e) => e.toLowerCase());

		if (allEmails.length === 0) {
			recipientKeyMap = {};
			recipientKeyInfoMap = new Map();
			return;
		}

		// Set loading state for emails not yet cached (avoid reading recipientKeyMap to prevent reactive loop)
		const loadingMap: Record<string, RecipientKeyStatus> = {};
		for (const e of allEmails) loadingMap[e] = getCachedKey(e)?.status ?? 'loading';
		recipientKeyMap = loadingMap;

		// Look up keys in background (results are cached, so repeated calls are cheap)
		void lookupRecipientKeys(allEmails).then((results) => {
			const statusMap: Record<string, RecipientKeyStatus> = {};
			for (const [email, info] of results) statusMap[email] = info.status;
			recipientKeyMap = statusMap;
			recipientKeyInfoMap = results;

			// Check for existing portals for any portal recipients.
			const portalEmails = Object.entries(statusMap)
				.filter(([, s]) => s === 'portal')
				.map(([e]) => e);
			for (const email of portalEmails) {
				if (existingPortals[email]) continue; // already checked
				checkPortal(email)
					.then(async (res) => {
						if (res.exists && res.token) {
							// Fetch the portal salt so we can encrypt with existing key.
							const msgRes = await fetch(`/api/portal/${encodeURIComponent(res.token)}/messages`);
							const data = (await msgRes.json()) as { keySalt?: string };
							if (!data.keySalt) return;

							const entry: { token: string; keySalt: string; passphrase?: string } = {
								token: res.token!,
								keySalt: data.keySalt
							};

							// Auto-decrypt the passphrase using vault private key.
							if (res.encryptedPassphrase && vault.privateKey) {
								try {
									const { decryptDraft } = await import('$lib/vault/openpgp.js');
									entry.passphrase = await decryptDraft({
										armoredMessage: res.encryptedPassphrase,
										privateKey: vault.privateKey
									});
								} catch {
									// Decryption failed — user will need to enter manually
								}
							}

							existingPortals[email] = entry;
							existingPortals = existingPortals;
						}
					})
					.catch(() => {});
			}
		});
	});

	let selectedIdentityIndex = $state(0);

	function getIdentity(): { id: string; name: string; email: string } | null {
		if (accountsStore.selectedId) {
			const account = accountsStore.selected;
			if (account?.id !== accountsStore.selectedId || !account.address) return null;
			// The submission endpoint resolves the real JMAP identity after checking send_as.
			return { id: '', name: account.name, email: account.address };
		}
		const idents = mail.identities ?? [];
		if (idents.length > 0) return idents[selectedIdentityIndex] ?? idents[0];
		// Fallback: construct from auth session
		const user = auth.user;
		if (user?.email) {
			const local = user.email.split('@')[0] ?? '';
			return { id: '', name: local, email: user.email };
		}
		return null;
	}

	// Smart reply: auto-select the identity that matches the original email's recipient
	$effect(() => {
		if (compose.mode === 'reply' || compose.mode === 'replyAll') {
			const email = mail.selectedEmail;
			if (email) {
				const toAddrs = (email.to ?? []).map((a: { email?: string }) => a.email?.toLowerCase());
				const ccAddrs = (email.cc ?? []).map((a: { email?: string }) => a.email?.toLowerCase());
				const allRecipient = [...toAddrs, ...ccAddrs];
				const matchIdx = (mail.identities ?? []).findIndex((id: { email: string }) =>
					allRecipient.includes(id.email.toLowerCase())
				);
				if (matchIdx >= 0) selectedIdentityIndex = matchIdx;
			}
		}
	});

	// --- Signature injection ---
	let loadedSignatures = $state<Map<string | 'default', { html: string; text: string }>>(new Map());

	// Load signatures on mount — inject into editor once loaded
	async function loadComposeSignatures() {
		try {
			const { listSignatures } = await import('$lib/api/signatures.js');
			const { decryptSignature } = await import('$lib/vault/settings-crypto.js');
			const sigs = await listSignatures();
			const map = new Map<string | 'default', { html: string; text: string }>();
			for (const sig of sigs) {
				try {
					const content = await decryptSignature(sig.encryptedData);
					map.set(sig.aliasId ?? 'default', content);
				} catch (err) {
					console.error('[compose] decrypt sig failed:', sig.id, err);
				}
			}
			loadedSignatures = map;
			// The $effect on activeSignatureHtml will update the signature zone reactively
		} catch (err) {
			console.error('[compose] loadComposeSignatures failed:', err);
		}
	}

	// Get the signature for the current identity.
	// Signatures are keyed by Faral alias UUID or 'default' for the primary address.
	// We check each loaded signature's alias email against the selected identity.
	let loadedAliases = $state<Array<{ id: string; alias: string }>>([]);

	async function loadComposeAliases() {
		try {
			const { listAliases } = await import('$lib/api/aliases.js');
			loadedAliases = await listAliases();
		} catch {
			/* no aliases */
		}
	}

	function getSignatureForIdentity(): { html: string; text: string } | null {
		if (loadedSignatures.size === 0) return null;
		const ident = getIdentity();
		if (!ident) return loadedSignatures.get('default') ?? null;

		// Check if identity matches an alias — look up by alias email → alias UUID → signature
		const alias = loadedAliases.find((a) => a.alias.toLowerCase() === ident.email.toLowerCase());
		if (alias) {
			const aliasSig = loadedSignatures.get(alias.id);
			if (aliasSig) return aliasSig;
		}

		// Fall back to default (primary address)
		return loadedSignatures.get('default') ?? null;
	}

	let quotedHtmlContent = $state('');
	let quotedHtmlSanitized = $state('');

	// Signature is rendered outside TipTap as a read-only preview.
	// It gets included in the email HTML at send time.
	let activeSignatureHtml = $derived(sanitizeEditorHTML(getSignatureForIdentity()?.html ?? ''));

	// --- Zone-based editor architecture ---

	function getZone(zone: 'compose' | 'signature' | 'quoted'): HTMLElement | null {
		return editorDoc?.body?.querySelector(`[data-zone="${zone}"]`) ?? null;
	}

	function getComposeHTML(): string {
		return getZone('compose')?.innerHTML ?? '';
	}

	function setEditorFromComposeBody() {
		if (!editorEl || !editorDoc) return;
		// Drafts loaded via openDraft have already had their inline signature
		// stripped (stripTrailingSignature) so we treat them like new-mode:
		// signature lives in its own zone, not in compose.body.
		const sig = activeSignatureHtml;

		if (compose.htmlBody && (compose.mode === 'new' || compose.mode === 'draft')) {
			// New compose pre-filled with rich body (e.g. Amal's openWithDraft
			// or revise_draft on a reopened draft): the HTML goes in the body
			// slot, signature stays beneath it, no quoted block. Distinct from
			// reply/forward where htmlBody is the original message kept below
			// the user's new reply.
			quotedHtmlContent = '';
			quotedHtmlSanitized = '';
			editorEl.innerHTML = buildEditorHTML(sanitizeEditorHTML(compose.htmlBody), sig, '');
		} else if (compose.htmlBody) {
			quotedHtmlSanitized = prepareQuote(compose.htmlBody);
			quotedHtmlContent = quotedHtmlSanitized;
			editorEl.innerHTML = buildEditorHTML('<p><br></p>', sig, quotedHtmlSanitized);
		} else if (compose.encryptedDraftBody) {
			// Draft: show placeholder, $effect will decrypt and set content
			editorEl.innerHTML = buildEditorHTML(
				'<p><em>' +
					escapeLocalizedHtml($i18nText('htmlLabel.78e26e42d513ab0ba49e.0')) +
					'</em></p>',
				'',
				''
			);
			quotedHtmlContent = '';
			quotedHtmlSanitized = '';
		} else {
			const content = textToHTML(compose.body);
			quotedHtmlContent = '';
			quotedHtmlSanitized = '';
			editorEl.innerHTML = buildEditorHTML(content || '<p><br></p>', sig, '');
		}
		editorHTML = editorEl.innerHTML;

		// Focus cursor at start of compose zone
		const composeZone = getZone('compose');
		if (composeZone && editorDoc) {
			const sel = editorDoc.getSelection();
			const range = editorDoc.createRange();
			range.selectNodeContents(composeZone);
			range.collapse(true);
			sel?.removeAllRanges();
			sel?.addRange(range);
		}
	}

	// Reactively update signature zone when identity or signatures change.
	// Applies to drafts too: openDraft strips the inline signature so the
	// zone is the canonical source. Skip while a PGP draft is still
	// decrypting — the placeholder editor doesn't represent the real body.
	$effect(() => {
		const html = activeSignatureHtml;
		if (compose.encryptedDraftBody) return;
		const zone = editorDoc?.body?.querySelector('[data-zone="signature"]');
		if (zone) zone.innerHTML = html;
	});

	// Re-sync the editor whenever an external open*() method bumps the
	// revision counter (e.g. agentStore.openDraftInCompose for a second
	// AI proposal). The mount-time setEditorFromComposeBody only runs once,
	// so without this hook the editor keeps the previous body. Skipped on
	// the very first revision increment — initEditor handles that.
	let lastSyncedRevision = $state(0);
	$effect(() => {
		const rev = compose.revision;
		if (!editorEl || !editorDoc) return;
		if (rev === lastSyncedRevision) return;
		lastSyncedRevision = rev;
		draftSaveError = '';
		setEditorFromComposeBody();
	});

	function cleanupOverlay() {
		editorDoc?.querySelectorAll('.img-select-overlay').forEach((el) => el.remove());
	}

	function syncComposeBodyFromEditor() {
		const html = getComposeHTML();
		editorHTML = editorEl?.innerHTML ?? '';
		compose.body = htmlToText(html);
		compose.dirty = true;
	}

	function getFullHTML(): string {
		return editorEl?.innerHTML ?? editorHTML;
	}

	/** Strip data-zone wrappers for clean send HTML — reads from iframe DOM */
	function getSendHTML(): string {
		if (!editorEl) return editorHTML;
		const zones = editorEl.querySelectorAll('[data-zone]');
		if (zones.length === 0) return editorEl.innerHTML;
		let html = '';
		for (const zone of zones) {
			html += zone.innerHTML;
		}
		return html;
	}

	function toggleEditorMode(mode: 'rich' | 'plain') {
		if (mode === editorMode) return;
		if (mode === 'plain') {
			syncComposeBodyFromEditor();
			editorMode = 'plain';
			return;
		}
		editorMode = 'rich';
		if (!editorDoc) initEditor();
		setEditorFromComposeBody();
	}

	function execCmd(cmd: string, value?: string) {
		if (editorMode !== 'rich' || !editorDoc || !editorEl) return;
		editorEl.focus();
		editorDoc.execCommand(cmd, false, value);
		syncComposeBodyFromEditor();
	}

	function applyFont(font: FontOption) {
		execCmd('fontName', FONT_FAMILY_MAP[font]);
		selectedFont = font;
	}

	interface InlineImage {
		cid: string;
		filename: string;
		contentType: string;
		data: Uint8Array;
		blobId?: string;
	}

	/**
	 * Extract base64 data URL images from HTML, upload as blobs,
	 * replace src with cid: references. Returns modified HTML + inline images.
	 */
	async function extractInlineImages(
		html: string
	): Promise<{ html: string; inlineImages: InlineImage[] }> {
		const inlineImages: InlineImage[] = [];
		let resultHtml = html;

		// Find all data URL images using regex on the HTML string
		// Use a simple approach: find each data:image src, extract it, replace with CID
		const re = /src="(data:(image\/[^;]+);base64,([^"]+))"/gi;
		const replacements: Array<{ dataUrl: string; cid: string }> = [];
		let m: RegExpExecArray | null;
		let idx = 0;

		// Collect all matches first (can't modify string while iterating)
		const found: Array<{ dataUrl: string; contentType: string; base64: string }> = [];
		while ((m = re.exec(html)) !== null) {
			found.push({ dataUrl: m[1], contentType: m[2], base64: m[3] });
		}

		for (const img of found) {
			const cid = `${crypto.randomUUID()}@faral.io`;
			const ext = img.contentType.split('/')[1] || 'png';
			const filename = `inline-image-${idx + 1}.${ext}`;
			idx++;

			const binary = Uint8Array.from(atob(img.base64), (c) => c.charCodeAt(0));

			// Upload shared blobs with the resource key, including inline images.
			// Always encrypted. Without a key the encryption throws and nothing is uploaded.
			const encryptedBlob = await encryptMailboxDraftAttachment(binary, accountsStore.selectedId);
			const uploaded = await mail.uploadAttachment(
				new File([encryptedBlob], filename, { type: img.contentType })
			);
			compose.storeRawData(uploaded.blobId, binary);

			replacements.push({ dataUrl: img.dataUrl, cid });

			inlineImages.push({
				cid,
				filename,
				contentType: img.contentType,
				data: binary,
				blobId: uploaded.blobId
			});
		}

		// Replace data URLs with CID references in the HTML string
		for (const r of replacements) {
			resultHtml = resultHtml.replace(`src="${r.dataUrl}"`, `src="cid:${r.cid}"`);
		}

		return { html: resultHtml, inlineImages };
	}

	function getBodyPayload(): { textBody: string; htmlBody?: string } {
		if (editorMode === 'plain') {
			return { textBody: compose.body, htmlBody: undefined };
		}
		cleanupOverlay();
		syncComposeBodyFromEditor();
		const fullHTML = getFullHTML();
		const htmlBody = wrapHTMLDocument(normalizeHTML(fullHTML));

		// Build plain text with proper signature separator
		let textBody = htmlToText(getComposeHTML());
		const sigZone = getZone('signature');
		const sigContent = sigZone?.innerHTML?.trim();
		if (sigContent) {
			textBody += '\n\n-- \n' + signatureText(sigContent);
		}
		if (quotedHtmlContent) {
			textBody += '\n\n' + htmlToText(quotedHtmlContent);
		}

		return { textBody, htmlBody };
	}

	let attachMenuOpen = $state(false);
	let attachMenuPos = $state({ x: 0, y: 0 });

	function openAttachmentPicker() {
		fileInput?.click();
		attachMenuOpen = false;
	}

	function toggleAttachMenu(e?: MouseEvent) {
		if (attachMenuOpen) {
			attachMenuOpen = false;
			return;
		}
		if (e) {
			const btn = (e.target as HTMLElement).closest('button');
			if (btn) {
				const rect = btn.getBoundingClientRect();
				attachMenuPos = { x: rect.left, y: rect.bottom + 4 };
			}
		}
		attachMenuOpen = true;
	}

	async function attachFromDrive() {
		attachMenuOpen = false;
		drivePickerOpen = true;
	}

	let drivePickerOpen = $state(false);

	async function handleDriveFileSelected(file: {
		id: string;
		name: string;
		blobId: string;
		size: number;
		type?: string | null;
	}) {
		drivePickerOpen = false;
		const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		pendingUploads = [...pendingUploads, { id: uploadId, name: file.name }];
		try {
			// Download the encrypted file from Drive and decrypt it client-side
			const { readDriveFileById } = await import('$lib/vault/drive-files.js');
			const decryptedBlob = await readDriveFileById(file.id);
			const rawData = new Uint8Array(await decryptedBlob.arrayBuffer());

			await uploadAttachmentEncrypted(rawData, file.name, file.type || 'application/octet-stream');
		} catch (err) {
			toast.error(
				$i18nText('bound.48ef264cf321dfd12841.0', {
					p0: String(file.name),
					p1: String(
						err instanceof Error
							? err.message
							: $i18nText('web.routes.mail.EmailViewer.svelte.62b8f3bb53')
					)
				})
			);
		} finally {
			pendingUploads = pendingUploads.filter((u) => u.id !== uploadId);
		}
	}

	function hasDraggedFiles(event: DragEvent): boolean {
		return Array.from(event.dataTransfer?.types ?? []).includes('Files');
	}

	/** Encrypt raw data (if vault active), upload to server, store raw data in memory. */
	async function uploadAttachmentEncrypted(rawData: Uint8Array, name: string, contentType: string) {
		// Always encrypted. Without a key the encryption throws and nothing is uploaded: an
		// attachment never reaches the server readable.
		const encryptedBlob = await encryptMailboxDraftAttachment(rawData, accountsStore.selectedId);
		const uploaded = await mail.uploadAttachment(
			new File([encryptedBlob], name, { type: contentType })
		);
		compose.storeRawData(uploaded.blobId, rawData);
		compose.addAttachment({
			blobId: uploaded.blobId,
			name: name,
			size: rawData.byteLength,
			contentType: uploaded.contentType
		});
	}

	async function uploadFiles(files: File[]) {
		if (files.length === 0) return;

		for (const file of files) {
			const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
			pendingUploads = [...pendingUploads, { id: uploadId, name: file.name }];
			try {
				const rawData = new Uint8Array(await file.arrayBuffer());
				await uploadAttachmentEncrypted(
					rawData,
					file.name,
					file.type || 'application/octet-stream'
				);
			} catch (err) {
				toast.error(
					$i18nText('bound.48ef264cf321dfd12841.1', {
						p0: String(file.name),
						p1: String(
							err instanceof Error
								? err.message
								: $i18nText('web.routes.mail.EmailViewer.svelte.62b8f3bb53')
						)
					})
				);
			} finally {
				pendingUploads = pendingUploads.filter((upload) => upload.id !== uploadId);
			}
		}
	}

	async function handleAttachmentSelection(event: Event) {
		const target = event.currentTarget as HTMLInputElement;
		const files = target.files ? Array.from(target.files) : [];
		target.value = '';
		await uploadFiles(files);
	}

	function handleDragEnter(event: DragEvent) {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		dragDepth += 1;
		isDragActive = true;
	}

	function handleDragOver(event: DragEvent) {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = 'copy';
		}
	}

	function handleDragLeave(event: DragEvent) {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		dragDepth = Math.max(0, dragDepth - 1);
		if (dragDepth === 0) {
			isDragActive = false;
		}
	}

	async function handleDrop(event: DragEvent) {
		if (!hasDraggedFiles(event)) return;
		event.preventDefault();
		dragDepth = 0;
		isDragActive = false;
		const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
		await uploadFiles(files);
	}

	function removeAttachment(blobId: string) {
		compose.removeAttachment(blobId);
	}

	function initEditor() {
		initIframeEditor();
	}

	async function refreshSentConversation(emailId: string) {
		const maxAttempts = 5;
		for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
			try {
				await mail.selectEmail(emailId);
				return;
			} catch {
				if (attempt === maxAttempts - 1) throw new Error('sent message not visible yet');
				await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
			}
		}
	}

	async function waitForDraftSaveIdle(maxMs = 2000) {
		const startedAt = Date.now();
		while (compose.saving && Date.now() - startedAt < maxMs) {
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}

	async function discardDraft() {
		if (!compose.draftId) return;
		try {
			await mail.destroyEmail(compose.draftId);
			await mail.loadMailboxes();
			const selectedMailbox = mail.mailboxes.find((m) => m.id === mail.selectedMailboxId);
			if (normalizeMailboxRole(selectedMailbox?.role) === 'drafts') {
				await mail.loadEmails();
			}
			toast.success($i18nText('web.routes.mail.ComposePanel.svelte.6df9095430'));
			compose.close();
		} catch {
			toast.error($i18nText('web.routes.mail.ComposePanel.svelte.f46b44eff2'));
		}
	}

	async function handleSend() {
		if (compose.encryptedDraftBody) return;
		if (pendingUploads.length > 0) {
			toast.warning($i18nText('web.routes.mail.ComposePanel.svelte.82626fa134'));
			return;
		}

		const toAddrs = parseAddresses(compose.to);
		if (toAddrs.length === 0) {
			toast.warning($i18nText('web.routes.mail.ComposePanel.svelte.6916f37c81'));
			return;
		}

		// E2EE guards
		{
			if (hasBlockedRecipients) {
				toast.error(
					blockedList[0]?.text ?? $i18nText('web.routes.mail.ComposePanel.svelte.c20f1f2047')
				);
				return;
			}
			if (!allKeysResolved) {
				toast.warning($i18nText('web.routes.mail.ComposePanel.svelte.362ffa835d'));
				return;
			}
			if (lookupErrorEmails.length > 0) {
				// Encrypt or fail: a recipient whose key couldn't be checked is not sent plaintext.
				toast.error(
					$i18nText('dynamic.282d6363efac1097', { p0: String(lookupErrorEmails.join(', ')) })
				);
				void retryFailedLookups();
				return;
			}
			if (portalForced && hasPortalRecipients) {
				// Only validate passphrases for NEW portal recipients (existing portals reuse the same key).
				for (const email of newPortalRecipientEmails) {
					const entry = portalPassphrases[email];
					if (!entry?.passphrase) {
						toast.warning($i18nText('dynamic.af104b5c7d5b31ff', { p0: String(email) }));
						return;
					}
					if (entry.passphrase !== entry.confirm) {
						toast.warning($i18nText('dynamic.3fee67aeefe858fd', { p0: String(email) }));
						return;
					}
					if (entry.passphrase.length < 8) {
						toast.warning($i18nText('dynamic.69194c1ca497814a', { p0: String(email) }));
						return;
					}
				}
			}

			// Part of this message would leave unencrypted where the user has reason to expect
			// otherwise. Ask once; the answer holds for this send only.
			const warning = plaintextSendWarning({
				statuses: recipientKeyMap,
				portalForced,
				quotesEncrypted: compose.quotesEncrypted
			});
			if (warning && !plaintextConfirmed) {
				plaintextWarning = warning;
				return;
			}
			plaintextConfirmed = false;
		}

		const identity = getIdentity();
		if (!identity) {
			toast.error($i18nText('web.routes.mail.ComposePanel.svelte.1a4be6b219'));
			return;
		}

		const draftsMailbox = findMailboxByRole('drafts');
		const sentMailbox = findMailboxByRole('sent');

		if (!draftsMailbox || !sentMailbox) {
			toast.error($i18nText('web.routes.mail.ComposePanel.svelte.789cd0cc58'));
			return;
		}

		compose.sending = true;
		suppressAutoSave = true;
		try {
			// If an autosave is already running, wait briefly so send doesn't overlap.
			await waitForDraftSaveIdle();
			mail.beginLocalSendCountRefreshSuppression();
			const draftIdForSend = compose.draftId ?? undefined;
			const payload = getBodyPayload();

			// Vault mode: encrypt and partition recipients
			let sendTextBody = payload.textBody;
			// Strip zone wrappers for clean send HTML
			const cleanSendHtml = getSendHTML();
			let sendHtmlBody = cleanSendHtml
				? wrapHTMLDocument(normalizeHTML(cleanSendHtml))
				: payload.htmlBody;

			// Extract inline images (base64 data URLs → CID references + blob uploads)
			let inlineImages: InlineImage[] = [];
			if (sendHtmlBody) {
				try {
					const extracted = await extractInlineImages(sendHtmlBody);
					sendHtmlBody = extracted.html;
					inlineImages = extracted.inlineImages;
				} catch (imgErr) {
					console.error('[send] Failed to extract inline images, sending with data URLs:', imgErr);
					// Fall back to sending with data URLs (won't show in Gmail but works elsewhere)
				}
			}

			const allToAddrs = toAddrs;
			const allCcAddrs = parseAddresses(compose.cc);
			const allBccAddrs = parseAddresses(compose.bcc);

			{
				// The sender's own copies follow the mailbox: in a shared mailbox they go to its key too.
				// The personal key comes from the unlocked vault, never from the server.
				const copyKeys = await ownCopyKeys(accountsStore.selectedId);
				const pgpBodyForEncryption = sendTextBody;
				// The reply key goes inside the blob: the portal page encrypts a reply only to a key
				// that the passphrase vouches for, never to the one the server names. Made only
				// when there is a portal recipient.
				const portalBody = () =>
					sealPortalBody(sendHtmlBody || sendTextBody, vault.mailPrivateKey!.toPublic().armor());

				// Partition recipients: PGP (always encrypted), portal (lock forced), plaintext (no key, no lock)
				const pgpTo: typeof allToAddrs = [];
				const pgpCc: typeof allCcAddrs = [];
				const pgpBcc: typeof allBccAddrs = [];
				const portalEmails: string[] = [];
				const plaintextTo: typeof allToAddrs = [];
				const plaintextCc: typeof allCcAddrs = [];
				const plaintextBcc: typeof allBccAddrs = [];
				const pgpRecipientKeys = [...copyKeys]; // always include the sender's mailbox for the vault copy

				for (const addr of [...allToAddrs, ...allCcAddrs, ...allBccAddrs]) {
					const info = recipientKeyInfoMap.get(addr.email.toLowerCase());
					if (info?.publicKey && (info.status === 'verified' || info.status === 'warning')) {
						// Has PGP key — always encrypt
						pgpRecipientKeys.push(info.publicKey);
						if (allToAddrs.includes(addr)) pgpTo.push(addr);
						else if (allCcAddrs.includes(addr)) pgpCc.push(addr);
						else pgpBcc.push(addr);
					} else if (portalForced) {
						// No PGP key + lock forced — portal
						portalEmails.push(addr.email);
					} else {
						// No PGP key + no lock — plaintext
						if (allToAddrs.includes(addr)) plaintextTo.push(addr);
						else if (allCcAddrs.includes(addr)) plaintextCc.push(addr);
						else plaintextBcc.push(addr);
					}
				}

				// Fetch attachment binary data for inclusion in PGP/MIME envelope
				let mimeAttachments:
					| Array<{ filename: string; contentType: string; data: Uint8Array; cid?: string }>
					| undefined;
				const allMimeAtts: Array<{
					filename: string;
					contentType: string;
					data: Uint8Array;
					cid?: string;
				}> = [];

				// Regular file attachments — use in-memory raw data, fallback to download+decrypt
				if (compose.attachments.length > 0) {
					const fileAtts = await Promise.all(
						compose.attachments.map(async (att) => {
							let data = compose.getRawData(att.blobId);
							if (!data) {
								// Draft resume: download encrypted blob from server, decrypt
								const resp = await authFetch(
									`/api/emails/attachments/download/${encodeURIComponent(att.blobId)}/${encodeURIComponent(att.name)}`
								);
								if (!resp.ok) throw new Error(`Failed to fetch attachment ${att.name}`);
								const buf = await resp.arrayBuffer();
								if (vault.mailPrivateKey) {
									data = await decryptMailboxDraftAttachment(buf, accountsStore.selectedId);
								} else {
									data = new Uint8Array(buf);
								}
							}
							return { filename: att.name, contentType: att.contentType, data };
						})
					);
					allMimeAtts.push(...fileAtts);
				}

				// Inline images (CID)
				for (const img of inlineImages) {
					allMimeAtts.push({
						filename: img.filename,
						contentType: img.contentType,
						data: img.data,
						cid: img.cid
					});
				}

				if (allMimeAtts.length > 0) mimeAttachments = allMimeAtts;

				// Resolve signing keys:
				// - Sent copy: signed with the primary mail key (the user's own record)
				// - Outbound: signed with the alias mail key if sending from alias, so recipients can verify via WKD
				// - Sent as a mailbox of its own (shared, or an extra personal one): both are
				//   signed with the key of that mailbox. A reader checks the signature against
				//   the key of the From address, and every member reads the same Sent folder.
				const primaryMailKey = vault.mailPrivateKey!;
				const senderEmail = identity?.email ?? '';
				const mailboxKey = accountsStore.selectedId
					? await mailboxSigningKey(accountsStore.selectedId)
					: null;
				const outboundSigningKey = mailboxKey ?? vault.getMailKey(senderEmail) ?? primaryMailKey;
				const copySigningKey = mailboxKey ?? primaryMailKey;

				// Build encrypted Sent copy (always — signed with primary key, encrypted to the sending mailbox)
				const armoredSentCopy = await encryptMIMEMessage({
					textBody: pgpBodyForEncryption,
					htmlBody: sendHtmlBody || pgpBodyForEncryption,
					signingKey: copySigningKey,
					encryptionKeys: copyKeys,
					attachments: mimeAttachments
				});

				// Build PGP/MIME message for PGP recipients (signed with alias key, encrypted to all)
				let armoredMessage: string | undefined;
				const pgpRecipientEmails: string[] = [];
				if (pgpTo.length > 0 || pgpCc.length > 0 || pgpBcc.length > 0) {
					armoredMessage = await encryptMIMEMessage({
						textBody: pgpBodyForEncryption,
						htmlBody: sendHtmlBody || pgpBodyForEncryption,
						signingKey: outboundSigningKey,
						encryptionKeys: pgpRecipientKeys,
						attachments: mimeAttachments
					});
					for (const addr of [...pgpTo, ...pgpCc, ...pgpBcc]) {
						pgpRecipientEmails.push(addr.email);
					}
				}

				// Unified send: one call handles encrypted Sent copy + PGP delivery + plaintext delivery
				let sendResult: { emailId?: string } | undefined;
				const hasNonPortalRecipients =
					pgpRecipientEmails.length > 0 ||
					plaintextTo.length > 0 ||
					plaintextCc.length > 0 ||
					plaintextBcc.length > 0;
				const hasPlaintextRecipients =
					plaintextTo.length > 0 || plaintextCc.length > 0 || plaintextBcc.length > 0;

				// For plaintext recipients: server needs plaintext blobs. Re-upload at send time.
				let plaintextAttachments: typeof compose.attachments | undefined;
				let plaintextInlineImages: typeof inlineImages | undefined;
				if (hasPlaintextRecipients && vault.mailPrivateKey) {
					plaintextAttachments = await Promise.all(
						compose.attachments.map(async (att) => {
							let rawData = compose.getRawData(att.blobId);
							if (!rawData) {
								const resp = await authFetch(
									`/api/emails/attachments/download/${encodeURIComponent(att.blobId)}/${encodeURIComponent(att.name)}`
								);
								if (!resp.ok) throw new Error(`Failed to fetch attachment ${att.name}`);
								rawData = await decryptMailboxDraftAttachment(
									await resp.arrayBuffer(),
									accountsStore.selectedId
								);
							}
							const uploaded = await mail.uploadAttachment(
								new File([rawData as BlobPart], att.name, { type: att.contentType })
							);
							return {
								blobId: uploaded.blobId,
								name: att.name,
								size: att.size,
								contentType: att.contentType
							};
						})
					);
					plaintextInlineImages = await Promise.all(
						inlineImages.map(async (img) => {
							const uploaded = await mail.uploadAttachment(
								new File([img.data as BlobPart], img.filename, { type: img.contentType })
							);
							return { ...img, blobId: uploaded.blobId };
						})
					);
				}

				if (hasNonPortalRecipients) {
					const unifiedTo = [...pgpTo, ...plaintextTo];
					const unifiedCc = [...pgpCc, ...plaintextCc];
					const unifiedBcc = [...pgpBcc, ...plaintextBcc];

					const ptAtts = plaintextAttachments ?? compose.attachments;
					const ptImgs = plaintextInlineImages ?? inlineImages;

					sendResult = await mail.sendUnified({
						identityId: identity?.id ?? '',
						from: identity ? [{ name: identity.name, email: identity.email }] : [],
						to: unifiedTo,
						cc: unifiedCc,
						bcc: unifiedBcc,
						subject: compose.subject,
						armoredSentCopy,
						pgpRecipients: pgpRecipientEmails.length > 0 ? pgpRecipientEmails : undefined,
						// For the mark on the Sent copy: what the message itself says.
						postQuantum: armoredMessage
							? await everyRecipientPostQuantum(armoredMessage).catch(() => false)
							: undefined,
						armoredMessage,
						textBody: hasPlaintextRecipients ? sendTextBody : undefined,
						htmlBody: hasPlaintextRecipients ? sendHtmlBody : undefined,
						attachments: hasPlaintextRecipients
							? [
									...ptAtts,
									...ptImgs.map((img) => ({
										blobId: img.blobId!,
										name: img.filename,
										size: img.data.length,
										contentType: img.contentType,
										cid: img.cid,
										inline: true
									}))
								]
							: undefined,
						inReplyTo: compose.inReplyTo,
						references: compose.references,
						draftId: draftIdForSend,
						mailboxId: draftsMailbox.id,
						sentMailboxId: sentMailbox.id,
						parentEmailId: compose.parentEmailId ?? undefined
					});
				}

				// Create portal messages for non-PGP recipients
				if (portalEmails.length > 0) {
					const senderEmail = identity?.email ?? auth.user?.email ?? '';

					for (const recipientEmail of portalEmails) {
						const existing = existingPortals[recipientEmail.toLowerCase()];
						const entry = portalPassphrases[recipientEmail.toLowerCase()];

						let encrypted;
						let encPassphrase: string | undefined;
						if (existing) {
							if (!existing.passphrase) {
								toast.error($i18nText('dynamic.a10235ebf370a3ff', { p0: String(recipientEmail) }));
								compose.sending = false;
								return;
							}
							encrypted = await encryptForPortal(
								portalBody(),
								existing.passphrase,
								existing.keySalt
							);
						} else {
							if (!entry?.passphrase) continue;
							encrypted = await encryptForPortal(portalBody(), entry.passphrase);

							// Encrypt the passphrase with sender's PGP key so we can auto-decrypt later.
							try {
								const { createMessage, encrypt } = await import('openpgp');
								const msg = await createMessage({ text: entry.passphrase });
								encPassphrase = (await encrypt({
									message: msg,
									encryptionKeys: copyKeys,
									encryptionKeyIDs: postQuantumEncryptionKeyIDs(copyKeys),
									format: 'armored'
								})) as string;
							} catch {
								// Non-critical — sender will just need to re-enter the passphrase next time
							}
						}

						// PGP-encrypt a copy for the sender's Sent folder so the thread is complete in their inbox.
						let pgpEncryptedBody: string | undefined;
						try {
							const { createMessage, encrypt } = await import('openpgp');
							const pgpMsg = await createMessage({ text: pgpBodyForEncryption });
							pgpEncryptedBody = (await encrypt({
								message: pgpMsg,
								encryptionKeys: copyKeys,
								encryptionKeyIDs: postQuantumEncryptionKeyIDs(copyKeys),
								format: 'armored'
							})) as string;
						} catch {
							// Non-critical — Sent copy won't be created
						}

						const result = await createPortalMessage({
							recipientEmail,
							subject: compose.subject,
							encryptedBlob: encrypted.ciphertext,
							keySalt: existing ? undefined : encrypted.salt,
							keyIV: encrypted.iv,
							// The key a portal reply is encrypted to: the sender's own, from the unlocked vault.
							senderPublicKey: existing ? undefined : vault.mailPrivateKey!.toPublic().armor(),
							encryptedPassphrase: encPassphrase,
							pgpEncryptedBody
						});

						// Only send notification email for NEW portals.
						if (result.isNew) {
							const portalUrl = `${window.location.origin}/portal/${result.token}`;
							await mail.sendEmail({
								identityId: identity?.id ?? '',
								from: identity ? [{ name: identity.name, email: identity.email }] : [],
								to: [{ name: '', email: recipientEmail }],
								subject: $i18nText('dynamic.4b75b2ae8f8098a9', { p0: String(senderEmail) }),
								textBody: $i18nText('bound.a7ae1989272ab57312ff.2', {
									p0: String(portalUrl),
									p1: String(new Date(result.expiresAt).toLocaleDateString($languageLocale))
								}),
								htmlBody: translateHtml('html.portalNew', {
									sender: senderEmail,
									url: portalUrl,
									date: new Date(result.expiresAt).toLocaleDateString($languageLocale)
								}),
								mailboxId: draftsMailbox.id,
								sentMailboxId: sentMailbox.id
							});
						} else {
							// Existing portal: send a lighter "new message" notification.
							const portalUrl = `${window.location.origin}/portal/${result.token}`;
							await mail.sendEmail({
								identityId: identity?.id ?? '',
								from: identity ? [{ name: identity.name, email: identity.email }] : [],
								to: [{ name: '', email: recipientEmail }],
								subject: $i18nText('dynamic.adba7b8ff9a3e47a', { p0: String(senderEmail) }),
								textBody: $i18nText('bound.a7ae1989272ab57312ff.5', { p0: String(portalUrl) }),
								htmlBody: translateHtml('html.portalUpdate', {
									sender: senderEmail,
									url: portalUrl
								}),
								mailboxId: draftsMailbox.id,
								sentMailboxId: sentMailbox.id
							});
						}
					}
				}

				await mail.loadMailboxes();

				// Brief delay to let Stalwart index the imported message
				await new Promise((resolve) => setTimeout(resolve, 800));

				// Refresh conversation state, same as the plaintext send path
				const lastSentEmailId = sendResult?.emailId;
				if (
					(compose.mode === 'reply' ||
						compose.mode === 'replyAll' ||
						compose.mode === 'forward' ||
						!!compose.parentEmailId) &&
					lastSentEmailId
				) {
					try {
						await refreshSentConversation(lastSentEmailId);
					} catch {
						await mail.loadEmails();
					}
				} else {
					await mail.loadEmails();
				}

				compose.dirty = false;
				const parts = [];
				if (pgpTo.length + pgpCc.length + pgpBcc.length > 0) parts.push('encrypted');
				if (portalEmails.length > 0) parts.push('portal');
				if (plaintextTo.length + plaintextCc.length + plaintextBcc.length > 0) parts.push('sent');
				toast.success(
					parts.length > 1
						? $i18nText('send.mixed', {
								methods: parts
									.map((part) =>
										part === 'encrypted'
											? $i18nText('send.method.encrypted')
											: part === 'portal'
												? $i18nText('send.method.portal')
												: $i18nText('send.method.sent')
									)
									.join(' + ')
							})
						: parts[0] === 'encrypted'
							? $i18nText('send.encrypted')
							: $i18nText('send.sent')
				);
				compose.close();
				return;
			}
		} catch (err) {
			toast.error(`Failed to send: ${err instanceof Error ? err.message : 'Unknown error'}`);
		} finally {
			suppressAutoSave = false;
			compose.sending = false;
		}
	}

	async function saveDraft(): Promise<boolean> {
		if (compose.encryptedDraftBody || compose.saving || compose.sending) return false;
		const draftsMailbox = findMailboxByRole('drafts');
		if (!draftsMailbox) return false;

		const identity = getIdentity();
		compose.saving = true;
		draftSaveError = '';
		try {
			if (!identity) throw new Error('Mailbox sender unavailable');
			const hadDraftId = !!compose.draftId;
			const payload = getBodyPayload();

			const resourceId = accountsStore.selectedId;
			const revision = compose.revision;
			const draftTextBody = await encryptMailboxDraft(
				payload.htmlBody || payload.textBody,
				resourceId
			);
			// The mailbox API follows the current selection. Do not save an old compose into a new account.
			if (accountsStore.selectedId !== resourceId || compose.revision !== revision) return false;

			const created = await mail.saveDraft({
				mailboxId: draftsMailbox.id,
				from: identity ? [{ name: identity.name, email: identity.email }] : [],
				to: parseAddresses(compose.to),
				cc: parseAddresses(compose.cc),
				bcc: parseAddresses(compose.bcc),
				subject: compose.subject,
				textBody: draftTextBody,
				htmlBody: undefined,
				attachments: compose.attachments,
				draftId: compose.draftId ?? undefined,
				inReplyTo: compose.inReplyTo,
				references: compose.references,
				parentEmailId: compose.parentEmailId ?? undefined
			});
			if (created?.id) {
				compose.draftId = created.id;
			}

			const selectedMailbox = mail.mailboxes.find((m) => m.id === mail.selectedMailboxId);
			const shouldRefreshCounts = !hadDraftId;
			if (shouldRefreshCounts || normalizeMailboxRole(selectedMailbox?.role) === 'drafts') {
				await mail.loadMailboxes();
			}
			if (normalizeMailboxRole(selectedMailbox?.role) === 'drafts') {
				await mail.loadEmails();
			}
			compose.dirty = false;
			compose.lastSavedAt = new Date();
			return true;
		} catch {
			draftSaveError = $i18nText('web.routes.mail.ComposePanel.svelte.75db6746a9');
			return false;
		} finally {
			compose.saving = false;
		}
	}

	async function handleClose() {
		// Persist draft on close if there's any content worth saving
		const hasContent = compose.to.trim() || compose.subject.trim() || compose.body.trim();
		if (!compose.encryptedDraftBody && hasContent && compose.dirty && !(await saveDraft())) return;
		compose.close();
	}

	function handleAutoSave() {
		if (compose.sending || compose.saving || suppressAutoSave) return;
		void saveDraft();
	}

	async function processForwardAttachments() {
		const atts = compose.consumePendingForwardAttachments();
		if (!atts.length) return;
		for (const att of atts) {
			const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
			pendingUploads = [...pendingUploads, { id: uploadId, name: att.name }];
			try {
				await uploadAttachmentEncrypted(att.data, att.name, att.type);
			} catch (err) {
				toast.error(
					$i18nText('bound.48ef264cf321dfd12841.0', {
						p0: String(att.name),
						p1: String(
							err instanceof Error
								? err.message
								: $i18nText('web.routes.mail.EmailViewer.svelte.62b8f3bb53')
						)
					})
				);
			} finally {
				pendingUploads = pendingUploads.filter((u) => u.id !== uploadId);
			}
		}
	}

	onMount(() => {
		window.addEventListener('compose-autosave', handleAutoSave);
		loadComposeAliases().catch(() => {});
		loadComposeSignatures().catch(() => {});
		if (mail.identities.length === 0) {
			mail.loadIdentities();
		}
		if (contacts.contacts.length === 0 && !contacts.loading) {
			void contacts.loadContacts();
		}
		if (contacts.directoryCount === 0) {
			void contacts.loadDirectory();
		}
		queueMicrotask(() => {
			initEditor();
			setEditorFromComposeBody();
		});
	});

	onDestroy(() => {
		editorEl = null;
		if (typeof window !== 'undefined') {
			window.removeEventListener('compose-autosave', handleAutoSave);
		}
	});
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Meta' || e.key === 'Control') editorEl?.classList.add('cmd-down');
	}}
	onkeyup={(e) => {
		if (e.key === 'Meta' || e.key === 'Control') editorEl?.classList.remove('cmd-down');
	}}
	onblur={() => {
		editorEl?.classList.remove('cmd-down');
	}}
/>

<!-- Inline compose panel — shown in the reader pane area -->
<div class="flex h-full flex-col overflow-hidden">
	<!-- Header bar -->
	<div
		class="flex shrink-0 items-center justify-between border-b px-6 py-2.5"
		style="border-color: var(--color-border-primary);"
	>
		<h2 class="text-base font-semibold" style="color: var(--color-text-primary);">
			{modeLabels[compose.mode]}
		</h2>
		<button
			onclick={handleClose}
			class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md"
			style="color: var(--color-text-tertiary);"
			title={$i18nText('web.routes.mail.ComposePanel.svelte.9e6e6c19fd')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
			</svg>
		</button>
	</div>

	<!-- Scrollable compose form -->
	<div
		class="relative flex-1 overflow-y-auto"
		role="region"
		aria-label={$i18nText('web.routes.mail.ComposePanel.svelte.bc9305135e')}
		ondragenter={handleDragEnter}
		ondragover={handleDragOver}
		ondragleave={handleDragLeave}
		ondrop={handleDrop}
	>
		<!-- Recipients + Subject -->
		<div class="space-y-0 px-6 py-3">
			{#if accountsStore.selectedId}
				<div class="flex items-center gap-3 py-1.5">
					<span class="w-12 shrink-0 text-sm" style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.mail.ComposePanel.svelte.10bbe68075')}</span
					>
					<span class="text-sm"
						>{getIdentity()?.email ??
							$i18nText('web.routes.mail.ComposePanel.svelte.64808a179a')}</span
					>
				</div>
			{:else if (mail.identities ?? []).length > 1}
				<div class="flex items-center gap-3">
					<label
						for="compose-from"
						class="w-12 shrink-0 text-sm"
						style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.mail.ComposePanel.svelte.5c8440fc1d')}</label
					>
					<div
						class="flex flex-1 items-center gap-2 border-b py-1.5"
						style="border-color: var(--color-border-secondary);"
					>
						<Select
							id="compose-from"
							bind:value={selectedIdentityIndex}
							variant="ghost"
							class="w-full text-sm"
							style="--select-padding: 0;"
							options={mail.identities.map((ident, i) => ({
								value: i,
								label: `${ident.name} (${ident.email})`
							}))}
						/>
						<svg
							class="h-3.5 w-3.5 shrink-0 pointer-events-none"
							style="color: var(--color-text-tertiary);"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
						</svg>
					</div>
					<div class="w-16 shrink-0"></div>
				</div>
			{/if}
			<div class="flex items-start gap-3">
				<label
					class="w-12 shrink-0 pt-2 text-sm"
					for="compose-to"
					style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.mail.ComposePanel.svelte.74ebaab7a0')}</label
				>
				<div class="flex-1">
					<AttendeeInput
						id="compose-to"
						attendees={toRecipients}
						placeholder={$i18nText('web.routes.mail.ComposePanel.svelte.d0eca4e4e6')}
						variant="underline"
						keyStatus={recipientKeyMap}
						postQuantum={recipientPostQuantum}
						onchange={updateToRecipients}
					/>
				</div>
				<div class="w-16 shrink-0 pt-1 text-right">
					{#if !ccBccVisible}
						<button
							onclick={() => (showCcBcc = true)}
							class="cursor-pointer text-xs font-medium"
							style="color: var(--color-accent);"
							>{$i18nText('web.routes.mail.ComposePanel.svelte.2232d71c13')}</button
						>
					{/if}
				</div>
			</div>
			{#if ccBccVisible}
				<div class="mt-2 flex items-start gap-3">
					<label
						class="w-12 shrink-0 pt-2 text-sm"
						for="compose-cc"
						style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.mail.ComposePanel.svelte.42641b3643')}</label
					>
					<div class="flex-1">
						<AttendeeInput
							id="compose-cc"
							attendees={ccRecipients}
							placeholder={$i18nText('web.routes.mail.ComposePanel.svelte.65d89cc92e')}
							variant="underline"
							keyStatus={recipientKeyMap}
							postQuantum={recipientPostQuantum}
							onchange={updateCCRecipients}
						/>
					</div>
					<div class="w-16 shrink-0"></div>
				</div>
				<div class="mt-2 flex items-start gap-3">
					<label
						class="w-12 shrink-0 pt-2 text-sm"
						for="compose-bcc"
						style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.mail.ComposePanel.svelte.f64052de42')}</label
					>
					<div class="flex-1">
						<AttendeeInput
							id="compose-bcc"
							attendees={bccRecipients}
							placeholder={$i18nText('web.routes.mail.ComposePanel.svelte.98ba988b1c')}
							variant="underline"
							keyStatus={recipientKeyMap}
							postQuantum={recipientPostQuantum}
							onchange={updateBCCRecipients}
						/>
					</div>
					<div class="w-16 shrink-0"></div>
				</div>
			{/if}

			<div class="mt-2 flex items-start gap-3">
				<label
					for="compose-subject"
					class="w-12 shrink-0 pt-2 text-sm"
					style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.mail.ComposePanel.svelte.260e08f80e')}</label
				>
				<div
					class="flex min-h-[36px] flex-1 items-center border-b"
					style="border-color: var(--color-border-secondary);"
				>
					<input
						id="compose-subject"
						type="text"
						value={compose.subject}
						oninput={(e) => (compose.subject = e.currentTarget.value)}
						class="w-full bg-transparent py-1 text-sm font-medium outline-none"
						style="color: var(--color-text-primary);"
						placeholder={$i18nText('web.routes.mail.ComposePanel.svelte.5937786619')}
					/>
				</div>
				<div class="w-16 shrink-0"></div>
			</div>
		</div>

		<!-- Vault encryption status bar. Shown only when there is something to say: each
		     recipient already carries its own shield, so "all is well" needs no line. -->
		{#if Object.keys(recipientKeyMap).length > 0 && (hasBlockedRecipients || !allKeysResolved || lookupErrorEmails.length > 0 || hasPortalRecipients)}
			<div class="px-6 py-1">
				<div class="flex items-center gap-2 text-xs" style="color: var(--color-text-tertiary);">
					{#if hasBlockedRecipients}
						<ul
							class="flex flex-col gap-0.5"
							aria-label={$i18nText('web.routes.mail.ComposePanel.svelte.a81b9936ef')}
						>
							{#each blockedList as person (person.email)}
								<li>
									<span style="color: var(--color-danger, #ef4444);">{person.text}</span>
									{#if person.trustError}
										<button
											type="button"
											onclick={() => trustNotice.explain(person.trustError!)}
											class="cursor-pointer underline"
											style="color: var(--color-text-secondary);"
											>{$i18nText('web.routes.mail.ComposePanel.svelte.4091a4294c')}</button
										>
									{/if}
								</li>
							{:else}
								<li style="color: var(--color-danger, #ef4444);">
									{$i18nText('web.routes.mail.ComposePanel.svelte.b451924bca')}
								</li>
							{/each}
						</ul>
					{:else if !allKeysResolved}
						<span>{$i18nText('web.routes.mail.ComposePanel.svelte.c421bb3c1c')}</span>
					{:else if lookupErrorEmails.length > 0}
						<span style="color: var(--color-danger, #ef4444);"
							>{$i18nText('dynamic.6e4f226e02bbf753', {
								p0: String(lookupErrorEmails.join(', '))
							})}</span
						>
						<button
							type="button"
							onclick={() => void retryFailedLookups()}
							class="cursor-pointer underline"
							style="color: var(--color-text-secondary);"
							>{$i18nText('web.routes.mail.ComposePanel.svelte.66ee58193c')}</button
						>
					{:else if hasPortalRecipients && portalForced}
						<span>{unencryptedNotice(portalRecipientEmails, true)}</span>
					{:else if hasPortalRecipients && !portalForced}
						<span style="color: var(--color-warning, #f59e0b);"
							>{unencryptedNotice(portalRecipientEmails, false)}</span
						>
					{/if}
				</div>

				{#if hasPortalRecipients && portalForced && allKeysResolved && !hasBlockedRecipients}
					<div class="mt-2 space-y-2.5">
						{#each portalRecipientEmails as email (email)}
							{@const existing = existingPortals[email]}
							{@const entry = portalPassphrases[email] ?? { passphrase: '', confirm: '' }}
							{@const mismatch =
								!existing && entry.confirm.length > 0 && entry.passphrase !== entry.confirm}
							{@const tooShort =
								!existing && entry.passphrase.length > 0 && entry.passphrase.length < 8}
							<div
								class="rounded-md border p-2"
								style="border-color: var(--color-border-primary); background: var(--color-bg-secondary);"
							>
								<div
									class="mb-1.5 truncate text-xs font-medium"
									style="color: var(--color-text-secondary);"
									title={email}
								>
									{email}
								</div>
								{#if existing}
									<div
										class="flex items-center gap-1.5 text-xs"
										style="color: var(--color-success, #22c55e);"
									>
										<svg
											class="h-3 w-3 shrink-0"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											><path d="M9 12l2 2 4-4" /><circle cx="12" cy="12" r="10" /></svg
										>
										<span>{$i18nText('web.routes.mail.ComposePanel.svelte.3a39045263')}</span>
									</div>
								{:else}
									<p class="mb-1.5 text-[10px]" style="color: var(--color-text-tertiary);">
										{$i18nText('web.routes.mail.ComposePanel.svelte.15b9261dce')}
									</p>
									<div class="flex items-center gap-2">
										<input
											type="password"
											value={entry.passphrase}
											oninput={(e) => {
												portalPassphrases[email] = { ...entry, passphrase: e.currentTarget.value };
												portalPassphrases = portalPassphrases;
											}}
											placeholder={$i18nText('web.routes.mail.ComposePanel.svelte.acc3ee2564')}
											class="flex-1 rounded border bg-transparent px-2 py-1 text-xs outline-none"
											style="border-color: {tooShort
												? 'var(--color-warning, #f59e0b)'
												: 'var(--color-border-primary)'}; color: var(--color-text-primary);"
										/>
										<input
											type="password"
											value={entry.confirm}
											oninput={(e) => {
												portalPassphrases[email] = { ...entry, confirm: e.currentTarget.value };
												portalPassphrases = portalPassphrases;
											}}
											placeholder={$i18nText('web.routes.mail.ComposePanel.svelte.6684030182')}
											class="flex-1 rounded border bg-transparent px-2 py-1 text-xs outline-none"
											style="border-color: {mismatch
												? 'var(--color-danger, #ef4444)'
												: 'var(--color-border-primary)'}; color: var(--color-text-primary);"
										/>
									</div>
									{#if mismatch}
										<p class="mt-1 text-[10px]" style="color: var(--color-danger, #ef4444);">
											{$i18nText('web.routes.mail.ComposePanel.svelte.6ea9aadd70')}
										</p>
									{:else if tooShort}
										<p class="mt-1 text-[10px]" style="color: var(--color-warning, #f59e0b);">
											{$i18nText('web.routes.mail.ComposePanel.svelte.3461658b3a')}
										</p>
									{/if}
								{/if}
							</div>
						{/each}
					</div>
				{/if}
			</div>
		{/if}

		<!-- Editor toolbar -->
		<div class="border-b" style="border-color: var(--color-border-secondary);">
			<MailToolbar
				{editorDoc}
				{editorEl}
				disabled={editorMode !== 'rich'}
				onAttach={(e) => toggleAttachMenu(e)}
			>
				{#snippet leftPrefix()}
					<Select
						value={selectedFont}
						onchange={applyFont}
						disabled={editorMode !== 'rich'}
						variant="ghost"
						keepFocus
						class="h-7 text-xs"
						style="color: var(--color-text-tertiary); --select-padding: 0 6px; --select-radius: 4px;"
						options={FONT_OPTIONS}
					/>
					<div class="mx-1 h-4 w-px" style="background-color: var(--color-border-secondary);"></div>
				{/snippet}
				{#snippet right()}
					<div
						class="flex items-center gap-1 rounded border p-0.5"
						style="border-color: var(--color-border-primary);"
					>
						<button
							onclick={() => toggleEditorMode('rich')}
							class="rounded px-2 py-1 text-xs"
							style="
									background-color: {editorMode === 'rich' ? 'var(--color-accent-subtle)' : 'transparent'};
									color: {editorMode === 'rich' ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
								">{$i18nText('web.routes.mail.ComposePanel.svelte.535ea1ffba')}</button
						>
						<button
							onclick={() => toggleEditorMode('plain')}
							class="rounded px-2 py-1 text-xs"
							style="
									background-color: {editorMode === 'plain' ? 'var(--color-accent-subtle)' : 'transparent'};
									color: {editorMode === 'plain' ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
								">{$i18nText('web.routes.mail.ComposePanel.svelte.64576106e3')}</button
						>
					</div>
				{/snippet}
			</MailToolbar>
		</div>

		{#if compose.attachments.length > 0 || pendingUploads.length > 0}
			<div class="border-b px-6 py-2.5" style="border-color: var(--color-border-secondary);">
				<div class="space-y-1.5">
					{#each compose.attachments as attachment (attachment.blobId)}
						<div
							class="flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs"
							style="
								border-color: var(--color-border-primary);
								background-color: var(--color-bg-secondary);
								color: var(--color-text-secondary);
							"
						>
							<div class="min-w-0">
								<div class="truncate font-medium" style="color: var(--color-text-primary);">
									{attachment.name}
								</div>
								<div>{formatBytes(attachment.size)}</div>
							</div>
							<button
								onclick={() => removeAttachment(attachment.blobId)}
								class="ml-2 shrink-0 rounded px-2 py-1"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.mail.ComposePanel.svelte.9305634129')}
								>{$i18nText('web.routes.mail.ComposePanel.svelte.e714c473c2')}</button
							>
						</div>
					{/each}
					{#each pendingUploads as upload (upload.id)}
						<div
							class="flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs"
							style="
								border-color: var(--color-border-primary);
								background-color: var(--color-bg-secondary);
								color: var(--color-text-secondary);
							"
						>
							<div class="truncate">{upload.name}</div>
							<div>{$i18nText('web.routes.mail.ComposePanel.svelte.62be85ebdc')}</div>
						</div>
					{/each}
				</div>
			</div>
		{/if}

		{#if draftSaveError}<p role="alert" class="px-6 py-2" style="color: var(--color-danger);">
				{draftSaveError}
			</p>{/if}

		<!-- Body -->
		<div class="px-6 pt-1 pb-2">
			{#if compose.encryptedDraftBody}
				<DraftDecryptionNotice
					error={draftDecryptError}
					sharedMailbox={!!accountsStore.selectedId}
					onRetry={() => draftDecryptAttempt++}
				/>
			{/if}
			<iframe
				bind:this={editorIframe}
				sandbox="allow-same-origin"
				class="w-full border-0"
				style="
					display: {editorMode === 'rich' && !compose.encryptedDraftBody ? 'block' : 'none'};
					min-height: {quotedHtmlContent ? '36px' : '56px'};
					height: 56px;
					overflow: hidden;
				"
				title={$i18nText('web.routes.mail.ComposePanel.svelte.94c38847e9')}
			></iframe>
			<textarea
				value={compose.body}
				oninput={(e) => (compose.body = e.currentTarget.value)}
				class="min-h-[120px] w-full resize-none text-sm leading-relaxed outline-none"
				style="
					display: {editorMode === 'plain' && !compose.encryptedDraftBody ? 'block' : 'none'};
					color: var(--color-text-primary);
					background-color: transparent;
				"
				placeholder={$i18nText('web.routes.mail.ComposePanel.svelte.8116172c77')}
			></textarea>
		</div>

		{#if isDragActive}
			<div
				class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6"
				style="background-color: color-mix(in srgb, var(--color-accent-subtle) 50%, transparent);"
			>
				<div
					class="flex w-full max-w-xl items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-sm font-medium"
					style="
						border-color: var(--color-accent);
						color: var(--color-text-primary);
						background-color: color-mix(in srgb, var(--color-bg-primary) 88%, transparent);
					"
				>
					{$i18nText('web.routes.mail.ComposePanel.svelte.57d2aff2fd')}
				</div>
			</div>
		{/if}
	</div>

	<!-- Footer with actions -->
	<div
		class="flex shrink-0 items-center gap-3 border-t px-6 py-3"
		style="border-color: var(--color-border-primary);"
	>
		<button
			onclick={handleSend}
			disabled={!!compose.encryptedDraftBody ||
				compose.sending ||
				pendingUploads.length > 0 ||
				hasBlockedRecipients}
			class="cursor-pointer rounded-lg px-5 py-2 text-sm font-medium"
			style="
				background-color: var(--color-accent);
				color: var(--color-text-inverse);
				opacity: {compose.sending || pendingUploads.length > 0 ? '0.6' : '1'};
			"
		>
			{#if compose.sending}
				{$i18nText('web.routes.mail.ComposePanel.svelte.3d983e550a')}
			{:else if pendingUploads.length > 0}
				{$i18nText('web.routes.mail.ComposePanel.svelte.15018ebccd')}
			{:else}
				{$i18nText('web.routes.mail.ComposePanel.svelte.bcf119f66e')}
			{/if}
		</button>
		{#if compose.draftId}
			<button
				onclick={discardDraft}
				class="cursor-pointer rounded-lg px-4 py-2 text-sm font-medium"
				style="
					color: var(--color-text-secondary);
					background-color: transparent;
					border: 1px solid var(--color-border-primary);
				"
			>
				{$i18nText('web.routes.mail.ComposePanel.svelte.6ae28a6d1c')}
			</button>
		{/if}
		<input
			bind:this={fileInput}
			type="file"
			multiple
			class="hidden"
			onchange={handleAttachmentSelection}
		/>

		<!-- Attach dropdown menu -->
		{#if attachMenuOpen}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="fixed inset-0 z-40"
				onclick={() => (attachMenuOpen = false)}
				onkeydown={(e) => e.key === 'Escape' && (attachMenuOpen = false)}
			></div>
			<div
				class="fixed z-50 flex flex-col rounded-lg border py-1 shadow-lg"
				style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); min-width: 180px; left: {attachMenuPos.x}px; top: {attachMenuPos.y}px;"
			>
				<button
					class="flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
					style="color: var(--color-text-primary);"
					onclick={openAttachmentPicker}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						viewBox="0 0 24 24"
					>
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"
						/>
					</svg>
					{$i18nText('web.routes.mail.ComposePanel.svelte.9f52caab04')}
				</button>
				<button
					class="flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
					style="color: var(--color-text-primary);"
					onclick={attachFromDrive}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						viewBox="0 0 24 24"
					>
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							d="M2.25 12.75V12A2.25 2.25 0 014.5 9.75h15A2.25 2.25 0 0121.75 12v.75m-8.69-6.44l-2.12-2.12a1.5 1.5 0 00-1.061-.44H4.5A2.25 2.25 0 002.25 6v12a2.25 2.25 0 002.25 2.25h15A2.25 2.25 0 0021.75 18V9a2.25 2.25 0 00-2.25-2.25h-5.379a1.5 1.5 0 01-1.06-.44z"
						/>
					</svg>
					{$i18nText('web.routes.mail.ComposePanel.svelte.8179a57398')}
				</button>
			</div>
		{/if}

		<!-- Drive file picker modal -->
		{#if drivePickerOpen}
			<DriveFilePicker
				onselect={handleDriveFileSelected}
				onclose={() => (drivePickerOpen = false)}
			/>
		{/if}

		<!-- Secure button: only shown when there are recipients without PGP keys -->
		{#if hasPortalRecipients || Object.values(recipientKeyMap).some((s) => s === 'error')}
			<button
				onclick={() => {
					portalForced = !portalForced;
				}}
				class="flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
				style="
					background-color: {portalForced
					? 'color-mix(in srgb, var(--color-accent) 12%, transparent)'
					: 'transparent'};
					color: {portalForced ? 'var(--color-accent)' : 'var(--color-text-tertiary)'};
					border: 1px solid {portalForced
					? 'color-mix(in srgb, var(--color-accent) 30%, transparent)'
					: 'var(--color-border-primary)'};
					transition: all 80ms ease;
				"
				title={portalForced
					? $i18nText('web.routes.mail.ComposePanel.svelte.eacc84eb69')
					: $i18nText('web.routes.mail.ComposePanel.svelte.77aeeee496')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path
						d="M7 11V7a5 5 0 0 1 10 0v4"
					/>
				</svg>
				{$i18nText('web.routes.mail.ComposePanel.svelte.cb068296d5')}
			</button>
		{/if}

		<div class="flex-1"></div>
		{#if compose.saving}
			<span class="text-xs" style="color: var(--color-text-tertiary);"
				>{$i18nText('web.routes.mail.ComposePanel.svelte.e173fd915d')}</span
			>
		{:else if compose.lastSavedAt}
			<span class="text-xs" style="color: var(--color-text-tertiary);"
				>{$i18nText('bound.eb942ed0a1ffbbc628c9.11', {
					p0: String(
						compose.lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
					)
				})}</span
			>
		{/if}
	</div>
</div>

{#if plaintextWarning}
	<ConfirmDialog
		title={$i18nText('web.routes.mail.ComposePanel.svelte.d23806bbc4')}
		message={`${$i18nText('send.noKey', { p0: String(plaintextWarning.plaintext.join(', ')) })} ${
			plaintextWarning.reason === 'mixed'
				? $i18nText('web.routes.mail.ComposePanel.svelte.36feef0f18')
				: $i18nText('web.routes.mail.ComposePanel.svelte.f91cc4e6ea')
		} ${$i18nText('send.protect')}`}
		confirmLabel={$i18nText('web.routes.mail.ComposePanel.svelte.f8a242cdd2')}
		cancelLabel={$i18nText('web.routes.mail.ComposePanel.svelte.05a4aa8a4c')}
		onconfirm={() => {
			plaintextWarning = null;
			plaintextConfirmed = true;
			void handleSend();
		}}
		oncancel={() => (plaintextWarning = null)}
	/>
{/if}

<style>
	/* Editor styles are inside the iframe — only layout CSS needed here */
</style>
