<script lang="ts">
	import { aiSettings } from '$lib/stores/ai-policy';
	import { mailboxLabel } from '@faral/i18n';
	import { escapeHtml as escapeLocalizedHtml } from '@faral/i18n';

	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { decryptMailContent } from '$lib/vault/mail-content.js';
	import { withSharedMailboxKeys } from '$lib/vault/shared-mailbox-crypto.js';
	import DecryptionNotice from '$lib/components/DecryptionNotice.svelte';
	import InviteCard from './InviteCard.svelte';
	import { isInvitePart } from '$lib/calendar/invite.js';
	import { mail } from '$lib/stores/mail.svelte.js';
	import { compose } from '$lib/stores/compose.svelte.js';
	import { agentStore } from '$lib/stores/agent.svelte.js';
	import type { ThreadMessageSnapshot } from '$lib/agent/thread_context.js';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { imageCSP, type BlockedContent } from '$lib/utils/remote-content.js';
	import { sanitizeHTML } from '$lib/utils/sanitize.js';
	import {
		messageForDisplay,
		readAllowedImages,
		rememberAllowedImages,
		sanitizeMessageHTML
	} from '$lib/utils/message-display.js';
	import { contacts } from '$lib/stores/contacts.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { authFetch } from '$lib/api/client.js';
	import { formatRelativeDate, formatFullDate } from '$lib/utils/date.js';
	import { plainTextToHTML } from '$lib/utils/sanitize.js';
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
	} from './viewer-body.js';
	import {
		displayName,
		downloadUrl,
		formatAddresses,
		formatAddressShort,
		formatFileSize,
		senderEmailStr
	} from './mail-format.js';
	import { printDocumentHTML, printMessageHTML } from './thread-print.js';
	import Avatar from '$lib/components/Avatar.svelte';
	import SaveToDriveDialog from '$lib/components/SaveToDriveDialog.svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { blockSender, normalizeSenderAddress } from '$lib/utils/mail-filters.js';
	import { openWindow } from '$lib/utils/platform.js';
	import type { Email, EmailSourceResponse } from '$lib/api/types.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import { activeMailKeys, accountsStore } from '$lib/stores/accounts.svelte.js';
	import type { PrivateKey } from 'openpgp';
	import {
		isPGPEncrypted,
		decryptMessage,
		decryptBinaryMessage,
		detectPGPMIME
	} from '$lib/vault/openpgp.js';
	import { everyRecipientPostQuantum } from '@faral/keys/post-quantum';
	import { verifySignedMail } from '$lib/vault/signature-keys.js';
	import EncryptionMark from '$lib/components/EncryptionMark.svelte';
	import { mailEncryptionMark } from '$lib/utils/mail-encryption.js';
	import {
		ICON_REPLY,
		ICON_REPLY_ALL,
		ICON_FORWARD,
		ICON_MORE,
		ICON_CLOSE,
		ICON_COPY,
		ICON_CHEVRON_RIGHT,
		ICON_ATTACHMENT,
		ICON_STAR,
		ICON_FOLDER,
		ICON_TRASH,
		ICON_USER_PLUS
	} from '$lib/icons.js';

	let expandedMessages = $state<Set<string>>(new Set());
	let expandedQuoted = $state<Set<string>>(new Set());

	// Remote images, and who has asked to see them.
	//
	// A message that fetches an image from the sender's server tells them it was opened, by
	// whom and how often, so nothing remote loads until the reader says so. The decision is
	// per message and is remembered: having asked once, a refresh should not ask again.
	let imagesAllowed = $state<Set<string>>(new Set(readAllowedImages()));

	function allowImages(emailID: string) {
		const next = new Set(imagesAllowed);
		next.add(emailID);
		imagesAllowed = next;
		rememberAllowedImages(emailID);
	}

	/** The body to render: stripped of anything remote unless this message has been allowed. */
	function bodyForDisplay(emailID: string, html: string): BlockedContent {
		return messageForDisplay(html, imagesAllowed.has(emailID));
	}
	let expandedRecipients = $state<Set<string>>(new Set());
	let perMessageMenuOpen = $state<string | null>(null);
	let perMessageMoveOpen = $state<string | null>(null);
	let moreMenuOpen = $state(false);
	// The sender waiting for the user to confirm the block, with the message to move to Trash.
	let pendingBlock = $state<{ address: string; emailId: string } | null>(null);
	let threadMoveOpen = $state(false);
	let saveToDriveAtts = $state<ViewAttachment[]>([]);
	let showSaveToDrive = $state(false);

	const NO_MOVE_ROLES = new Set(['sent', 'drafts']);

	function moveTargetMailboxes() {
		return mail.mailboxes.filter(
			(m) => m.id !== mail.selectedMailboxId && !(m.role && NO_MOVE_ROLES.has(m.role))
		);
	}

	async function handlePerMessageMove(emailId: string, mailboxId: string) {
		perMessageMenuOpen = null;
		perMessageMoveOpen = null;
		try {
			await mail.bulkMove([emailId], mailboxId);
			toast.success($i18nText('web.routes.mail.EmailViewer.svelte.1b8d997b2b'));
		} catch {
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.bc0e22881e'));
		}
	}

	async function handlePerMessageDelete(emailId: string) {
		perMessageMenuOpen = null;
		perMessageMoveOpen = null;
		try {
			await mail.deleteEmail(emailId);
			toast.success($i18nText('web.routes.mail.EmailViewer.svelte.d069124c3e'));
		} catch {
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.e7233a672a'));
		}
	}

	async function handleThreadMove(targetMailboxId: string) {
		threadMoveOpen = false;
		const threadId = mail.selectedEmail?.threadId;
		if (!threadId) return;
		mail.clearSelection();
		try {
			await mail.bulkMoveThreads([threadId], targetMailboxId);
			toast.success($i18nText('web.routes.mail.EmailViewer.svelte.6beb9c56a2'));
		} catch {
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.6b244ca053'));
		}
	}

	async function handleThreadDelete() {
		const threadId = mail.selectedEmail?.threadId;
		if (!threadId) return;
		mail.clearSelection();
		try {
			await mail.bulkDeleteThreads([threadId]);
		} catch {
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.8768aaf7f1'));
		}
	}

	async function handleAddToContacts(email: Email) {
		const sender = email.from?.[0];
		if (!sender) return;
		const [firstName, ...rest] = (sender.name || '').split(' ');
		const lastName = rest.join(' ');
		const id = await contacts.createContact({
			firstName: firstName || undefined,
			lastName: lastName || undefined,
			email: sender.email
		});
		if (id) {
			toast.success(
				$i18nText('dynamic.3954b916cc037ab5', { p0: String(sender.name || sender.email) })
			);
		}
	}

	// --- PGP decryption cache ---
	type DecryptedAttachment = { name: string; type: string; size: number; data: Uint8Array };
	type DecryptedEntry = {
		html: string;
		error?: { reason: string; stage: 'keys' | 'body' };
		signatureValid: boolean | null;
		signerFingerprint?: string;
		attachments?: DecryptedAttachment[];
		/** The stored message has one recipient packet, for the ML-KEM subkey. */
		postQuantum?: boolean;
	};
	let decryptedCache = $state<Map<string, DecryptedEntry>>(new Map());
	let decryptingIds = $state<Set<string>>(new Set());

	function isEncryptedEmail(email: Email): boolean {
		return isPGPEncrypted(textBodyValue(email)) || detectPGPMIME(email.attachments) !== null;
	}

	/** Render why a message cannot be opened, instead of an endless "Decrypting...". */
	function showUndecryptable(email: Email, reason: string, stage: 'keys' | 'body' = 'keys') {
		const next = new Map(decryptedCache);
		next.set(email.id, {
			html: '',
			error: { reason, stage },
			signatureValid: null
		});
		decryptedCache = next;
	}

	async function decryptEmailBody(email: Email) {
		if (decryptingIds.has(email.id) || decryptedCache.has(email.id)) return;

		// Which keys open this depends on which mailbox is selected: the user's own keys for
		// their own mailbox, the resource's keys for a personal or shared one.
		//
		// A failure here has to be shown. Returning quietly leaves the body rendering
		// "Decrypting..." for ever, because that is what it shows for any encrypted message with
		// nothing in the cache — so a shared mailbox the reader holds no key for looked like a
		// decryption that never finished, which is indistinguishable from a hang and says nothing
		// about what to do.
		const resourceId = accountsStore.selectedId;
		let mailKeys: PrivateKey[];
		try {
			mailKeys = await activeMailKeys();
		} catch (err) {
			showUndecryptable(
				email,
				err instanceof Error
					? err.message
					: $i18nText('web.routes.mail.EmailViewer.svelte.c57a150128')
			);
			return;
		}
		if (mailKeys.length === 0) {
			showUndecryptable(email, $i18nText('web.routes.mail.EmailViewer.svelte.2889e4e2bd'));
			return;
		}

		const rawText = textBodyValue(email);
		const pgpMimeBlobId = detectPGPMIME(email.attachments);
		if (!isPGPEncrypted(rawText) && !pgpMimeBlobId) return;

		decryptingIds = new Set([...decryptingIds, email.id]);
		try {
			let pgpMimeBytes: Uint8Array | undefined;
			if (pgpMimeBlobId) {
				const encPart = email.attachments?.find((a) => a.blobId === pgpMimeBlobId);
				const blobName = encPart?.name || 'encrypted.asc';
				const resp = await authFetch(
					`/api/emails/attachments/download/${encodeURIComponent(pgpMimeBlobId)}/${encodeURIComponent(blobName)}`
				);
				if (!resp.ok)
					throw new Error($i18nText('dynamic.b8a502d88dc44c87', { p0: String(resp.status) }));
				pgpMimeBytes = new Uint8Array(await resp.arrayBuffer());
			}
			const {
				html: bodyHtml,
				signatureValid,
				signerFingerprint,
				attachments: decryptedAttachments,
				hasPGPSignature
			} = await (resourceId
				? withSharedMailboxKeys(resourceId, (keys) => {
						mailKeys = keys;
						return decryptMailContent(rawText, pgpMimeBytes, keys);
					})
				: decryptMailContent(rawText, pgpMimeBytes, mailKeys));

			// Show decrypted content immediately
			const next = new Map(decryptedCache);
			// How this copy is encrypted: post-quantum when every recipient packet is ML-KEM
			// (a received message has one for each recipient and one for the sender's copy).
			// That is the purple shield; anything else that opened is ordinary PGP, the green lock.
			const postQuantum = await everyRecipientPostQuantum(
				pgpMimeBytes ? new TextDecoder().decode(pgpMimeBytes) : rawText
			).catch(() => false);
			next.set(email.id, {
				html: bodyHtml,
				signatureValid,
				signerFingerprint,
				attachments: decryptedAttachments,
				postQuantum
			});
			decryptedCache = next;

			// Background: verify signature only for E2E-signed messages
			if (hasPGPSignature) {
				const senderEmail = email.from?.[0]?.email;
				if (senderEmail) {
					// For sent copies (sender is one of our identities), the message
					// is signed with the primary mail key — verify with that key.
					const isSelfSent = (mail.identities ?? []).some(
						(id: { email: string }) => id.email.toLowerCase() === senderEmail.toLowerCase()
					);

					// Check the signature against the sender's key. A sender who replaced their
					// key signed older mail with the key before it: verifySignedMail falls back to
					// the previous keys their identity vouches for. Own mail: every own key.
					const verifyWith = async (keys: import('openpgp').Key[]) => {
						if (pgpMimeBlobId) {
							const encPart = email.attachments?.find((a) => a.blobId === pgpMimeBlobId);
							const blobName = encPart?.name || 'encrypted.asc';
							const resp = await authFetch(
								`/api/emails/attachments/download/${encodeURIComponent(pgpMimeBlobId)}/${encodeURIComponent(blobName)}`
							);
							if (!resp.ok) return null;
							const rawBytes = new Uint8Array(await resp.arrayBuffer());
							const textContent = new TextDecoder().decode(rawBytes);
							if (textContent.includes('-----BEGIN PGP MESSAGE-----')) {
								return decryptMessage({
									armoredMessage: textContent,
									privateKey: mailKeys,
									senderPublicKey: keys
								});
							}
							return decryptBinaryMessage({
								binaryMessage: rawBytes,
								privateKey: mailKeys,
								senderPublicKey: keys
							});
						}
						return decryptMessage({
							armoredMessage: rawText,
							privateKey: mailKeys,
							senderPublicKey: keys
						});
					};

					// In a mailbox of its own, mail sent as that mailbox is signed with its key.
					const mailboxKeys = resourceId ? mailKeys.map((k) => k.toPublic()) : [];
					const sentHere =
						isSelfSent ||
						(!!resourceId &&
							accountsStore.selected?.address?.toLowerCase() === senderEmail.toLowerCase());
					verifySignedMail(senderEmail, sentHere && !!vault.mailPrivateKey, verifyWith, mailboxKeys)
						.then((verified) => {
							if (!verified) return;
							// Update cache with verified signature status
							const updated = new Map(decryptedCache);
							const existing = updated.get(email.id);
							if (existing) {
								updated.set(email.id, {
									...existing,
									signatureValid: verified.signatureValid,
									signerFingerprint: verified.signerFingerprint
								});
								decryptedCache = updated;
							}
						})
						.catch(() => {
							// Verification failed — leave as unverified
						});
				}
			}
		} catch (err) {
			showUndecryptable(
				email,
				err instanceof Error
					? err.message
					: $i18nText('web.routes.mail.EmailViewer.svelte.62b8f3bb53'),
				'body'
			);
		} finally {
			const ids = new Set(decryptingIds);
			ids.delete(email.id);
			decryptingIds = ids;
		}
	}

	// Trigger decryption for encrypted emails when vault is unlocked
	$effect(() => {
		if (!vault.mailPrivateKey) return;
		const emails = mail.selectedThread?.emails;
		if (!emails) return;
		for (const email of emails) {
			if (
				isEncryptedEmail(email) &&
				!decryptedCache.has(email.id) &&
				!decryptingIds.has(email.id)
			) {
				void decryptEmailBody(email);
			}
		}
	});

	let threadStateKey = $state('');
	let sourceInspectorOpen = $state(false);
	let sourceInspectorMode = $state<'headers' | 'source'>('headers');
	let sourceInspectorLoading = $state(false);
	let sourceInspectorError = $state('');
	let sourceInspectorNotice = $state('');
	let sourceInspectorEmailID = $state<string | null>(null);
	let sourceInspector = $state<EmailSourceResponse | null>(null);

	// Get thread emails sorted newest first (descending).
	// Uses the threadedEmails groups (which are mailbox-filtered) as ground truth for which
	// emails belong to the current folder. Full body content comes from selectedThread.emails.
	function getThreadEmails(): Email[] {
		const currentMailboxId = mail.selectedMailboxId;
		const selectedMailbox = currentMailboxId
			? mail.mailboxes.find((m) => m.id === currentMailboxId)
			: undefined;
		const includeDrafts = selectedMailbox?.role === 'drafts';
		const cutoff = mail.threadViewCutoffTime;

		const threadId = mail.selectedEmail?.threadId;

		// Determine which email IDs belong to this thread in the current mailbox
		// by looking at the threadedEmails groups (same source as the email list).
		const threadGroup = threadId
			? (mail.searchQuery ? mail.threadedSearchResults : mail.threadedEmails).find(
					(g) => g.threadId === threadId
				)
			: null;

		if (threadGroup && mail.selectedThread && mail.selectedThread.emails.length > 0) {
			const allowedIds = new Set(threadGroup.emails.map((e) => e.id));

			// Build map of full email objects from selectedThread (has body content)
			const fullEmailMap = new Map<string, Email>();
			for (const email of mail.selectedThread.emails) {
				if (!includeDrafts && email.keywords?.$draft) continue;
				fullEmailMap.set(email.id, email);
			}

			// Only include emails that are in the current mailbox group
			let result: Email[] = [];
			for (const id of allowedIds) {
				const full = fullEmailMap.get(id);
				if (full) result.push(full);
			}

			// Ensure selectedEmail is included (it may have been loaded separately)
			if (
				mail.selectedEmail &&
				allowedIds.has(mail.selectedEmail.id) &&
				!result.some((e) => e.id === mail.selectedEmail!.id)
			) {
				result.push(mail.selectedEmail);
			}

			// Filter to only emails up to (and including) the cutoff timestamp
			if (cutoff != null) {
				result = result.filter((e) => emailTimestamp(e) <= cutoff);
			}
			return result.sort((a, b) => emailTimestamp(b) - emailTimestamp(a));
		}

		// Fallback: no thread group found — show selectedThread.emails filtered by mailbox IDs
		if (mail.selectedThread && mail.selectedThread.emails.length > 0) {
			const byID = new Map<string, Email>();
			for (const email of mail.selectedThread.emails) {
				if (!includeDrafts && email.keywords?.$draft) continue;
				byID.set(email.id, email);
			}
			if (
				mail.selectedEmail &&
				(includeDrafts || !mail.selectedEmail.keywords?.$draft) &&
				!byID.has(mail.selectedEmail.id)
			) {
				byID.set(mail.selectedEmail.id, mail.selectedEmail);
			}
			let result = [...byID.values()];
			if (currentMailboxId) {
				result = result.filter((e) => e.mailboxIds[currentMailboxId]);
			}
			if (cutoff != null) {
				result = result.filter((e) => emailTimestamp(e) <= cutoff);
			}
			return result.sort((a, b) => emailTimestamp(b) - emailTimestamp(a));
		}

		if (mail.selectedEmail && (includeDrafts || !mail.selectedEmail.keywords?.$draft)) {
			return [mail.selectedEmail];
		}
		return [];
	}

	/** Check if any email in the current thread is flagged. */
	function isThreadFlagged(): boolean {
		const threadEmails = mail.selectedThread?.emails;
		if (threadEmails && threadEmails.length > 0) {
			return threadEmails.some((e) => !!e.keywords?.['$flagged']);
		}
		return !!mail.selectedEmail?.keywords?.['$flagged'];
	}

	/** Toggle star: unflag the flagged email, or flag the latest email. */
	function handleStarToggle() {
		const threadEmails = mail.selectedThread?.emails;
		if (threadEmails && threadEmails.length > 0) {
			const flagged = threadEmails.find((e) => !!e.keywords?.['$flagged']);
			if (flagged) {
				mail
					.toggleStar(flagged.id)
					.catch(() => toast.error($i18nText('web.routes.mail.EmailViewer.svelte.7f1c8b68e3')));
				return;
			}
		}
		const id = mail.selectedEmail?.id;
		if (id)
			mail
				.toggleStar(id)
				.catch(() => toast.error($i18nText('web.routes.mail.EmailViewer.svelte.67fc9c43a9')));
	}

	function isExpanded(emailId: string, _emails: Email[]): boolean {
		return expandedMessages.has(emailId);
	}

	function toggleExpand(emailId: string) {
		const next = new Set(expandedMessages);
		if (next.has(emailId)) {
			next.delete(emailId);
		} else {
			next.add(emailId);
		}
		expandedMessages = next;
	}

	function toggleQuoted(emailId: string) {
		const next = new Set(expandedQuoted);
		if (next.has(emailId)) {
			next.delete(emailId);
		} else {
			next.add(emailId);
		}
		expandedQuoted = next;
	}

	function toggleRecipients(emailId: string) {
		const next = new Set(expandedRecipients);
		if (next.has(emailId)) {
			next.delete(emailId);
		} else {
			next.add(emailId);
		}
		expandedRecipients = next;
	}

	function getEmailBody(email: Email): string {
		if (!email) return '';

		// Check PGP decryption cache first
		if (isEncryptedEmail(email)) {
			const cached = decryptedCache.get(email.id);
			// The decrypted message's own HTML: sanitized like any other body.
			if (cached) return sanitizeMessageHTML(cached.html);

			if (vault.mailPrivateKey) {
				// Decryption is triggered by $effect — show loading
				return (
					'<div style="display:flex;align-items:center;gap:8px;padding:24px 0;color:var(--color-text-tertiary);"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg> ' +
					escapeLocalizedHtml($i18nText('htmlLabel.0c77359dc3a087216ad9.2')) +
					'</div>'
				);
			}

			// Vault not unlocked — show encrypted placeholder
			return (
				'<div style="display:flex;align-items:center;gap:8px;padding:24px 0;color:var(--color-text-tertiary);"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg> ' +
				escapeLocalizedHtml($i18nText('htmlLabel.0c77359dc3a087216ad9.3')) +
				'</div>'
			);
		}

		const textValue = textBodyValue(email);
		const htmlValue = htmlBodyValue(email);

		// Some servers auto-generate a very plain htmlBody for text emails where line breaks
		// collapse. Prefer textBody rendering when HTML has no meaningful structure.
		if (textValue && shouldPreferTextBody(textValue, htmlValue)) {
			return plainTextToHTML(textValue);
		}

		if (htmlValue) return sanitizeMessageHTML(htmlValue);
		if (textValue) return plainTextToHTML(textValue);

		return (
			'<p style="color: var(--color-text-tertiary);">' +
			escapeLocalizedHtml($i18nText('htmlLabel.92e8982a5c1ab5d57a87.0')) +
			'</p>'
		);
	}

	type ViewAttachment = { name: string; type: string; size: number } & (
		{ source: 'jmap'; blobId: string } | { source: 'decrypted'; data: Uint8Array }
	);

	function getAttachments(email: Email): ViewAttachment[] {
		// For decrypted PGP/MIME emails, use attachments from the decrypted content
		const cached = decryptedCache.get(email.id);
		if (cached?.attachments && cached.attachments.length > 0) {
			return cached.attachments.map((a) => ({
				source: 'decrypted' as const,
				name: a.name,
				type: a.type,
				size: a.size,
				data: a.data
			}));
		}

		// Fallback: JMAP attachments (non-encrypted emails)
		if (!email.attachments || email.attachments.length === 0) return [];
		return email.attachments
			.filter((a) => a.blobId && !isSignaturePart(a))
			.map((a) => ({
				source: 'jmap' as const,
				blobId: a.blobId!,
				name: a.name || $i18nText('web.routes.mail.EmailViewer.svelte.32d7d1a9f4'),
				type: a.type || 'application/octet-stream',
				size: a.size || 0
			}));
	}

	/** The text of a mail's invitation part, decrypted or fetched. */
	async function attachmentText(att: ViewAttachment): Promise<string> {
		if (att.source === 'decrypted') return new TextDecoder().decode(att.data);
		const res = await authFetch(downloadUrl(att.blobId, att.name));
		if (!res.ok) throw new Error('Download failed');
		return res.text();
	}

	/** The addresses the user may answer an invitation as, in the mailbox in view. */
	function inviteAddresses(): string[] {
		const addresses = (mail.identities ?? []).map((identity) => identity.email);
		if (auth.user?.email) addresses.push(auth.user.email);
		if (accountsStore.selectedId && accountsStore.selected.address)
			addresses.push(accountsStore.selected.address);
		return addresses;
	}

	function downloadAttachment(att: ViewAttachment) {
		if (att.source === 'decrypted') {
			const blob = new Blob([att.data as BlobPart], { type: att.type });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = att.name;
			a.click();
			URL.revokeObjectURL(url);
		} else {
			handleAttachmentDownload(new Event('click'), att.blobId, att.name);
		}
	}

	function promptSaveToDrive(atts: ViewAttachment[]) {
		saveToDriveAtts = atts;
		showSaveToDrive = true;
	}

	async function doSaveToDrive(folderId: string | null) {
		showSaveToDrive = false;
		const { uploadDriveFile } = await import('$lib/vault/drive-files.js');
		let saved = 0;
		for (const att of saveToDriveAtts) {
			try {
				let file: File;
				if (att.source === 'decrypted') {
					file = new File([att.data as BlobPart], att.name, { type: att.type });
				} else {
					const res = await authFetch(downloadUrl(att.blobId, att.name));
					if (!res.ok) throw new Error('Download failed');
					const blob = await res.blob();
					file = new File([blob], att.name, { type: att.type });
				}
				await uploadDriveFile(file, folderId);
				saved++;
			} catch {
				toast.error($i18nText('dynamic.aee6d567337b9d1b', { p0: String(att.name) }));
			}
		}
		if (saved > 0) {
			toast.success(
				saved === 1
					? $i18nText('context.206696c78270e354', { p0: String(saveToDriveAtts[0].name) })
					: $i18nText('context.0d5a9e624c92937a', { p0: String(saved) })
			);
		}
		saveToDriveAtts = [];
	}

	async function handleAttachmentDownload(e: Event, blobId: string, name: string) {
		e.preventDefault();
		try {
			const res = await authFetch(downloadUrl(blobId, name));
			if (!res.ok) throw new Error('Download failed');
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = name;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.cfb0068d84'));
		}
	}

	function actionMailboxTarget(fallback: Email): Email {
		const selectedMailboxID = mail.selectedMailboxId;
		const thread = mail.selectedThread;
		if (!selectedMailboxID || !thread?.emails?.length) return fallback;

		const scoped = thread.emails
			.filter((e) => !!e.mailboxIds?.[selectedMailboxID] && !e.keywords?.$draft)
			.sort((a, b) => emailTimestamp(b) - emailTimestamp(a));

		return scoped[0] ?? fallback;
	}

	/** The sender address "Block sender" acts on, or null when the menu must not offer it: in a
	 *  shared mailbox (the block list belongs to the user's own account), for the user's own
	 *  address, or when the sender has no plain address. */
	function blockableSender(email: Email): string | null {
		if (accountsStore.selectedId) return null;
		const address = normalizeSenderAddress(senderEmailStr(email.from));
		if (!address || address === auth.user?.email?.toLowerCase()) return null;
		return address;
	}

	async function confirmBlock(address: string, emailId: string) {
		try {
			const result = await blockSender(address);
			toast.success(
				result === 'already-blocked'
					? $i18nText('context.a7420fe02267b016', { p0: String(address) })
					: $i18nText('context.039eb4ec99c6f230', { p0: String(address) })
			);
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('web.routes.mail.EmailViewer.svelte.80a429c695')
			);
			return;
		}
		// Trash, not a hard delete: a mistaken block can still get this message back.
		await mail
			.deleteEmail(emailId)
			.catch(() => toast.error($i18nText('web.routes.mail.EmailViewer.svelte.e9662500eb')));
	}

	function readToggleAction(email: Email): 'Mark as unread' | 'Mark as read' {
		const target = actionMailboxTarget(email);
		return target.keywords?.$seen ? 'Mark as unread' : 'Mark as read';
	}

	async function openSourceInspector(mode: 'headers' | 'source', fallback: Email) {
		const target = actionMailboxTarget(fallback);
		sourceInspectorMode = mode;
		sourceInspectorOpen = true;
		sourceInspectorError = '';
		sourceInspectorNotice = '';

		if (sourceInspector && sourceInspectorEmailID === target.id) {
			return;
		}

		sourceInspectorLoading = true;
		try {
			sourceInspector = await mail.getEmailSource(target.id);
			sourceInspectorEmailID = target.id;
		} catch {
			sourceInspector = buildSyntheticSource(target);
			sourceInspectorEmailID = target.id;
			sourceInspectorNotice = $i18nText('web.routes.mail.EmailViewer.svelte.871829fe59');
		} finally {
			sourceInspectorLoading = false;
		}
	}

	function handleAction(action: string, email?: Email) {
		const target = email ?? mail.selectedEmail;
		if (!target) return;
		const mailboxTarget = actionMailboxTarget(target);

		// Extract decrypted body for encrypted emails
		const cached = decryptedCache.get(target.id);
		let decryptedText: string | undefined;
		let decryptedHtml: string | undefined;
		if (cached?.html) {
			decryptedHtml = cached.html;
			decryptedText = replyTextFromHTML(cached.html);
		}
		// A message with no signature inside its encryption arrived unencrypted and was only
		// stored encrypted (the grey shield). Quoting it to someone without a key is ordinary
		// mail and is not asked about.
		const arrivedEncrypted = cached?.signatureValid != null;

		switch (action) {
			case 'Reply':
				compose.openReply(target, decryptedText, decryptedHtml, arrivedEncrypted);
				break;
			case 'Reply All':
				compose.openReplyAll(
					target,
					auth.user?.email ?? '',
					decryptedText,
					decryptedHtml,
					arrivedEncrypted
				);
				break;
			case 'Forward':
				compose.openForward(
					target,
					decryptedText,
					decryptedHtml,
					cached?.attachments,
					arrivedEncrypted
				);
				break;
			case 'Mark as unread':
				mail
					.markUnread(mailboxTarget.id)
					.then(() => toast.success($i18nText('web.routes.mail.EmailViewer.svelte.ddf43ca19f')))
					.catch(() => toast.error($i18nText('web.routes.mail.EmailViewer.svelte.1e00f3170b')));
				break;
			case 'Mark as read':
				mail
					.markRead(mailboxTarget.id)
					.then(() => toast.success($i18nText('web.routes.mail.EmailViewer.svelte.9b071cab4c')))
					.catch(() => toast.error($i18nText('web.routes.mail.EmailViewer.svelte.fd29289c4d')));
				break;
			case 'View message source':
				void openSourceInspector('source', target);
				break;
			case 'Print':
				printThread();
				break;
			case 'Report spam':
				mail
					.reportSpam(mailboxTarget.id)
					.then(() => toast.success($i18nText('web.routes.mail.EmailViewer.svelte.9aa6653cf7')))
					.catch(() => toast.error($i18nText('web.routes.mail.EmailViewer.svelte.ba1373787e')));
				break;
			case 'Block sender': {
				const address = blockableSender(target);
				if (address) pendingBlock = { address, emailId: mailboxTarget.id };
				break;
			}
			default:
				toast.info($i18nText('dynamic.162260427b949535', { p0: String(action) }));
		}
	}

	/** Build one ThreadMessageSnapshot for the agent. Prefers decrypted
	 *  content when the message was encrypted; falls back to the raw
	 *  text body for plain mail. Returns `undecryptable: true` when an
	 *  encrypted message has no cached plaintext (decryption failed or
	 *  never ran) — Amal sees the gap rather than a misleading silence. */
	function snapshotForMessage(email: Email): ThreadMessageSnapshot {
		const from = formatAddresses(email.from) || '(unknown sender)';
		const date =
			formatFullDate(email.receivedAt || email.sentAt || '', $languageLocale) || '(unknown date)';
		const cached = decryptedCache.get(email.id);

		if (isEncryptedEmail(email)) {
			if (cached?.html) {
				return { from, date, body: htmlToPlainText(cached.html) };
			}
			return { from, date, body: '', undecryptable: true };
		}

		if (cached?.html) {
			return { from, date, body: htmlToPlainText(cached.html) };
		}
		const raw = textBodyValue(email);
		return { from, date, body: raw.trim() };
	}

	async function handleReplyWithAI() {
		const threadEmails = [...getThreadEmails()].sort(
			(a, b) => emailTimestamp(a) - emailTimestamp(b)
		);
		if (threadEmails.length === 0) {
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.10855ebae5'));
			return;
		}
		const latest = threadEmails[threadEmails.length - 1];

		// Make sure every encrypted message in the thread has been
		// decrypted before snapshotting. decryptEmailBody is a no-op
		// when the cache is already populated, so re-running on already
		// expanded messages is cheap.
		try {
			await Promise.all(
				threadEmails.filter((e) => isEncryptedEmail(e)).map((e) => decryptEmailBody(e))
			);
		} catch (err) {
			console.warn('[reply-with-ai] thread decrypt failed', err);
			// Continue anyway — missing messages get flagged undecryptable
			// in the snapshot, the assist session still runs.
		}

		const messages = threadEmails.map(snapshotForMessage);
		const subject = mail.selectedEmail?.subject ?? latest.subject ?? '';

		// Open the reply scaffold in compose first so revise_draft is
		// available when Amal lands its first tool call.
		const latestCached = decryptedCache.get(latest.id);
		let latestText: string | undefined;
		let latestHtml: string | undefined;
		if (latestCached?.html) {
			latestHtml = latestCached.html;
			latestText = htmlToPlainText(latestCached.html);
		}
		compose.openReply(latest, latestText, latestHtml);

		await agentStore.startReplyAssist({
			threadSnapshot: { subject, messages }
		});
	}

	function printThread() {
		const threadEmails = [...getThreadEmails()].sort(
			(a, b) => emailTimestamp(a) - emailTimestamp(b)
		);
		if (threadEmails.length === 0) {
			toast.info($i18nText('web.routes.mail.EmailViewer.svelte.45bc9cb92b'));
			return;
		}

		const subject =
			(
				mail.selectedEmail?.subject ||
				threadEmails.at(-1)?.subject ||
				$i18nText('web.routes.mail.EmailViewer.svelte.ba552dd3e3')
			).trim() || $i18nText('web.routes.mail.EmailViewer.svelte.ba552dd3e3');
		const isConversationPrint = threadEmails.length > 1;

		const messagesHTML = threadEmails
			.map((msg) => {
				const fullBody = getEmailBody(msg);
				const processed = processBody(fullBody);
				// Printing renders the message too, so it honours the same decision — otherwise
				// printing a message would quietly tell the sender it had been opened.
				// The print page is the app's own document, not a frame of the message: a style
				// block of the message would restyle the page, and could hide who sent it.
				const forPrint = (html: string) =>
					sanitizeHTML(bodyForDisplay(msg.id, html).html, { styles: 'none' });
				const bodyMain = forPrint(processed.main || fullBody);
				const quotedForPrint = processed.quoted ? forPrint(processed.quoted) : '';
				return printMessageHTML({
					from:
						formatAddresses(msg.from) || $i18nText('web.routes.mail.EmailViewer.svelte.bef4c6b8eb'),
					to: formatAddresses(msg.to) || '',
					cc: formatAddresses(msg.cc) || '',
					date: formatFullDate(msg.receivedAt || msg.sentAt || '', $languageLocale),
					bodyHTML: isConversationPrint
						? bodyMain
						: `${bodyMain}${quotedForPrint ? `<div class="quoted">${quotedForPrint}</div>` : ''}`,
					bodyTextLength: bodyMain
						.replace(/<[^>]+>/g, ' ')
						.replace(/\s+/g, ' ')
						.trim().length,
					attachments: getAttachments(msg)
				});
			})
			.join('\n');

		const docHTML = printDocumentHTML({
			subject,
			messageCount: threadEmails.length,
			printedAt: new Date().toLocaleString($languageLocale),
			messagesHTML,
			// Remote images only when the reader allowed them for a message that is printed;
			// the bodies of the other messages have none left.
			policy: imageCSP(threadEmails.some((msg) => imagesAllowed.has(msg.id)))
		});

		const printWindow = window.open('', '_blank');
		if (!printWindow) {
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.e396eac5ed'));
			return;
		}

		try {
			printWindow.document.open();
			printWindow.document.write(docHTML);
			printWindow.document.close();
			printWindow.focus();
			printWindow.addEventListener('load', () => {
				setTimeout(() => printWindow.print(), 80);
			});
			printWindow.addEventListener('afterprint', () => {
				printWindow.close();
			});
		} catch {
			try {
				printWindow.close();
			} catch {
				// no-op
			}
			toast.error($i18nText('web.routes.mail.EmailViewer.svelte.7c8d29d9f6'));
		}
	}

	function inspectorText(): string {
		if (!sourceInspector) return '';
		if (sourceInspectorMode === 'headers') {
			return sourceInspector.headers.map((h) => `${h.name}: ${h.value}`).join('\n');
		}
		return sourceInspector.source ?? '';
	}

	async function copyInspector() {
		const text = inspectorText();
		if (!text) {
			toast.info($i18nText('web.routes.mail.EmailViewer.svelte.71739a875c'));
			return;
		}

		try {
			await navigator.clipboard.writeText(text);
			toast.success(
				sourceInspectorMode === 'headers'
					? $i18nText('context.a773a613f6a078fe')
					: $i18nText('context.8a29caf5d3a2ef87')
			);
			return;
		} catch {
			// Fallback for browsers/contexts where Clipboard API is unavailable.
		}

		try {
			const textarea = document.createElement('textarea');
			textarea.value = text;
			textarea.setAttribute('readonly', '');
			textarea.style.position = 'fixed';
			textarea.style.opacity = '0';
			document.body.appendChild(textarea);
			textarea.select();
			const ok = document.execCommand('copy');
			document.body.removeChild(textarea);
			if (ok) {
				toast.success(
					sourceInspectorMode === 'headers'
						? $i18nText('context.a773a613f6a078fe')
						: $i18nText('context.8a29caf5d3a2ef87')
				);
				return;
			}
		} catch {
			// no-op
		}

		toast.error($i18nText('web.routes.mail.EmailViewer.svelte.16e81b1344'));
	}

	$effect(() => {
		const threadEmails = getThreadEmails();
		const ids = threadEmails.map((e) => e.id).join(',');
		if (ids !== threadStateKey) {
			threadStateKey = ids;
			// Expand all messages in the thread by default
			expandedMessages = new Set(threadEmails.map((e) => e.id));
			expandedQuoted = new Set();
			expandedRecipients = new Set();
			moreMenuOpen = false;
			threadMoveOpen = false;
			perMessageMenuOpen = null;
			sourceInspectorOpen = false;
			decryptedCache = new Map();
			decryptingIds = new Set();
		}
	});
