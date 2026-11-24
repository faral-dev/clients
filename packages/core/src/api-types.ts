export interface User {
	email: string;
	name?: string;
	/** 'personal' | 'family' | 'organization' */
	tenantType?: string;
	tenantId?: string;
	tenantSlug?: string;
	/** org_owner | org_admin | org_manager | org_member */
	role?: string;
}

export interface Mailbox {
	id: string;
	name: string;
	parentId: string | null;
	role: string | null;
	sortOrder: number;
	totalEmails: number;
	unreadEmails: number;
	totalThreads: number;
	unreadThreads: number;
}

export interface EmailAddress {
	name: string;
	email: string;
}

export interface EmailBodyPart {
	partId: string;
	type: string;
	blobId?: string;
	name?: string;
	size?: number;
	disposition?: string;
}

export interface EmailBodyValue {
	value: string;
}

export interface AttachmentInput {
	blobId: string;
	name: string;
	size: number;
	contentType: string;
}

export interface Email {
	id: string;
	blobId: string;
	threadId: string;
	mailboxIds: Record<string, boolean>;
	keywords: Record<string, boolean>;
	from: EmailAddress[];
	to: EmailAddress[];
	cc: EmailAddress[];
	subject: string;
	receivedAt: string;
	preview: string;
	hasAttachment: boolean;
	size: number;
	messageId?: string[];
	inReplyTo?: string[];
	references?: string[];
	sentAt?: string;
	textBody?: EmailBodyPart[];
	htmlBody?: EmailBodyPart[];
	attachments?: EmailBodyPart[];
	bodyValues?: Record<string, EmailBodyValue>;
	/**
	 * The DMARC result faral's own mail server recorded for the From domain ("pass", "fail",
	 * "none", ...). Sent with a full message only; absent when unknown.
	 */
	dmarc?: string;
}

export interface EmailSourceHeader {
	name: string;
	value: string;
}

export interface EmailSourceResponse {
	emailId: string;
	blobId: string;
	contentType: string;
	headers: EmailSourceHeader[];
	source: string;
}

export interface Thread {
	id: string;
	emailIds: string[];
}

export interface EmailListResponse {
	emails: Email[];
	total: number;
	position: number;
	threadCounts?: Record<string, number>;
}

export interface ThreadResponse {
	thread: Thread;
	emails: Email[];
}

export interface Identity {
	id: string;
	name: string;
	email: string;
}

export interface CreateDraftRequest {
	mailboxId: string;
	from?: EmailAddress[];
	to?: EmailAddress[];
	cc?: EmailAddress[];
	bcc?: EmailAddress[];
	subject: string;
	textBody?: string;
	htmlBody?: string;
	attachments?: AttachmentInput[];
	draftId?: string;
	inReplyTo?: string[];
	references?: string[];
	parentEmailId?: string;
}

export interface SendEmailRequest {
	identityId: string;
	from: EmailAddress[];
	to: EmailAddress[];
	cc?: EmailAddress[];
	bcc?: EmailAddress[];
	subject: string;
	textBody?: string;
	htmlBody?: string;
	attachments?: AttachmentInput[];
	inReplyTo?: string[];
	references?: string[];
	draftId?: string;
	mailboxId: string;
	sentMailboxId: string;
	parentEmailId?: string;
}

export interface SendPGPMIMERequest {
	identityId: string;
	from: EmailAddress[];
	to: EmailAddress[];
	cc?: EmailAddress[];
	bcc?: EmailAddress[];
	subject: string;
	armoredMessage: string;
	inReplyTo?: string[];
	references?: string[];
	draftId?: string;
	mailboxId?: string;
	sentMailboxId?: string;
	parentEmailId?: string;
}

export interface SendUnifiedRequest {
	identityId: string;
	from: EmailAddress[];
	to: EmailAddress[];
	cc?: EmailAddress[];
	bcc?: EmailAddress[];
	subject: string;
	armoredSentCopy: string;
	pgpRecipients?: string[];
	/** Every recipient packet of the encrypted message is post-quantum (ML-KEM). Marks the Sent copy. */
	postQuantum?: boolean;
	armoredMessage?: string;
	textBody?: string;
	htmlBody?: string;
	attachments?: AttachmentInput[];
	inReplyTo?: string[];
	references?: string[];
	draftId?: string;
	mailboxId: string;
	sentMailboxId: string;
	parentEmailId?: string;
}

export interface UploadAttachmentResponse extends AttachmentInput {
	id: string;
}

export interface UpdateEmailRequest {
	mailboxIds?: Record<string, boolean>;
	keywords?: Record<string, boolean>;
	/** Set these keywords and leave the others as they are. Not together with `keywords`. */
	addKeywords?: string[];
}

export interface BatchEmailIDsRequest {
	emailIds: string[];
}

export interface BatchMoveEmailsRequest extends BatchEmailIDsRequest {
	mailboxId: string;
}

export interface BatchThreadIDsRequest {
	threadIds: string[];
	mailboxId: string;
}

export interface BatchMoveThreadsRequest extends BatchThreadIDsRequest {
	targetMailboxId: string;
}

export interface BatchEmailUpdateResponse {
	updated: string[];
	skipped?: string[];
	failed?: Record<string, string>;
}

export interface BatchDeleteEmailsResponse {
	movedToTrash: string[];
	destroyed: string[];
	failed?: Record<string, string>;
}

export interface EmailSetCreated {
	id: string;
	blobId: string;
	size: number;
}

export interface SendEmailResponse {
	emailId: string;
	submissionId: string;
}

export interface CreateMailboxRequest {
	name: string;
	parentId?: string | null;
}

export interface UpdateMailboxRequest {
	name?: string;
	parentId?: string | null;
}

export interface MailboxSetCreated {
	id: string;
	sortOrder: number;
}

export interface ThreadGroup {
	threadId: string;
	emails: Email[];
	latestEmail: Email;
	messageCount: number;
	hasUnread: boolean;
	hasFlagged: boolean;
}

export interface Calendar {
	id: string;
	name: string;
	color?: string;
}

export interface RecurrenceRule {
	frequency: 'daily' | 'weekly' | 'monthly' | 'yearly';
	interval?: number;
	byDay?: { day: string }[];
	count?: number;
	until?: string;
}

export interface Participant {
	'@type'?: string;
	name?: string;
	email?: string;
	calendarAddress?: string;
	sendTo?: Record<string, string>;
	kind?: string;
	roles?: Record<string, boolean>;
	participationStatus?: string;
	expectReply?: boolean;
	/** When the participant last answered: the DTSTAMP of their iTIP REPLY (UTC). */
	scheduleUpdated?: string;
}

export interface CalendarEvent {
	id: string;
	'@type'?: string;
	uid?: string;
	sequence?: number;
	calendarIds: Record<string, boolean>;
	title?: string;
	start?: string;
	duration?: string;
	timeZone?: string;
	location?: string;
	description?: string;
	recurrenceRules?: RecurrenceRule[];
	recurrenceRule?: RecurrenceRule;
	recurrenceOverrides?: Record<string, Record<string, unknown> & { excluded?: boolean }>;
	participants?: Record<string, Participant>;
	organizerCalendarAddress?: string;
	/** Set on expanded occurrences — the original master event ID */
	_masterEventId?: string;
	/** The occurrence date for this expanded instance (local datetime string) */
	_occurrenceDate?: string;
}

export interface CalendarEventListResponse {
	events: CalendarEvent[];
	total: number;
	position: number;
	/** Where the next page starts: this page's position plus the ids it consumed. */
	nextPosition?: number;
	/** More events follow. Absent from older servers, which serve a single page. */
	hasMore?: boolean;
}

export interface ParseCalendarICSResponse {
	blobId: string;
	events: CalendarEvent[];
}

export interface CreateCalendarEventRequest {
	calendarId: string;
	title: string;
	start: string;
	end?: string;
	duration?: string;
	timeZone?: string;
	location?: string;
	description?: string;
	recurrenceRules?: RecurrenceRule[];
	participants?: Record<string, Participant>;
	organizerCalendarAddress?: string;
	/** From an invitation added from a mail, so replies and updates match the organizer's event. */
	uid?: string;
	sequence?: number;
}

export interface MailDeltaMessage {
	type: 'mail.delta';
	eventId: string;
	eventType: string;
	occurredAt: string;
	/**
	 * The shared-resource account this delta is about — the same id `?account=` names.
	 * Absent for the user's own mailbox, so a client showing one account can tell a delta
	 * meant for it from one about another.
	 */
	accountId?: string;
	emailId?: string;
	threadId?: string;
	mailboxId?: string;
	keywords?: Record<string, boolean>;
	from?: string;
	subject?: string;
}

export interface CalendarDeltaMessage {
	type: 'calendar.delta';
	eventId: string;
	eventType: string;
	occurredAt: string;
	/** The shared-resource account this delta is about; absent for the user's own calendars. */
	accountId?: string;
	calendarId?: string;
	/** The calendar event the change is about, when the publisher named one. */
	eventIdRef?: string;
}

export interface NotificationDeltaMessage {
	type: 'notification.delta';
	notification_id: string;
	kind: string;
	priority?: string;
	title: string;
	deep_link?: string;
	icon?: string;
	occurred_at: string;
	dedupe_key?: string;
	ttl_seconds?: number;
	meta?: Record<string, unknown>;
}

export interface NotificationAckMessage {
	type: 'notification.ack';
	notification_id: string;
	action: 'dismiss' | 'read' | 'click';
	acked_at?: string;
}