</script>

<svelte:window
	onclick={(e) => {
		if (moreMenuOpen && !(e.target as HTMLElement)?.closest('.more-menu')) {
			moreMenuOpen = false;
		}
		if (threadMoveOpen && !(e.target as HTMLElement)?.closest('.more-menu')) {
			threadMoveOpen = false;
		}
		if (perMessageMenuOpen && !(e.target as HTMLElement)?.closest('.msg-action-menu')) {
			perMessageMenuOpen = null;
		}
	}}
/>

{#if mail.selectedEmail}
	{@const threadEmails = getThreadEmails()}
	{@const isConversation = threadEmails.length > 1}
	{@const subject = mail.selectedEmail.subject}
	{@const latestMessage = threadEmails.length ? threadEmails[0] : mail.selectedEmail}

	<!-- Subject bar with close -->
	<div
		class="flex shrink-0 items-center gap-3 border-b px-6 py-2.5"
		style="border-color: var(--color-border-primary);"
	>
		<h2
			class="flex-1 truncate text-base font-semibold"
			style="color: var(--color-text-primary);"
			title={subject || $i18nText('web.routes.mail.EmailViewer.svelte.b7e83a3296')}
		>
			{subject || $i18nText('web.routes.mail.EmailViewer.svelte.f1aa2216fa')}
			{#if isConversation}
				<span class="ml-1 text-sm font-normal" style="color: var(--color-text-tertiary);">
					({threadEmails.length})
				</span>
			{/if}
		</h2>
		<button
			onclick={() => mail.clearSelection()}
			class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md"
			style="color: var(--color-text-tertiary);"
			title={$i18nText('web.routes.mail.EmailViewer.svelte.27eb217ca2')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
			</svg>
		</button>
	</div>

	<!-- Action toolbar -->
	<div
		class="flex shrink-0 flex-wrap items-center gap-1 overflow-visible border-b px-4 py-1.5"
		style="border-color: var(--color-border-secondary);"
	>
		<button
			onclick={() => handleAction('Reply', latestMessage)}
			class="action-btn flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs"
			style="color: var(--color-text-secondary);"
			title={$i18nText('web.routes.mail.EmailViewer.svelte.609f272f9a')}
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
			{$i18nText('web.routes.mail.EmailViewer.svelte.1b97adc63f')}
		</button>
		<button
			onclick={() => handleAction('Reply All', latestMessage)}
			class="action-btn flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs"
			style="color: var(--color-text-secondary);"
			title={$i18nText('web.routes.mail.EmailViewer.svelte.ae50e23648')}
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
			{$i18nText('web.routes.mail.EmailViewer.svelte.e5b24b34f4')}
		</button>
		<button
			onclick={() => handleAction('Forward', latestMessage)}
			class="action-btn flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs"
			style="color: var(--color-text-secondary);"
			title={$i18nText('web.routes.mail.EmailViewer.svelte.dd90fdd3ce')}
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
			{$i18nText('web.routes.mail.EmailViewer.svelte.79f43c4352')}
		</button>
		{#if $aiSettings?.enabled}
			<button
				onclick={() => void handleReplyWithAI()}
				class="action-btn flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs"
				style="color: var(--color-text-secondary);"
				title={$i18nText('web.routes.mail.EmailViewer.svelte.f61055e2f5')}
				aria-label={$i18nText('web.routes.mail.EmailViewer.svelte.7a7a6e9f03')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					viewBox="0 0 24 24"
				>
					<path d="M12 3l1.9 5.5L19 10l-5.1 1.5L12 17l-1.9-5.5L5 10l5.1-1.5z" />
					<path d="M19 4v3M21 5h-3M5 17v3M7 18H4" />
				</svg>
				{$i18nText('web.routes.mail.EmailViewer.svelte.bf375a8a8a')}
			</button>
		{/if}
		<button
			onclick={() => {
				const id = mail.selectedEmail?.id;
				if (id)
					openWindow(`/mail/popout/${id}`, {
						title:
							mail.selectedEmail?.subject ||
							$i18nText('web.routes.mail.EmailViewer.svelte.8a7ff4c84c')
					});
			}}
			class="action-btn flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs"
			style="color: var(--color-text-secondary);"
			title={$i18nText('web.routes.mail.EmailViewer.svelte.b20379ce55')}
		>
			<svg
				class="h-3.5 w-3.5"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25"
				/>
			</svg>
			{$i18nText('web.routes.mail.EmailViewer.svelte.60fb26181d')}
		</button>

		<!-- Star toggle (thread-level: checks any email in thread) -->
		<button
			onclick={handleStarToggle}
			class="action-btn flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
			style="color: {isThreadFlagged() ? 'var(--color-warning)' : 'var(--color-text-tertiary)'};"
			title={isThreadFlagged()
				? $i18nText('context.cb2e0b5fb96bb678')
				: $i18nText('context.25f20f9405d644dd')}
		>
			<svg
				class="h-4 w-4"
				fill={isThreadFlagged() ? 'var(--color-warning)' : 'none'}
				stroke="currentColor"
				stroke-width={isThreadFlagged() ? '1' : '2'}
				viewBox="0 0 24 24"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_STAR} />
			</svg>
		</button>

		<!-- Move (thread-level) -->
		<div class="more-menu relative">
			<button
				onclick={() => {
					threadMoveOpen = !threadMoveOpen;
				}}
				class="action-btn flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.mail.EmailViewer.svelte.2470e3cf95')}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
				</svg>
			</button>
			{#if threadMoveOpen}
				<div
					class="absolute right-0 top-full z-50 mt-1 min-w-[160px] rounded-lg border py-1"
					style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown); animation: slideUp 100ms ease;"
				>
					{#each moveTargetMailboxes() as mb}
						<button
							onclick={() => handleThreadMove(mb.id)}
							class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
							style="color: var(--color-text-secondary); transition: background-color 80ms ease;"
						>
							{$mailboxLabel(mb)}
						</button>
					{/each}
				</div>
			{/if}
		</div>

		<!-- Delete (thread-level) -->
		<button
			onclick={() => handleThreadDelete()}
			class="action-btn flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
			style="color: var(--color-text-tertiary);"
			title={$i18nText('web.routes.mail.EmailViewer.svelte.aae73334f8')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
			</svg>
		</button>

		<!-- More menu -->
		<div class="more-menu relative">
			<button
				onclick={() => {
					moreMenuOpen = !moreMenuOpen;
				}}
				class="action-btn flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.mail.EmailViewer.svelte.2ef2abe564')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} />
				</svg>
			</button>

			{#if moreMenuOpen}
				<div
					class="absolute left-0 top-full z-50 mt-1 w-52 rounded-lg border py-1"
					style="
						background-color: var(--color-bg-elevated);
						border-color: var(--color-border-primary);
						box-shadow: var(--shadow-dropdown);
						animation: slideUp 100ms ease;
					"
				>
					<button
						onclick={() => {
							moreMenuOpen = false;
							handleAction(readToggleAction(latestMessage), latestMessage);
						}}
						class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
						style="color: var(--color-text-secondary); transition: background-color 80ms ease;"
					>
						{readToggleAction(latestMessage) === 'Mark as unread'
							? $i18nText('context.e4c8a9cfd40dc20a')
							: $i18nText('context.3af6f47ecffc6dc9')}
					</button>

					<button
						onclick={() => {
							moreMenuOpen = false;
							handleAction('View message source', latestMessage);
						}}
						class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
						style="color: var(--color-text-secondary); transition: background-color 80ms ease;"
					>
						{$i18nText('web.routes.mail.EmailViewer.svelte.2a8896dd73')}
					</button>
					<button
						onclick={() => {
							moreMenuOpen = false;
							handleAction('Print', latestMessage);
						}}
						class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
						style="color: var(--color-text-secondary); transition: background-color 80ms ease;"
					>
						{$i18nText('web.routes.mail.EmailViewer.svelte.9cd10e4712')}
					</button>
					<button
						onclick={() => {
							moreMenuOpen = false;
							handleAction('Report spam', latestMessage);
						}}
						class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
						style="color: var(--color-text-secondary); transition: background-color 80ms ease;"
					>
						{$i18nText('web.routes.mail.EmailViewer.svelte.ebebeda414')}
					</button>
					{#if blockableSender(latestMessage)}
						<button
							onclick={() => {
								moreMenuOpen = false;
								handleAction('Block sender', latestMessage);
							}}
							class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
							style="color: var(--color-text-secondary); transition: background-color 80ms ease;"
						>
							{$i18nText('web.routes.mail.EmailViewer.svelte.2402026e36')}
						</button>
					{/if}
				</div>
			{/if}
		</div>

		<div class="flex-1"></div>

		<!-- Timestamp of latest -->
		<span
			class="shrink-0 text-xs"
			style="color: var(--color-text-tertiary);"
			title={formatFullDate(mail.selectedEmail.receivedAt, $languageLocale)}
		>
			{formatRelativeDate(mail.selectedEmail.receivedAt, $languageLocale)}
		</span>
	</div>

	<!-- Scrollable content — stacked conversation -->
	<div class="flex-1 overflow-y-auto">
		{#each threadEmails as email (email.id)}
			{@const expanded = isExpanded(email.id, threadEmails)}
			{@const body = expanded ? getEmailBody(email) : ''}
			{@const processed = expanded ? processBody(body) : { main: '', quoted: '' }}
			{@const recipientsAreExpanded = expandedRecipients.has(email.id)}

			{#if expanded}
				<!-- Expanded message -->
				<div class="border-b" style="border-color: var(--color-border-secondary);">
					<!-- Sender header — clickable to collapse (except last message) -->
					{#snippet senderHeader()}
						<div class="flex items-start gap-3">
							{#if isConversation}
								<svg
									class="mt-3 h-3 w-3 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									style="color: var(--color-text-tertiary); transform: rotate(90deg); transition: transform 120ms ease;"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
								</svg>
							{/if}
							<Avatar email={senderEmailStr(email.from)} name={displayName(email.from)} size={36} />
							<div class="min-w-0 flex-1">
								<div
									class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
									style="overflow: hidden;"
								>
									<span class="text-sm font-semibold" style="color: var(--color-text-primary);">
										{displayName(email.from)}
									</span>
									{#if senderEmailStr(email.from)}
										<span
											class="truncate text-xs"
											style="color: var(--color-text-tertiary); max-width: 200px;"
										>
											&lt;{senderEmailStr(email.from)}&gt;
										</span>
										{#if email.from?.[0]?.email && !contacts.isKnownContact(email.from[0].email)}
											<button
												class="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] transition-colors hover:bg-[var(--color-bg-tertiary)]"
												style="color: var(--color-text-tertiary);"
												title={$i18nText('context.6f3a92d7a11b3f09', {
													p0: String(displayName(email.from))
												})}
												onclick={() => handleAddToContacts(email)}
											>
												<svg
													class="h-3 w-3"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle
														cx="9"
														cy="7"
														r="4"
													/><line x1="19" y1="8" x2="19" y2="14" /><line
														x1="22"
														y1="11"
														x2="16"
														y2="11"
													/></svg
												>
												{$i18nText('web.routes.mail.EmailViewer.svelte.11ad1cf1ad')}
											</button>
										{/if}
									{/if}
									<span
										class="shrink-0 text-xs"
										style="color: var(--color-text-tertiary);"
										title={formatFullDate(email.receivedAt, $languageLocale)}
									>
										{formatRelativeDate(email.receivedAt, $languageLocale)}
									</span>
									{#if isEncryptedEmail(email)}
										{@const decrypted = decryptedCache.get(email.id)}
										{@const sentMailboxId = mail.mailboxes.find((m) => m.role === 'sent')?.id}
										{@const isInSent = !!(sentMailboxId && email.mailboxIds?.[sentMailboxId])}
										{#if decrypted?.error}
											<span class="text-xs" style="color: var(--color-text-secondary);"
												>{$i18nText('web.routes.mail.EmailViewer.svelte.7ba6b4127e')}</span
											>
										{:else if decrypted}
											<!-- One shield; its colour says how, the text on hover says what. -->
											{@const mark = mailEncryptionMark({
												inSent: isInSent,
												sentEncrypted: !!email.keywords?.['$faral_e2e'],
												sentPostQuantum: !!email.keywords?.['$faral_pq'],
												signatureValid: decrypted.signatureValid,
												postQuantum: !!decrypted.postQuantum
											})}
											<EncryptionMark level={mark.level} hint={mark.hint} />
										{/if}
									{/if}
								</div>
								<div
									class="mt-0.5 flex flex-wrap items-center gap-1 text-xs"
									style="color: var(--color-text-secondary);"
								>
									<span
										>{$i18nText('dynamic.8fe153ce307083fa', {
											p0: String(
												recipientsAreExpanded
													? formatAddresses(email.to)
													: formatAddressShort(email.to)
											)
										})}</span
									>
									{#if email.cc?.length}
										<span
											>{$i18nText('dynamic.c8cebf3c3bdb5556', {
												p0: String(
													recipientsAreExpanded
														? formatAddresses(email.cc)
														: formatAddressShort(email.cc)
												)
											})}</span
										>
									{/if}
									{#if (email.to?.length ?? 0) + (email.cc?.length ?? 0) >= 1}
										<button
											onclick={(e) => {
												e.stopPropagation();
												toggleRecipients(email.id);
											}}
											class="cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium"
											style="
												border-color: var(--color-border-primary);
												color: var(--color-text-tertiary);
												background-color: var(--color-bg-secondary);
											"
										>
											{recipientsAreExpanded
												? $i18nText('context.f410c82ad20ef2f9')
												: $i18nText('context.24c21e928d5238dc')}
										</button>
									{/if}
								</div>
							</div>
							<!-- Per-message actions menu -->
							{#if isConversation}
								<div class="msg-action-menu relative shrink-0">
									<button
										onclick={(e) => {
											e.stopPropagation();
											perMessageMoveOpen = null;
											perMessageMenuOpen = perMessageMenuOpen === email.id ? null : email.id;
										}}
										class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
										style="color: var(--color-text-tertiary);"
										title={$i18nText('web.routes.mail.EmailViewer.svelte.f702e2044c')}
									>
										<svg
											class="h-4 w-4"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											viewBox="0 0 24 24"
										>
											<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} />
										</svg>
									</button>
									{#if perMessageMenuOpen === email.id}
										<div
											class="absolute right-0 top-full z-50 mt-1 min-w-[140px] rounded-lg border py-1"
											style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
										>
											<button
												onclick={(e) => {
													e.stopPropagation();
													perMessageMenuOpen = null;
													handleAction('Reply', email);
												}}
												class="msg-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
												style="color: var(--color-text-secondary);"
											>
												<svg
													class="h-3.5 w-3.5 shrink-0"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													viewBox="0 0 24 24"
												>
													<path stroke-linecap="round" stroke-linejoin="round" d={ICON_REPLY} />
												</svg>
												{$i18nText('web.routes.mail.EmailViewer.svelte.b6d7a13852')}
											</button>
											<button
												onclick={(e) => {
													e.stopPropagation();
													perMessageMenuOpen = null;
													handleAction('Reply All', email);
												}}
												class="msg-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
												style="color: var(--color-text-secondary);"
											>
												<svg
													class="h-3.5 w-3.5 shrink-0"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													viewBox="0 0 24 24"
												>
													<path stroke-linecap="round" stroke-linejoin="round" d={ICON_REPLY_ALL} />
												</svg>
												{$i18nText('web.routes.mail.EmailViewer.svelte.addb458429')}
											</button>
											<button
												onclick={(e) => {
													e.stopPropagation();
													perMessageMenuOpen = null;
													handleAction('Forward', email);
												}}
												class="msg-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
												style="color: var(--color-text-secondary);"
											>
												<svg
													class="h-3.5 w-3.5 shrink-0"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													viewBox="0 0 24 24"
												>
													<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FORWARD} />
												</svg>
												{$i18nText('web.routes.mail.EmailViewer.svelte.b9c347b7de')}
											</button>
											{#if email.from?.[0]?.email && !contacts.isKnownContact(email.from[0].email)}
												<button
													onclick={(e) => {
														e.stopPropagation();
														perMessageMenuOpen = null;
														handleAddToContacts(email);
													}}
													class="msg-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
													style="color: var(--color-text-secondary);"
												>
													<svg
														class="h-3.5 w-3.5 shrink-0"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														viewBox="0 0 24 24"
													>
														<path
															stroke-linecap="round"
															stroke-linejoin="round"
															d={ICON_USER_PLUS}
														/>
													</svg>
													{$i18nText('web.routes.mail.EmailViewer.svelte.0af283d1bf')}
												</button>
											{/if}
											<div
												class="my-1 border-t"
												style="border-color: var(--color-border-secondary);"
											></div>
											<div class="relative">
												<button
													onclick={(e) => {
														e.stopPropagation();
														perMessageMoveOpen = perMessageMoveOpen === email.id ? null : email.id;
													}}
													class="msg-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
													style="color: var(--color-text-secondary);"
												>
													<svg
														class="h-3.5 w-3.5 shrink-0"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														viewBox="0 0 24 24"
													>
														<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
													</svg>
													{$i18nText('web.routes.mail.EmailViewer.svelte.1c5510033a')}
													<svg
														class="ml-auto h-3 w-3 shrink-0"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														viewBox="0 0 24 24"
														style="transform: {perMessageMoveOpen === email.id
															? 'rotate(90deg)'
															: 'none'}; transition: transform 120ms ease;"
													>
														<path
															stroke-linecap="round"
															stroke-linejoin="round"
															d={ICON_CHEVRON_RIGHT}
														/>
													</svg>
												</button>
												{#if perMessageMoveOpen === email.id}
													<div
														class="absolute right-full top-0 z-50 mr-1 min-w-[140px] rounded-lg border py-1"
														style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
													>
														{#each moveTargetMailboxes() as mb}
															<button
																onclick={(e) => {
																	e.stopPropagation();
																	handlePerMessageMove(email.id, mb.id);
																}}
																class="msg-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
																style="color: var(--color-text-secondary);"
															>
																{$mailboxLabel(mb)}
															</button>
														{/each}
													</div>
												{/if}
											</div>
											<button
												onclick={(e) => {
													e.stopPropagation();
													handlePerMessageDelete(email.id);
												}}
												class="msg-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
												style="color: var(--color-danger);"
											>
												<svg
													class="h-3.5 w-3.5 shrink-0"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													viewBox="0 0 24 24"
												>
													<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
												</svg>
												{$i18nText('web.routes.mail.EmailViewer.svelte.6888c17c42')}
											</button>
										</div>
									{/if}
								</div>
							{/if}
						</div>
					{/snippet}
					{#if isConversation}
						<div
							class="px-4 pt-4 pb-3"
							role="button"
							tabindex="0"
							aria-expanded="true"
							onclick={() => toggleExpand(email.id)}
							onkeydown={(e) => {
								if (e.key === 'Enter') toggleExpand(email.id);
							}}
							style="cursor: pointer;"
						>
							{@render senderHeader()}
						</div>
					{:else}
						<div class="px-4 pt-4 pb-3">
							{@render senderHeader()}
						</div>
					{/if}

					<!-- Body -->
					<div class="px-6 pb-5">
						<div class="email-body" style="overflow-x: auto;">
							{#if decryptedCache.get(email.id)?.error}
								{@const failure = decryptedCache.get(email.id)!.error!}
								<DecryptionNotice
									reason={failure.reason}
									stage={failure.stage}
									sharedMailbox={!!accountsStore.selectedId}
								/>
							{:else}
								{@const shown = bodyForDisplay(email.id, processed.main)}
								{@const invitePart = getAttachments(email).find(isInvitePart)}
								{#if invitePart}
									{#key email.id}
										<InviteCard
											load={() => attachmentText(invitePart)}
											myEmails={inviteAddresses()}
											mailboxId={accountsStore.selectedId}
										/>
									{/key}
								{/if}
								{#if shown.blocked > 0}
									<!-- Say what was withheld and let the reader have it. -->
									<div
										class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md px-3 py-2 text-sm"
										style="background-color: var(--color-bg-secondary); color: var(--color-text-secondary);"
										role="status"
									>
										<span>
											{shown.blocked === 1
												? $i18nText('web.routes.mail.EmailViewer.svelte.b338b2492b')
												: $i18nText('dynamic.5dda53a1497c2cc9', { p0: String(shown.blocked) })}
										</span>
										<button
											onclick={() => allowImages(email.id)}
											class="shrink-0 cursor-pointer rounded-md border px-2 py-1 text-xs font-medium"
											style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
										>
											{$i18nText('web.routes.mail.EmailViewer.svelte.9b5f057214')}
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

								{#if processed.quoted}
									{@const quotedExpanded = expandedQuoted.has(email.id)}
									{#if !quotedExpanded}
										<button
											class="mt-3 flex h-6 w-10 cursor-pointer items-center justify-center rounded-md border"
											style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary); color: var(--color-text-tertiary);"
											onclick={() => toggleQuoted(email.id)}
											title={$i18nText('web.routes.mail.EmailViewer.svelte.a530edbce2')}
											aria-label={$i18nText('web.routes.mail.EmailViewer.svelte.7a35b8799d')}
										>
											<svg class="h-3.5 w-3.5" viewBox="0 0 16 4" fill="currentColor">
												<circle cx="2" cy="2" r="1.5" />
												<circle cx="8" cy="2" r="1.5" />
												<circle cx="14" cy="2" r="1.5" />
											</svg>
										</button>
									{:else}
										<button
											class="mt-3 flex h-6 w-10 cursor-pointer items-center justify-center rounded-md border"
											style="border-color: var(--color-accent); background-color: var(--color-accent-subtle); color: var(--color-accent);"
											onclick={() => toggleQuoted(email.id)}
											title={$i18nText('web.routes.mail.EmailViewer.svelte.7805810deb')}
											aria-label={$i18nText('web.routes.mail.EmailViewer.svelte.fe9d7dfda0')}
										>
											<svg class="h-3.5 w-3.5" viewBox="0 0 16 4" fill="currentColor">
												<circle cx="2" cy="2" r="1.5" />
												<circle cx="8" cy="2" r="1.5" />
												<circle cx="14" cy="2" r="1.5" />
											</svg>
										</button>
										<iframe
											sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
											srcdoc={`<!doctype html><html><head><meta charset="utf-8"/><meta http-equiv="Content-Security-Policy" content="${imageCSP(imagesAllowed.has(email.id))}"/><base target="_blank"/><style>body{margin:0;padding:0;color:${document.documentElement.getAttribute('data-theme') === 'dark' ? '#8b90a0' : '#6b7280'};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:13px;line-height:1.55;word-wrap:break-word;overflow-wrap:break-word;}a{color:inherit;}img{max-width:100%;height:auto;}</style></head><body>${bodyForDisplay(email.id, processed.quoted).html}</body></html>`}
											title=""
											class="mt-2 w-full border-0 rounded-md border-l-2 pl-4"
											style="border-color: var(--color-border-secondary); height: 0;"
											onload={(e) => {
												const iframe = e.currentTarget as HTMLIFrameElement;
												const doc = iframe.contentDocument;
												if (doc?.body) iframe.style.height = doc.body.scrollHeight + 'px';
											}}
										></iframe>
									{/if}
								{/if}
							{/if}
						</div>

						<!-- Attachments -->
						{#if getAttachments(email).length > 0}
							{@const atts = getAttachments(email)}
							<div class="mt-4 border-t pt-3" style="border-color: var(--color-border-secondary);">
								<div class="mb-2 flex items-center gap-3">
									<span class="text-xs font-medium" style="color: var(--color-text-secondary);">
										{$i18nText('count.attachments', { count: atts.length })}
									</span>
									{#if atts.length > 1}
										<button
											onclick={() => promptSaveToDrive(atts)}
											class="flex cursor-pointer items-center gap-1.5 text-xs"
											style="color: var(--color-accent);"
											title={$i18nText('web.routes.mail.EmailViewer.svelte.eafdbe197d')}
										>
											<svg
												class="h-3.5 w-3.5"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												viewBox="0 0 24 24"
											>
												<path
													stroke-linecap="round"
													stroke-linejoin="round"
													d="M12 16v-8m0 8l-4-4m4 4l4-4M4 20h16a2 2 0 002-2V8l-6-6H6a2 2 0 00-2 2v14a2 2 0 002 2z"
												/>
											</svg>
											{$i18nText('web.routes.mail.EmailViewer.svelte.1c41dac384')}
										</button>
									{/if}
								</div>
								<div class="flex flex-wrap gap-2">
									{#each atts as att}
										<div
											class="group flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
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
											<span class="ml-1 flex gap-1">
												<button
													onclick={() => downloadAttachment(att)}
													class="cursor-pointer rounded p-0.5 hover:bg-black/5"
													title={$i18nText('web.routes.mail.EmailViewer.svelte.bb381a22ad')}
												>
													<svg
														class="h-3.5 w-3.5"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														viewBox="0 0 24 24"
													>
														<path
															stroke-linecap="round"
															stroke-linejoin="round"
															d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M12 4v12m0 0l-4-4m4 4l4-4"
														/>
													</svg>
												</button>
												<button
													onclick={() => promptSaveToDrive([att])}
													class="cursor-pointer rounded p-0.5 hover:bg-black/5"
													title={$i18nText('web.routes.mail.EmailViewer.svelte.f9e6d8ea68')}
												>
													<svg
														class="h-3.5 w-3.5"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														viewBox="0 0 24 24"
													>
														<path
															stroke-linecap="round"
															stroke-linejoin="round"
															d="M12 16v-8m0 8l-4-4m4 4l4-4M4 20h16a2 2 0 002-2V8l-6-6H6a2 2 0 00-2 2v14a2 2 0 002 2z"
														/>
													</svg>
												</button>
											</span>
										</div>
									{/each}
								</div>
							</div>
						{/if}
					</div>
				</div>
			{:else}
				<!-- Collapsed message — click to expand -->
				<div
					class="flex cursor-pointer items-center gap-3 border-b px-6 py-2.5"
					style="border-color: var(--color-border-secondary); transition: background-color 80ms ease;"
					role="button"
					tabindex="0"
					onclick={() => toggleExpand(email.id)}
					onkeydown={(e) => e.key === 'Enter' && toggleExpand(email.id)}
				>
					<svg
						class="h-3 w-3 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
						style="color: var(--color-text-tertiary);"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
					</svg>
					<Avatar email={senderEmailStr(email.from)} name={displayName(email.from)} size={24} />
					<span class="shrink-0 text-sm font-medium" style="color: var(--color-text-primary);">
						{displayName(email.from)}
					</span>
					<span class="flex-1 truncate text-xs" style="color: var(--color-text-tertiary);">
						{email.subject || $i18nText('web.routes.mail.EmailViewer.svelte.a3b3a3ef9e')}
					</span>
					{#if email.hasAttachment}
						<svg
							class="h-3.5 w-3.5 shrink-0"
							fill="none"
							stroke="var(--color-text-tertiary)"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_ATTACHMENT} />
						</svg>
					{/if}
					<span
						class="shrink-0 text-xs"
						style="color: var(--color-text-tertiary);"
						title={formatFullDate(email.receivedAt, $languageLocale)}
					>
						{formatRelativeDate(email.receivedAt, $languageLocale)}
					</span>
				</div>
			{/if}
		{/each}
	</div>
{/if}

{#if sourceInspectorOpen}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<!-- svelte-ignore a11y_click_events_have_key_events -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center p-4"
		style="background-color: color-mix(in oklab, black 45%, transparent);"
		onclick={(e) => {
			if (e.currentTarget === e.target) sourceInspectorOpen = false;
		}}
	>
		<div
			class="flex h-[85vh] w-[min(980px,95vw)] flex-col rounded-xl border"
			style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
		>
			<div
				class="flex items-center gap-2 border-b px-4 py-2.5"
				style="border-color: var(--color-border-secondary);"
			>
				<h3 class="flex-1 text-sm font-semibold" style="color: var(--color-text-primary);">
					{$i18nText('web.routes.mail.EmailViewer.svelte.ec2bd61e9c')}
				</h3>
				<button
					onclick={() => (sourceInspectorMode = 'headers')}
					class="cursor-pointer rounded-md px-2 py-1 text-xs font-medium"
					style="
						background-color: {sourceInspectorMode === 'headers'
						? 'var(--color-accent-subtle)'
						: 'transparent'};
						color: {sourceInspectorMode === 'headers' ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
					"
				>
					{$i18nText('web.routes.mail.EmailViewer.svelte.bb912e5757')}
				</button>
				<button
					onclick={() => (sourceInspectorMode = 'source')}
					class="cursor-pointer rounded-md px-2 py-1 text-xs font-medium"
					style="
						background-color: {sourceInspectorMode === 'source' ? 'var(--color-accent-subtle)' : 'transparent'};
						color: {sourceInspectorMode === 'source' ? 'var(--color-accent)' : 'var(--color-text-secondary)'};
					"
				>
					{$i18nText('web.routes.mail.EmailViewer.svelte.d7508630b2')}
				</button>
				<button
					onclick={() => (sourceInspectorOpen = false)}
					class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
					style="color: var(--color-text-tertiary);"
					title={$i18nText('web.routes.mail.EmailViewer.svelte.96ae6394aa')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
					</svg>
				</button>
			</div>

			<div class="min-h-0 flex-1 overflow-auto p-4">
				{#if sourceInspectorLoading}
					<p class="text-sm" style="color: var(--color-text-secondary);">
						{$i18nText('web.routes.mail.EmailViewer.svelte.5f0f851474')}
					</p>
				{:else if sourceInspectorNotice}
					<p class="mb-3 text-xs" style="color: var(--color-text-tertiary);">
						{sourceInspectorNotice}
					</p>
				{/if}

				{#if !sourceInspectorLoading && sourceInspectorError}
					<p class="text-sm" style="color: var(--color-danger);">{sourceInspectorError}</p>
				{:else if !sourceInspectorLoading && sourceInspector}
					{#if sourceInspectorMode === 'headers'}
						<pre
							class="rounded-lg border p-3 text-xs"
							style="
								border-color: var(--color-border-secondary);
								background-color: var(--color-bg-secondary);
								color: var(--color-text-primary);
								white-space: pre-wrap;
								word-break: break-word;
								font-family: var(--font-mono);
							">{sourceInspector.headers.map((h) => `${h.name}: ${h.value}`).join('\n')}</pre>
					{:else}
						<pre
							class="rounded-lg border p-3 text-xs"
							style="
								border-color: var(--color-border-secondary);
								background-color: var(--color-bg-secondary);
								color: var(--color-text-primary);
								white-space: pre;
								font-family: var(--font-mono);
							">{sourceInspector.source}</pre>
					{/if}
				{/if}
			</div>

			<div
				class="flex items-center justify-end border-t px-4 py-2.5"
				style="border-color: var(--color-border-secondary);"
			>
				<button
					onclick={() => void copyInspector()}
					class="flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium"
					style="
						border-color: var(--color-border-primary);
						color: var(--color-text-secondary);
						background-color: var(--color-bg-secondary);
						opacity: {!sourceInspectorLoading && sourceInspector ? '1' : '0.6'};
					"
					title={sourceInspectorMode === 'headers'
						? $i18nText('context.86fe497d90b0fd79')
						: $i18nText('context.7f67deb3d90393b9')}
					disabled={sourceInspectorLoading || !sourceInspector}
				>
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_COPY} />
					</svg>
					{sourceInspectorMode === 'headers'
						? $i18nText('context.86fe497d90b0fd79')
						: $i18nText('context.7f67deb3d90393b9')}
				</button>
			</div>
		</div>
	</div>
{/if}

{#if pendingBlock}
	{@const block = pendingBlock}
	<ConfirmDialog
		title={$i18nText('dynamic.c9e8d75e6870c2e0', { p0: String(block.address) })}
		message={$i18nText('web.routes.mail.EmailViewer.svelte.6998ea4c8e')}
		confirmLabel={$i18nText('web.routes.mail.EmailViewer.svelte.a3cb5bd3f6')}
		onconfirm={() => {
			// Read the target before clearing it: {@const} values follow the state they come from.
			const { address, emailId } = block;
			pendingBlock = null;
			void confirmBlock(address, emailId);
		}}
		oncancel={() => (pendingBlock = null)}
	/>
{/if}

{#if showSaveToDrive}
	<SaveToDriveDialog
		title={saveToDriveAtts.length === 1
			? $i18nText('dynamic.42bb30fc9bafa992', { p0: String(saveToDriveAtts[0].name) })
			: $i18nText('dynamic.89bf5cc4ef6038c3', { p0: String(saveToDriveAtts.length) })}
		onsave={doSaveToDrive}
		onclose={() => {
			showSaveToDrive = false;
			saveToDriveAtts = [];
		}}
	/>
{/if}

<style>
	.msg-menu-item {
		transition: background-color 80ms ease;
	}
	.msg-menu-item:hover {
		background-color: var(--color-bg-tertiary);
	}

	@media (max-width: 768px) {
		/* Increase action button touch targets on mobile */
		:global(.action-btn) {
			min-height: var(--mobile-touch-target-sm, 36px);
			min-width: var(--mobile-touch-target-sm, 36px);
			padding: 6px 10px;
		}

		:global(.action-btn svg) {
			width: var(--mobile-icon-size, 20px);
			height: var(--mobile-icon-size, 20px);
		}
	}
</style>