export interface NotificationPreferences {
	user_email: string;
	mail_enabled: boolean;
	chat_enabled: boolean;
	meet_enabled: boolean;
	calendar_enabled: boolean;
	mail_received_enabled: boolean;
	chat_message_received_enabled: boolean;
	meet_call_ringing_enabled: boolean;
	delivery_mode: 'in_app_only' | 'os_only' | 'both';
	quiet_hours_enabled: boolean;
	quiet_hours_start: string;
	quiet_hours_end: string;
	hard_dnd: boolean;
	updated_at?: string;
}

export interface UpdateCalendarEventRequest {
	calendarId?: string;
	sequence?: number;
	title?: string;
	start?: string;
	end?: string;
	duration?: string;
	timeZone?: string;
	location?: string;
	description?: string;
	recurrenceRules?: RecurrenceRule[];
	participants?: Record<string, Participant>;
	organizerCalendarAddress?: string;
}

// Contacts

export interface AddressBook {
	id: string;
	name: string;
	description?: string;
	sortOrder?: number;
	isDefault?: boolean;
	isSubscribed?: boolean;
}

export interface ContactEmail {
	address: string;
	contexts?: Record<string, boolean>;
	pref?: number;
	label?: string;
}

export interface ContactPhone {
	number: string;
	features?: Record<string, boolean>;
	contexts?: Record<string, boolean>;
	pref?: number;
	label?: string;
}

export interface ContactOrganization {
	name?: string;
	units?: { name: string }[];
}

export interface ContactTitle {
	name?: string;
	kind?: string;
}

export interface ContactAddressComponent {
	kind: string; // "name", "number", "street", "locality", "region", "postcode", "country"
	value: string;
}

export interface ContactAddress {
	components?: ContactAddressComponent[];
	full?: string;
	countryCode?: string;
	contexts?: Record<string, boolean>;
	pref?: number;
	label?: string;
}

export interface ContactAnniversary {
	date?: string;
	kind?: string; // "birth", "death", "wedding"
	label?: string;
}

export interface ContactLink {
	uri?: string;
	mediaType?: string;
	contexts?: Record<string, boolean>;
	pref?: number;
	label?: string;
}

export interface ContactOnlineService {
	service?: string;
	uri?: string;
	user?: string;
	contexts?: Record<string, boolean>;
	pref?: number;
	label?: string;
}

export interface ContactRelation {
	relation?: Record<string, boolean>;
}

export interface ContactCryptoKey {
	uri?: string;
	mediaType?: string;
	contexts?: Record<string, boolean>;
	pref?: number;
	label?: string;
}

export interface ContactMedia {
	uri?: string;
	mediaType?: string;
	kind?: string; // "photo", "sound", "logo"
	contexts?: Record<string, boolean>;
	pref?: number;
	label?: string;
}

export interface Contact {
	id: string;
	firstName: string;
	lastName: string;
	displayName: string;
	email: string;
	phone: string;
	company: string;
	jobTitle: string;
	notes: string;
	categories: string[];
	isFavorite: boolean;
	emails?: Record<string, ContactEmail>;
	phones?: Record<string, ContactPhone>;
	organizations?: Record<string, ContactOrganization>;
	titles?: Record<string, ContactTitle>;
	addresses?: Record<string, ContactAddress>;
	anniversaries?: Record<string, ContactAnniversary>;
	links?: Record<string, ContactLink>;
	onlineServices?: Record<string, ContactOnlineService>;
	relatedTo?: Record<string, ContactRelation>;
	cryptoKeys?: Record<string, ContactCryptoKey>;
	media?: Record<string, ContactMedia>;
}

/**
 * Someone the user shares a tenant with.
 *
 * Carries a name and an address and nothing else: every richer profile field is encrypted
 * client-side per user, so the server that serves this directory cannot read it.
 */
export interface DirectoryEntry {
	userId: string;
	email: string;
	name: string;
}

export interface ContactListResponse {
	contacts: Contact[];
	total: number;
	position: number;
}

export interface CreateContactRequest {
	firstName?: string;
	lastName?: string;
	email?: string;
	phone?: string;
	company?: string;
	jobTitle?: string;
	notes?: string;
	categories?: string[];
	isFavorite?: boolean;
	addressBookId?: string;
	emails?: Record<string, ContactEmail>;
	phones?: Record<string, ContactPhone>;
	organizations?: Record<string, ContactOrganization>;
	titles?: Record<string, ContactTitle>;
	addresses?: Record<string, ContactAddress>;
	anniversaries?: Record<string, ContactAnniversary>;
	links?: Record<string, ContactLink>;
	onlineServices?: Record<string, ContactOnlineService>;
	relatedTo?: Record<string, ContactRelation>;
	cryptoKeys?: Record<string, ContactCryptoKey>;
	media?: Record<string, ContactMedia>;
}

export interface UpdateContactRequest {
	firstName?: string;
	lastName?: string;
	email?: string;
	phone?: string;
	company?: string;
	jobTitle?: string;
	notes?: string;
	categories?: string[];
	isFavorite?: boolean;
	emails?: Record<string, ContactEmail>;
	phones?: Record<string, ContactPhone>;
	organizations?: Record<string, ContactOrganization>;
	titles?: Record<string, ContactTitle>;
	addresses?: Record<string, ContactAddress>;
	anniversaries?: Record<string, ContactAnniversary>;
	links?: Record<string, ContactLink>;
	onlineServices?: Record<string, ContactOnlineService>;
	relatedTo?: Record<string, ContactRelation>;
	cryptoKeys?: Record<string, ContactCryptoKey>;
	media?: Record<string, ContactMedia>;
}

export interface ContactChangesResponse {
	oldState: string;
	newState: string;
	created: string[];
	updated: string[];
	destroyed: string[];
	hasMoreChanges: boolean;
}

// Drive types

export interface DriveItem {
	id: string;
	/** Who owns it: someone else for a node shared with the caller. */
	owner_id?: string;
	name: string;
	mime_type: string;
	parent_id?: string;
	is_folder: boolean;
	s3_key?: string;
	/** The stored content. For a document, without its images: see `images_bytes`. */
	size_bytes: number;
	/** A document's images, stored apart from its content. Absent for any other file. */
	images_bytes?: number;
	created_at: string;
	updated_at: string;
	trashed_at?: string;
	is_vault: boolean;
	is_encrypted_folder?: boolean;
	encrypted_name?: string;
	encrypted_mime_type?: string;
	vault_meta?: Record<string, unknown>;
	/** The node key version; null for a legacy node still on the per-user Drive key. */
	key_version?: number | null;
	/** The node key wrapped for its place in the tree (Drive key tree). */
	tree_key?: DriveNodeKey | null;
	/** Who created it and who last renamed, moved or saved it (editors of a shared folder). */
	created_by?: string;
	updated_by?: string;
}

/** A wrapped copy of a Drive node key (drive_node_keys). */
export interface DriveNodeKey {
	node_id: string;
	key_version: number;
	holder_type: 'root' | 'parent' | 'user' | 'successor';
	holder_id: string;
	/** Absent on a member ('user') row. */
	holder_key_version?: number | null;
	wrapped_key: string; // base64
	/** Who made a member row, for its signature check. */
	created_by?: string | null;
	created_by_email?: string;
}

export interface VaultFile {
	id: string;
	tenant_id: string;
	owner_id: string;
	file_id: string;
	encrypted_name: string;
	encrypted_mime_type?: string;
	size_bytes: number;
	vault_meta?: Record<string, unknown>;
	created_at: string;
	updated_at: string;
	deleted_at?: string;
}

export interface FileFavorite {
	user_id: string;
	tenant_id: string;
	file_type: 'regular' | 'vault';
	file_ref: string;
	name: string;
	created_at: string;
}

export interface DriveLabel {
	id: string;
	tenant_id: string;
	owner_id: string;
	name: string;
	color: string;
	is_org_label: boolean;
	created_at: string;
}

export interface FileActivity {
	id: string;
	tenant_id: string;
	file_type: 'regular' | 'vault';
	file_ref: string;
	name: string;
	actor_id?: string;
	action: string;
	metadata?: Record<string, unknown>;
	created_at: string;
}

export interface DriveQuota {
	drive_used_bytes: number;
	vault_used_bytes: number;
	quota_bytes: number;
}

export interface VaultTrashContents {
	files: VaultFile[];
}

// Docs types

export interface FaralDocument {
	id: string;
	tenant_id: string;
	owner_id: string;
	title: string;
	doc_type?: string;
	content_json?: unknown;
	is_vault: boolean;
	/** The document's Drive file. */
	file_id?: string;
	created_at: string;
	updated_at: string;
	deleted_at?: string;
	/** Bumped on every change to the content; a save names the one it was edited from. */
	revision?: number;
	/** Whether the caller may change it: its owner, or someone it is shared with to edit. */
	can_edit?: boolean;
	/** Who last saved, renamed or moved it. */
	updated_by?: string;
}

export interface DocumentListItem {
	id: string;
	title: string;
	doc_type?: string;
	is_vault: boolean;
	owner_id: string;
	created_at: string;
	updated_at: string;
	deleted_at?: string;
}

export interface DocumentVersion {
	id: string;
	document_id: string;
	content_json?: unknown;
	blob_id?: string;
	name?: string;
	created_by: string;
	created_at: string;
}

export interface DocumentImage {
	id: string;
	document_id: string;
	blob_id: string;
	mime_type: string;
	size_bytes: number;
	created_at: string;
}
