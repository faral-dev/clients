<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { isoDurationFromMs } from '$lib/utils/date.js';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import Select from '@faral/ui/Select.svelte';
	import { browser } from '$app/env';
	import { isMobile } from '$lib/stores/mobile.svelte.js';
	import { calendar } from '$lib/stores/calendar.svelte.js';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { contacts } from '$lib/stores/contacts.svelte.js';
	import * as calendarApi from '$lib/api/calendar.js';
	import type { CalendarEvent, RecurrenceRule, Participant } from '$lib/api/types.js';
	import {
		ICON_CHEVRON_LEFT,
		ICON_CHEVRON_RIGHT,
		ICON_CHEVRON_DOWN,
		ICON_CLOCK,
		ICON_MAP_PIN,
		ICON_ALIGN_LEFT,
		ICON_MORE,
		ICON_UPLOAD,
		ICON_REPEAT,
		ICON_USER_PLUS,
		ICON_MAIL
	} from '$lib/icons.js';
	import AttendeeInput from '$lib/components/AttendeeInput.svelte';
	import { onMount, onDestroy, tick, untrack } from 'svelte';
	import {
		compareEventStart,
		dateKeyToUTCISO,
		formatDateKey,
		groupEventsByDate,
		monthGrid,
		parseDateOnly,
		periodTitle as formatPeriodTitle,
		shiftPeriod,
		startOfWeek,
		viewColumns,
		type CalendarView,
		type DayCell,
		type DayColumn
	} from './calendar-dates.js';
	import {
		combineDateTimeToISO,
		durationHeightPx,
		durationLabel,
		durationToMinutes,
		formatEventTime,
		formatHourLabel,
		formatTimeOfDay,
		minutesToTimeStr,
		snapTo15,
		startOffsetPx,
		timeStrToMinutes,
		newEventStart,
		eventEnd,
		shiftedEndTime
	} from './calendar-time.js';
	import {
		arrayToParticipants,
		attendeeEntry,
		eventHasParticipants,
		getParticipantEmail,
		groupInviteesByStatus as groupInvitees,
		isOrganizer,
		participantsToArray
	} from './calendar-participants.js';
	import {
		DAY_CODES,
		describeRecurrence,
		recurrenceFormFromRule,
		recurrenceRulesFromForm,
		type RecurrencePreset
	} from './calendar-recurrence.js';

	const WEEKDAYS = $derived(
		Array.from({ length: 7 }, (_, i) =>
			new Intl.DateTimeFormat($languageLocale, { weekday: 'short' }).format(
				new Date(2023, 0, 1 + i)
			)
		)
	);
	const VIEW_MODES: Array<{ mode: CalendarView; label: string }> = $derived([
		{ mode: 'day', label: $i18nText('web.routes.calendar.page.svelte.580922644d') },
		{ mode: '3day', label: $i18nText('web.routes.calendar.page.svelte.8e8d8e2b76') },
		{ mode: 'workweek', label: $i18nText('web.routes.calendar.page.svelte.226abc38a4') },
		{ mode: 'week', label: $i18nText('web.routes.calendar.page.svelte.a521581c8b') },
		{ mode: 'month', label: $i18nText('web.routes.calendar.page.svelte.df26821150') }
	]);

	const MOBILE_VIEW_MODES = $derived(VIEW_MODES.filter((m) => m.mode !== 'workweek'));
	const DEFAULT_START_TIME = '09:00';
	const DEFAULT_END_TIME = '10:00';
	const STORAGE_KEY_EVENT = 'faral:calendar:editingEventId';
	const HOUR_HEIGHT = 60;
	const HOURS = Array.from({ length: 24 }, (_, i) => i);

	const VALID_VIEWS: CalendarView[] = ['day', '3day', 'workweek', 'week', 'month'];
	let viewMode = $state<CalendarView>(
		VALID_VIEWS.includes(calendar.getSavedViewMode() as CalendarView)
			? (calendar.getSavedViewMode() as CalendarView)
			: 'month'
	);
	let viewDate = $state(parseDateOnly(calendar.selectedDate));
	let viewDropdownOpen = $state(false);
	let moreMenuOpen = $state(false);

	// Quick popup state (Outlook-style compact form)
	let quickPopupOpen = $state(false);
	let quickPopupX = $state(0);
	let quickPopupY = $state(0);

	// Full modal state
	let modalOpen = $state(false);
	let editingEventId = $state<string | null>(null);
	let editingEvent = $state<CalendarEvent | null>(null);
	let saving = $state(false);
	let importing = $state(false);
	let importInput = $state<HTMLInputElement | null>(null);
	let timeGridRef = $state<HTMLDivElement | null>(null);

	// Shared form state
	let formTitle = $state('');
	let formDate = $state(calendar.selectedDate);
	let formStartTime = $state(DEFAULT_START_TIME);
	let formEndTime = $state(DEFAULT_END_TIME);
	let formAllDay = $state(false);
	let formLocation = $state('');
	let formDescription = $state('');
	let formAttendees = $state<Participant[]>([]);

	// Recurrence state
	let formRecurrence = $state<RecurrencePreset>('none');
	let formRecurrenceInterval = $state(1);
	let formRecurrenceFrequency = $state<'daily' | 'weekly' | 'monthly' | 'yearly'>('weekly');
	let formRecurrenceByDay = $state<string[]>([]);
	let formRecurrenceEndType = $state<'never' | 'count' | 'until'>('never');
	let formRecurrenceCount = $state(10);
	let formRecurrenceUntil = $state('');

	/**
	 * Keeping an open event in step with what everyone else is doing to it.
	 *
	 * The modal is an edit form, so a change arriving from someone else cannot simply
	 * overwrite it: `pristineForm` is what the form held when it was last filled from the
	 * server, and anything different is the user's own unsaved work. Untouched, the form
	 * follows the event live; touched, it says so and offers to reload, and the user decides.
	 *
	 * Participation statuses are deliberately absent from the fingerprint — they are the
	 * server's to change, and an attendee accepting must not count as the user editing.
	 */
	let pristineForm = $state('');
	let remoteChange = $state<'changed' | 'deleted' | null>(null);

	function formFingerprint(): string {
		return JSON.stringify([
			formTitle.trim(),
			formDate,
			formStartTime,
			formEndTime,
			formAllDay,
			formLocation.trim(),
			formDescription.trim(),
			formAttendees.map((a) => getParticipantEmail(a).toLowerCase()).sort(),
			formRecurrence,
			formRecurrenceInterval,
			formRecurrenceFrequency,
			[...formRecurrenceByDay].sort(),
			formRecurrenceEndType,
			formRecurrenceCount,
			formRecurrenceUntil
		]);
	}

	let formDirty = $derived(modalOpen && !!editingEventId && formFingerprint() !== pristineForm);
	let recurrenceDropdownOpen = $state(false);
	let customRecurrenceOpen = $state(false);

	// Schedule panel state
	let scheduleDayEvents = $state<CalendarEvent[]>([]);
	let scheduleGridRef = $state<HTMLDivElement | null>(null);
	let draggingHandle = $state<'start' | 'end' | 'move' | null>(null);
	let dragMoveOffsetMin = $state(0); // offset in minutes from pointer to event start

	const MODAL_HOUR_HEIGHT = 48;
	const MODAL_HOURS = Array.from({ length: 24 }, (_, i) => i);
	const DAY_LABELS_SHORT = $derived(
		Array.from({ length: 7 }, (_, i) =>
			new Intl.DateTimeFormat($languageLocale, { weekday: 'narrow' }).format(
				new Date(2023, 0, 1 + i)
			)
		)
	);

	let nowMinutes = $state(getCurrentMinutes());
	let nowTimer: ReturnType<typeof setInterval> | null = null;

	onMount(() => {
		nowTimer = setInterval(() => {
			nowMinutes = getCurrentMinutes();
		}, 60_000);
		window.addEventListener('calendar-command', handleCalendarCommand as EventListener);
		if (contacts.contacts.length === 0) {
			contacts.loadContacts();
		}
		// Colleagues are attendees too, and the attendee picker offers them.
		if (contacts.directoryCount === 0) {
			void contacts.loadDirectory();
		}

		// Restore editing event after refresh — handled by $effect below
		// since events may not be loaded yet when onMount fires
	});

	onDestroy(() => {
		if (nowTimer) clearInterval(nowTimer);
		window.removeEventListener('calendar-command', handleCalendarCommand as EventListener);
	});

	// Restore editing event once events are loaded
	let restoredEvent = false;
	$effect(() => {
		const events = calendar.events;
		if (!events.length) return;
		untrack(() => {
			if (restoredEvent || editingEventId) return;
			restoredEvent = true;
			try {
				const savedEventId = localStorage.getItem(STORAGE_KEY_EVENT);
				if (savedEventId) {
					const event = events.find((e) => e.id === savedEventId);
					if (event) {
						openEdit(event);
					} else {
						localStorage.removeItem(STORAGE_KEY_EVENT);
					}
				}
			} catch {
				// A saved selection that can't be restored is dropped; the calendar opens without it.
			}
		});
	});

	/**
	 * The open event as the store now holds it.
	 *
	 * A recurring event is expanded into one entry per occurrence, all sharing the event id,
	 * so matching on the id alone would hand back whichever occurrence happens to come first
	 * in the visible range — and repopulating the form from it would silently move the date
	 * the user is editing.
	 */
	function findOpenEvent(events: CalendarEvent[]): CalendarEvent | undefined {
		const id = editingEventId;
		if (!id) return undefined;
		const occurrence = editingEvent?._occurrenceDate;
		if (occurrence) {
			return events.find((e) => e.id === id && e._occurrenceDate === occurrence);
		}
		return events.find((e) => e.id === id);
	}

	// Keep an open event in step with changes made elsewhere — another member of a shared
	// calendar editing it, or an attendee accepting or declining.
	$effect(() => {
		const events = calendar.events;
		const id = editingEventId;
		if (!modalOpen || !id || !events.length) return;
		const updated = findOpenEvent(events);
		if (!updated) return;
		untrack(() => {
			// A deletion is final: a reload that still hands the event back is a read racing
			// the delete, not the event coming back, so the notice stays put.
			if (remoteChange === 'deleted') return;
			if (!formDirty) {
				// Nothing of the user's to lose: follow the event.
				populateForm(updated);
				remoteChange = null;
				return;
			}
			// Unsaved edits: say the event moved under them rather than discarding their work.
			// Participation statuses still sync — they are nobody's edit, and saving with a
			// stale one would reset an attendee's answer.
			if (updated.participants) {
				editingEvent = { ...editingEvent!, participants: updated.participants };
				formAttendees = formAttendees.map((a) => {
					const email = getParticipantEmail(a).toLowerCase();
					if (!email) return a;
					const match = Object.values(updated.participants!).find(
						(p) => getParticipantEmail(p).toLowerCase() === email
					);
					if (match?.participationStatus) {
						return { ...a, participationStatus: match.participationStatus };
					}
					return a;
				});
			}
			remoteChange = 'changed';
		});
	});

	// An event deleted or cancelled elsewhere vanishes from the list, but so does one that
	// merely moved out of the visible range — only the delta says which, so it is the delta
	// that is trusted here.
	$effect(() => {
		const change = calendar.lastRemoteChange;
		const id = editingEventId;
		if (!modalOpen || !id || !change || change.eventId !== id) return;
		if (change.eventType === 'calendar.deleted' || change.eventType === 'calendar.cancelled') {
			untrack(() => {
				remoteChange = 'deleted';
			});
		}
	});

	/** Discard local edits and take the event as it now stands on the server. */
	async function reloadEditingEvent() {
		const id = editingEventId;
		if (!id) return;
		const latest = findOpenEvent(calendar.events);
		if (!latest) return;
		const { decryptEventFields } = await import('$lib/vault/calendar-crypto.js');
		populateForm(await decryptEventFields(latest));
		remoteChange = null;
	}

	function handleCalendarCommand(
		e: CustomEvent<{ command: string; mode?: string; delta?: number }>
	) {
		const { command, mode, delta } = e.detail;
		switch (command) {
			case 'today':
				goToToday();
				break;
			case 'set-view':
				if (mode) setViewMode(mode as CalendarView);
				break;
			case 'move-period':
				if (delta !== undefined) movePeriod(delta);
				break;
			case 'escape':
				if (recurrenceDropdownOpen) recurrenceDropdownOpen = false;
				else if (viewDropdownOpen) viewDropdownOpen = false;
				else if (moreMenuOpen) moreMenuOpen = false;
				else if (quickPopupOpen) closeQuickPopup();
				else if (modalOpen) closeModal();
				break;
		}
	}

	function getCurrentMinutes(): number {
		const now = new Date();
		return now.getHours() * 60 + now.getMinutes();
	}

	// Sync viewDate with selectedDate
	$effect(() => {
		const selectedKey = calendar.selectedDate;
		const selected = parseDateOnly(selectedKey);
		if (formatDateKey(viewDate) !== selectedKey) {
			viewDate = selected;
		}
	});

	// Load events when date or view mode changes
	$effect(() => {
		const selectedKey = calendar.selectedDate;
		const mode = viewMode;
		void loadEventsForView(selectedKey, mode);
	});

	// Auto-scroll timeline views
	$effect(() => {
		const mode = viewMode;
		const _ = calendar.selectedDate;
		if (mode !== 'month') {
			void scrollToWorkingHours();
		}
	});

	// Watch for new event requests from sidebar
	let prevNewEventTrigger = calendar.newEventRequested;
	$effect(() => {
		const current = calendar.newEventRequested;
		if (current > prevNewEventTrigger) {
			prevNewEventTrigger = current;
			openFullCreate(calendar.selectedDate);
		}
	});

	async function scrollToWorkingHours() {
		await tick();
		if (!timeGridRef) return;
		const allEvents = calendar.events;
		let scrollTo = 8 * HOUR_HEIGHT;
		if (allEvents.length > 0) {
			const sorted = [...allEvents].sort((a, b) => compareEventStart(a.start, b.start));
			const firstTop = eventTopPx(sorted[0].start);
			if (firstTop < scrollTo) {
				scrollTo = Math.max(0, firstTop - 20);
			}
		}
		timeGridRef.scrollTop = scrollTo;
	}

	async function loadEventsForView(dateKey: string, mode: CalendarView) {
		switch (mode) {
			case 'day':
				await calendar.loadEventsForDay(dateKey);
				break;
			case '3day': {
				const d = parseDateOnly(dateKey);
				const from = dateKeyToUTCISO(dateKey);
				const toDate = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 3);
				const to = dateKeyToUTCISO(formatDateKey(toDate));
				await calendar.loadEventsInRange(from, to);
				break;
			}
			case 'workweek': {
				const d = parseDateOnly(dateKey);
				const ws = startOfWeek(d);
				const mon = new Date(ws.getFullYear(), ws.getMonth(), ws.getDate() + 1);
				const sat = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 5);
				const from = dateKeyToUTCISO(formatDateKey(mon));
				const to = dateKeyToUTCISO(formatDateKey(sat));
				await calendar.loadEventsInRange(from, to);
				break;
			}
			case 'week':
				await calendar.loadEventsForWeek(dateKey);
				break;
			default:
				await calendar.loadEventsForMonth(dateKey);
				break;
		}
	}

	const isMobileView = browser && window.innerWidth <= 768;

	function periodTitle(): string {
		return formatPeriodTitle(viewMode, viewDate, isMobileView, $languageLocale);
	}

	function monthCells(): DayCell[] {
		return monthGrid(viewDate, groupEventsByDate(calendar.events));
	}

	function timelineColumns(): DayColumn[] {
		return viewColumns(viewMode, viewDate, groupEventsByDate(calendar.events));
	}

	function setSelectedDate(date: Date) {
		const key = formatDateKey(date);
		viewDate = parseDateOnly(key);
		calendar.setSelectedDate(key);
	}

	function movePeriod(delta: number) {
		setSelectedDate(shiftPeriod(viewMode, parseDateOnly(calendar.selectedDate), delta));
	}

	function setViewMode(mode: CalendarView) {
		if (viewMode === mode) return;
		viewMode = mode;
		calendar.saveViewMode(mode);
		viewDropdownOpen = false;
	}

	function goToToday() {
		setSelectedDate(new Date());
	}

	function currentViewLabel(): string {
		return (
			VIEW_MODES.find((m) => m.mode === viewMode)?.label ??
			$i18nText('web.routes.calendar.page.svelte.10e3c4ed62')
		);
	}

	// -- Invitation / RSVP helpers --
	function getCurrentUserParticipant(
		event: CalendarEvent
	): { key: string; participant: Participant } | null {
		return attendeeEntry(event, auth.user?.email);
	}

	function eventNeedsAction(event: CalendarEvent): boolean {
		const entry = getCurrentUserParticipant(event);
		return entry?.participant.participationStatus === 'needs-action';
	}

	function getCurrentUserStatus(event: CalendarEvent): string | undefined {
		return getCurrentUserParticipant(event)?.participant.participationStatus;
	}

	let isAttendeeView = $derived(
		editingEvent
			? !isOrganizer(editingEvent, auth.user?.email) && !!getCurrentUserParticipant(editingEvent)
			: false
	);

	function groupInviteesByStatus(event: CalendarEvent) {
		return groupInvitees(event, auth.user?.email);
	}

	async function respondToInvitation(
		event: CalendarEvent,
		status: 'accepted' | 'tentative' | 'declined'
	) {
		const entry = getCurrentUserParticipant(event);
		if (!entry || !event.participants) return;
		saving = true;
		try {
			const updatedParticipants = { ...event.participants };
			updatedParticipants[entry.key] = { ...entry.participant, participationStatus: status };
			// The store saves the answer and, for an organizer outside faral, sends faral's reply.
			const { replySent } = await calendar.respondToInvitation(event, entry.key, status);
			const told = replySent ? $i18nText('context.583a19afd4cedb75') : '';

			if (status === 'declined') {
				modalOpen = false;
				try {
					localStorage.removeItem(STORAGE_KEY_EVENT);
				} catch {
					/* Storage is optional. */
				}
				toast.success($i18nText('dynamic.8b63e1e90484a086', { p0: String(told) }));
			} else {
				editingEvent = { ...event, participants: updatedParticipants };
				toast.success(
					`${status === 'accepted' ? $i18nText('context.38dbe622e254db80') : $i18nText('context.d631738093a2c687')}${told}`
				);
			}
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.calendar.page.svelte.025ec2be4c')
			);
		} finally {
			saving = false;
		}
	}

	// -- Quick popup (compact Outlook-style) --
	function changeStartTime(value: string) {
		if (!value) return;
		formEndTime = shiftedEndTime(formDate, formStartTime, formEndTime, value);
		formStartTime = value;
	}

	function formEndISO(): string {
		const end = eventEnd(formDate, formStartTime, formEndTime || DEFAULT_END_TIME);
		return combineDateTimeToISO(formatDateKey(end), formatTimeOfDay(end));
	}

	function resetForm(dateKey: string, startTime?: string) {
		editingEventId = null;
		editingEvent = null;
		try {
			localStorage.removeItem(STORAGE_KEY_EVENT);
		} catch {
			/* Storage is optional. */
		}
		formTitle = '';
		const start = newEventStart(dateKey, new Date(), startTime);
		formDate = formatDateKey(start);
		formAllDay = false;
		formStartTime = formatTimeOfDay(start);
		formEndTime = formatTimeOfDay(new Date(start.getTime() + 3_600_000));
		formLocation = '';
		formDescription = '';
		formAttendees = [];
		formRecurrence = 'none';
		formRecurrenceInterval = 1;
		formRecurrenceFrequency = 'weekly';
		formRecurrenceByDay = [];
		formRecurrenceEndType = 'never';
		formRecurrenceCount = 10;
		formRecurrenceUntil = '';
		recurrenceDropdownOpen = false;
		customRecurrenceOpen = false;
	}

	function openQuickPopup(dateKey: string, clientX: number, clientY: number, startTime?: string) {
		resetForm(dateKey, startTime);
		const popupW = 380;
		const popupH = 420;
		const pad = 16;
		let x = clientX + 8;
		let y = clientY + 8;
		if (x + popupW > window.innerWidth - pad) x = clientX - popupW - 8;
		if (y + popupH > window.innerHeight - pad) y = window.innerHeight - popupH - pad;
		quickPopupX = Math.max(pad, x);
		quickPopupY = Math.max(pad, y);
		quickPopupOpen = true;
	}

	function closeQuickPopup() {
		quickPopupOpen = false;
	}

	function openMoreOptions() {
		quickPopupOpen = false;
		modalOpen = true;
	}

	// -- Full modal (Outlook-style detailed editor) --
	function openFullCreate(dateKey: string, startTime?: string) {
		resetForm(dateKey, startTime);
		modalOpen = true;
	}

	/**
	 * Fill the form from an event and take it as the baseline for "unchanged".
	 *
	 * Shared by opening the editor and by refreshing it when someone else changes the event
	 * under it, which is why it does not touch modalOpen.
	 */
	function populateForm(decrypted: CalendarEvent) {
		editingEventId = decrypted.id;
		editingEvent = decrypted;
		formTitle = (decrypted.title || '').trim();
		const start = decrypted.start ? new Date(decrypted.start) : new Date();
		const startValid = !Number.isNaN(start.getTime());
		const startDate = startValid ? start : new Date();
		formDate = formatDateKey(startDate);
		formStartTime = formatTimeOfDay(startDate);
		const durationMinutes = durationToMinutes(decrypted.duration);
		formEndTime = formatTimeOfDay(new Date(startDate.getTime() + durationMinutes * 60_000));
		formAllDay = decrypted.duration === 'P1D';
		formLocation = decrypted.location || '';
		formDescription = decrypted.description || '';
		formAttendees = participantsToArray(
			decrypted.participants,
			decrypted.organizerCalendarAddress || auth.user?.email
		);
		parseRecurrenceFromEvent(decrypted);
		pristineForm = formFingerprint();
	}

	async function openEdit(event: CalendarEvent) {
		recurrenceChoiceAction = null;
		remoteChange = null;
		// Decrypt encrypted fields before populating the form
		const { decryptEventFields } = await import('$lib/vault/calendar-crypto.js');
		const decrypted = await decryptEventFields(event);

		populateForm(decrypted);
		try {
			localStorage.setItem(STORAGE_KEY_EVENT, decrypted.id);
		} catch {
			/* Storage is optional. */
		}
		modalOpen = true;
	}

	function parseRecurrenceFromEvent(event: CalendarEvent) {
		const form = recurrenceFormFromRule(event.recurrenceRules?.[0]);
		formRecurrence = form.preset;
		formRecurrenceInterval = form.interval;
		formRecurrenceFrequency = form.frequency;
		formRecurrenceByDay = form.byDay;
		formRecurrenceEndType = form.endType;
		formRecurrenceCount = form.count;
		formRecurrenceUntil = form.until;
		customRecurrenceOpen = form.preset === 'custom';
		recurrenceDropdownOpen = false;
	}

	function closeModal() {
		if (saving) return;
		modalOpen = false;
		try {
			localStorage.removeItem(STORAGE_KEY_EVENT);
		} catch {
			/* Storage is optional. */
		}
	}

	function buildRecurrenceRules(): RecurrenceRule[] | undefined {
		return recurrenceRulesFromForm(
			{
				preset: formRecurrence,
				interval: formRecurrenceInterval,
				frequency: formRecurrenceFrequency,
				byDay: formRecurrenceByDay,
				endType: formRecurrenceEndType,
				count: formRecurrenceCount,
				until: formRecurrenceUntil
			},
			formDate
		);
	}

	async function saveEvent() {
		const title = formTitle.trim();
		if (!title) {
			toast.error($i18nText('web.routes.calendar.page.svelte.f73ec695fd'));
			return;
		}
		if (!formDate) {
			toast.error($i18nText('web.routes.calendar.page.svelte.ac59e6acea'));
			return;
		}

		// If editing a recurring event, ask which scope
		if (editingEventId && (editingEvent?.recurrenceRules?.length ?? 0) > 0) {
			recurrenceChoiceAction = 'save';
			return;
		}

		await saveEventInner();
	}

	async function saveEventInner() {
		const title = formTitle.trim();
		if (!title) return;

		saving = true;
		try {
			const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
			const recurrenceRules = buildRecurrenceRules();
			const participantData =
				formAttendees.length > 0 ? arrayToParticipants(formAttendees, auth.user) : null;
			let payload: Record<string, unknown>;

			// For updates: send empty map to clear participants; for creates: omit if none.
			const participants = participantData
				? participantData.participants
				: editingEventId
					? {}
					: undefined;
			const organizerAddr =
				participantData?.organizerCalendarAddress ?? (editingEventId ? '' : undefined);

			if (formAllDay) {
				payload = {
					title,
					start: combineDateTimeToISO(formDate, '00:00'),
					duration: 'P1D',
					timeZone,
					location: formLocation.trim() || undefined,
					description: formDescription.trim() || undefined,
					recurrenceRules,
					participants,
					organizerCalendarAddress: organizerAddr
				};
			} else {
				payload = {
					title,
					start: combineDateTimeToISO(formDate, formStartTime),
					end: formEndISO(),
					timeZone,
					location: formLocation.trim() || undefined,
					description: formDescription.trim() || undefined,
					recurrenceRules,
					participants,
					organizerCalendarAddress: organizerAddr
				};
			}

			if (editingEventId) {
				await calendar.updateEvent(
					editingEventId,
					payload as Parameters<typeof calendar.updateEvent>[1]
				);
				toast.success($i18nText('web.routes.calendar.page.svelte.222731625b'));
			} else {
				await calendar.createEvent(payload as Parameters<typeof calendar.createEvent>[0]);
				toast.success($i18nText('web.routes.calendar.page.svelte.000c0772f0'));
			}
			quickPopupOpen = false;
			modalOpen = false;
			try {
				localStorage.removeItem(STORAGE_KEY_EVENT);
			} catch {
				/* Storage is optional. */
			}
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.calendar.page.svelte.2da343a12a')
			);
		} finally {
			saving = false;
		}
	}

	// 'delete' or 'save' — shows "this occurrence / all occurrences" choice
	let recurrenceChoiceAction = $state<'delete' | 'save' | null>(null);

	async function removeEvent() {
		if (!editingEventId || saving) return;
		const isRecurring = (editingEvent?.recurrenceRules?.length ?? 0) > 0;
		if (isRecurring) {
			recurrenceChoiceAction = 'delete';
			return;
		}
		confirmDeleteEvent = true;
	}

	let confirmDeleteEvent = $state(false);

	async function handleRecurrenceChoice(scope: 'this' | 'all') {
		const action = recurrenceChoiceAction;
		recurrenceChoiceAction = null;
		if (action === 'delete') {
			if (scope === 'this') await doDeleteOccurrence();
			else await doDeleteAll();
		} else if (action === 'save') {
			if (scope === 'this') await doSaveOccurrence();
			else await doSaveAll();
		}
	}

	async function doDeleteOccurrence() {
		if (!editingEventId || !editingEvent?._occurrenceDate || saving) return;
		saving = true;
		try {
			await calendar.excludeOccurrence(editingEventId, editingEvent._occurrenceDate);
			toast.success($i18nText('web.routes.calendar.page.svelte.ee63eca270'));
			modalOpen = false;
			try {
				localStorage.removeItem(STORAGE_KEY_EVENT);
			} catch {
				/* Storage is optional. */
			}
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.calendar.page.svelte.bdbe28de5c')
			);
		} finally {
			saving = false;
		}
	}

	async function doDeleteAll() {
		if (!editingEventId || saving) return;
		saving = true;
		try {
			await calendar.deleteEvent(editingEventId);
			toast.success($i18nText('web.routes.calendar.page.svelte.203c40e364'));
			modalOpen = false;
			try {
				localStorage.removeItem(STORAGE_KEY_EVENT);
			} catch {
				/* Storage is optional. */
			}
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.calendar.page.svelte.c99ccabe10')
			);
		} finally {
			saving = false;
		}
	}

	// Save only this occurrence via recurrenceOverrides patch
	async function doSaveOccurrence() {
		if (!editingEventId || !editingEvent?._occurrenceDate || saving) return;
		saving = true;
		try {
			// Build override with only the fields that differ from the master
			const override: Record<string, unknown> = {};
			const newStart = formAllDay
				? combineDateTimeToISO(formDate, '00:00')
				: combineDateTimeToISO(formDate, formStartTime);
			if (newStart !== editingEvent._occurrenceDate) {
				override.start = newStart;
			}
			const title = formTitle.trim();
			if (title !== (editingEvent.title || '').trim()) {
				override.title = title;
			}
			if (!formAllDay) {
				const startDate = new Date(`${formDate}T${formStartTime}:00`);
				const endDate = eventEnd(formDate, formStartTime, formEndTime || DEFAULT_END_TIME);
				const diffMs = endDate.getTime() - startDate.getTime();
				if (diffMs > 0) {
					const duration = isoDurationFromMs(diffMs);
					if (duration !== (editingEvent.duration || '')) {
						override.duration = duration;
					}
				}
			}
			if (formLocation.trim() !== (editingEvent.location || '')) {
				override.location = formLocation.trim();
			}
			if (formDescription.trim() !== (editingEvent.description || '')) {
				override.description = formDescription.trim();
			}

			if (Object.keys(override).length === 0) {
				// No changes from original — remove the override entry
				await calendar.removeOccurrenceOverride(editingEventId, editingEvent._occurrenceDate);
				toast.success($i18nText('web.routes.calendar.page.svelte.b06f617bfa'));
			} else {
				await calendar.overrideOccurrence(editingEventId, editingEvent._occurrenceDate, override);
				toast.success($i18nText('web.routes.calendar.page.svelte.42ce11bdba'));
			}
			modalOpen = false;
			try {
				localStorage.removeItem(STORAGE_KEY_EVENT);
			} catch {
				/* Storage is optional. */
			}
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.calendar.page.svelte.f289ba8cdd')
			);
		} finally {
			saving = false;
		}
	}

	async function doSaveAll() {
		// Delegate to the existing saveEvent logic
		await saveEventInner();
	}

	async function cancelEvent() {
		if (!editingEventId || saving) return;
		saving = true;
		try {
			await calendar.cancelEvent(editingEventId);
			toast.success($i18nText('web.routes.calendar.page.svelte.f3a2831ab3'));
			modalOpen = false;
			try {
				localStorage.removeItem(STORAGE_KEY_EVENT);
			} catch {
				/* Storage is optional. */
			}
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.calendar.page.svelte.1737297033')
			);
		} finally {
			saving = false;
		}
	}

	const hasAttendees = $derived(formAttendees.length > 0);

	function triggerICSImport() {
		moreMenuOpen = false;
		importInput?.click();
	}

	async function handleICSImport(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		importing = true;
		try {
			const created = await calendar.importICS(file);
			if (created === 0) toast.info($i18nText('web.routes.calendar.page.svelte.b6c572c76c'));
			else if (created === 1)
				toast.success($i18nText('web.routes.calendar.page.svelte.83ac8598a7'));
			else toast.success($i18nText('dynamic.ac40fe3d283f013b', { p0: String(created) }));
		} catch (err) {
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.calendar.page.svelte.9a77cbbaaf')
			);
		} finally {
			importing = false;
		}
	}

	function eventTopPx(start?: string): number {
		return startOffsetPx(start, HOUR_HEIGHT);
	}

	function eventHeightPx(duration?: string): number {
		return durationHeightPx(duration, HOUR_HEIGHT, 20);
	}

	function handleTimeGridClick(e: MouseEvent, dateKey: string) {
		if ((e.target as HTMLElement).closest('.timeline-event')) return;
		const target = e.currentTarget as HTMLElement;
		const rect = target.getBoundingClientRect();
		const y = e.clientY - rect.top;
		const totalMinutes = Math.floor(y / (HOUR_HEIGHT / 60));
		const hour = Math.floor(totalMinutes / 60);
		const minute = (Math.floor(totalMinutes / 30) * 30) % 60;
		const time = `${String(Math.min(hour, 23)).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
		openQuickPopup(dateKey, e.clientX, e.clientY, time);
	}

	function handleMonthCellClick(e: MouseEvent, dateKey: string) {
		openQuickPopup(dateKey, e.clientX, e.clientY);
	}

	// -- Schedule panel helpers --
	async function loadScheduleDayEvents(dateKey: string) {
		if (!calendar.selectedCalendarId) {
			scheduleDayEvents = [];
			return;
		}
		try {
			const [y, m, d] = dateKey.split('-').map(Number);
			const from = new Date(Date.UTC(y, m - 1, d)).toISOString();
			const to = new Date(Date.UTC(y, m - 1, d + 1)).toISOString();
			const result = await calendarApi.queryCalendarEvents(calendar.selectedCalendarId, from, to);
			scheduleDayEvents = result.events ?? [];
		} catch {
			scheduleDayEvents = [];
		}
	}

	// Load schedule panel events when modal opens or form date changes
	$effect(() => {
		if (modalOpen && formDate) {
			void loadScheduleDayEvents(formDate);
		}
	});

	// Scroll schedule panel to working hours when it mounts
	$effect(() => {
		if (modalOpen && scheduleGridRef) {
			void tick().then(() => {
				if (scheduleGridRef) scheduleGridRef.scrollTop = 8 * MODAL_HOUR_HEIGHT;
			});
		}
	});

	function scheduleFormDateLabel(): string {
		const d = parseDateOnly(formDate);
		return d.toLocaleDateString($languageLocale, {
			weekday: 'short',
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		});
	}

	function moveScheduleDay(delta: number) {
		const d = parseDateOnly(formDate);
		const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta);
		formDate = formatDateKey(next);
	}

	function formEventTopPx(): number {
		if (formAllDay) return 0;
		const [h, m] = formStartTime.split(':').map(Number);
		return (h * 60 + m) * (MODAL_HOUR_HEIGHT / 60);
	}

	function formEventHeightPx(): number {
		if (formAllDay) return MODAL_HOUR_HEIGHT;
		const [sh, sm] = formStartTime.split(':').map(Number);
		const [eh, em] = formEndTime.split(':').map(Number);
		let startMin = sh * 60 + sm;
		let endMin = eh * 60 + em;
		if (endMin < startMin) endMin += 24 * 60;
		if (endMin === startMin) endMin = startMin + 60;
		return Math.max((endMin - startMin) * (MODAL_HOUR_HEIGHT / 60), 15);
	}

	function formEventDurationLabel(): string {
		return durationLabel(formStartTime, formEndTime);
	}

	function handleSchedulePointerDown(e: PointerEvent, handle: 'start' | 'end') {
		e.preventDefault();
		e.stopPropagation();
		draggingHandle = handle;
		(e.target as HTMLElement).setPointerCapture(e.pointerId);
	}

	function handleScheduleMoveDown(e: PointerEvent) {
		// Ignore if the click is on a drag handle
		if ((e.target as HTMLElement).closest('.schedule-drag-handle')) return;
		e.preventDefault();
		e.stopPropagation();
		draggingHandle = 'move';
		// Calculate offset from pointer position to event start time
		if (scheduleGridRef) {
			const rect = scheduleGridRef.getBoundingClientRect();
			const scrollTop = scheduleGridRef.scrollTop;
			const y = e.clientY - rect.top + scrollTop;
			const pointerMin = y / (MODAL_HOUR_HEIGHT / 60);
			const [sh, sm] = formStartTime.split(':').map(Number);
			dragMoveOffsetMin = pointerMin - (sh * 60 + sm);
		}
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	function handleSchedulePointerMove(e: PointerEvent) {
		if (!draggingHandle || !scheduleGridRef) return;
		const rect = scheduleGridRef.getBoundingClientRect();
		const scrollTop = scheduleGridRef.scrollTop;
		const y = e.clientY - rect.top + scrollTop;
		const totalMinutes = snapTo15(Math.floor(y / (MODAL_HOUR_HEIGHT / 60)));
		const clamped = Math.max(0, Math.min(24 * 60 - 15, totalMinutes));

		if (draggingHandle === 'start') {
			const [eh, em] = formEndTime.split(':').map(Number);
			const endMin = eh * 60 + em;
			const newStart = Math.min(clamped, endMin - 15);
			formStartTime = minutesToTimeStr(Math.max(0, newStart));
		} else if (draggingHandle === 'end') {
			const [sh, sm] = formStartTime.split(':').map(Number);
			const startMin = sh * 60 + sm;
			const newEnd = Math.max(clamped, startMin + 15);
			formEndTime = minutesToTimeStr(Math.min(24 * 60, newEnd));
		} else if (draggingHandle === 'move') {
			// Move the entire block, preserving duration
			const [sh, sm] = formStartTime.split(':').map(Number);
			const [eh, em] = formEndTime.split(':').map(Number);
			const duration = (eh * 60 + em - (sh * 60 + sm) + 1440) % 1440 || 60;
			const pointerMin = y / (MODAL_HOUR_HEIGHT / 60);
			const rawStart = snapTo15(Math.round(pointerMin - dragMoveOffsetMin));
			const newStart = Math.max(0, Math.min(24 * 60 - duration, rawStart));
			formStartTime = minutesToTimeStr(newStart);
			formEndTime = minutesToTimeStr(newStart + duration);
		}
	}

	function handleSchedulePointerUp() {
		draggingHandle = null;
	}

	function scheduleEventTopPx(start?: string): number {
		return startOffsetPx(start, MODAL_HOUR_HEIGHT);
	}

	function scheduleEventHeightPx(duration?: string): number {
		return durationHeightPx(duration, MODAL_HOUR_HEIGHT, 15);
	}

	function recurrenceLabel(): string {
		return describeRecurrence(formRecurrence, formDate);
	}

	function selectRecurrencePreset(preset: RecurrencePreset) {
		formRecurrence = preset;
		recurrenceDropdownOpen = false;
		if (preset === 'custom') {
			customRecurrenceOpen = true;
			// Default to weekly with current day
			const d = parseDateOnly(formDate);
			formRecurrenceFrequency = 'weekly';
			formRecurrenceByDay = [DAY_CODES[d.getDay()]];
		} else {
			customRecurrenceOpen = false;
		}
	}

	function toggleByDay(day: string) {
		if (formRecurrenceByDay.includes(day)) {
			formRecurrenceByDay = formRecurrenceByDay.filter((d) => d !== day);
		} else {
			formRecurrenceByDay = [...formRecurrenceByDay, day];
		}
	}
</script>

<svelte:head><title>{$i18nText('web.routes.calendar.page.svelte.080c70589c')}</title></svelte:head>

<div class="flex flex-1 flex-col overflow-hidden" style="background-color: var(--color-pane-list);">
	<!-- Toolbar -->
	<div
		class="flex h-12 shrink-0 items-center justify-between border-b px-4"
		style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
	>
		<div class="flex items-center gap-2">
			<button
				onclick={() => movePeriod(-1)}
				class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
				style="color: var(--color-text-secondary);"
				title={$i18nText('web.routes.calendar.page.svelte.0f44790a6c')}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"
					><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} /></svg
				>
			</button>
			<button
				onclick={() => movePeriod(1)}
				class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
				style="color: var(--color-text-secondary);"
				title={$i18nText('web.routes.calendar.page.svelte.ee10fe0be9')}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"
					><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} /></svg
				>
			</button>
			<h2 class="ml-1 text-base font-semibold" style="color: var(--color-text-primary);">
				{periodTitle()}
			</h2>
		</div>

		<div class="flex items-center gap-2">
			<!-- View mode dropdown -->
			<div class="view-dropdown relative">
				<button
					onclick={() => (viewDropdownOpen = !viewDropdownOpen)}
					class="flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm"
					style="border-color: var(--color-border-primary); color: var(--color-text-secondary); background-color: var(--color-bg-primary);"
				>
					{currentViewLabel()}
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
						><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_DOWN} /></svg
					>
				</button>
				{#if viewDropdownOpen}
					<div
						class="fixed inset-0 z-10"
						role="presentation"
						onclick={() => (viewDropdownOpen = false)}
					></div>
					<div
						class="absolute right-0 top-full z-20 mt-1 min-w-[140px] overflow-hidden rounded-md border py-1"
						style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
					>
						{#each isMobile.value ? MOBILE_VIEW_MODES : VIEW_MODES as mode}
							<button
								onclick={() => setViewMode(mode.mode)}
								class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
								style="color: {viewMode === mode.mode
									? 'var(--color-accent)'
									: 'var(--color-text-secondary)'}; background-color: {viewMode === mode.mode
									? 'var(--color-accent-subtle)'
									: 'transparent'};"
							>
								{mode.label}
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<!-- More menu (three dots) -->
			<div class="relative">
				<button
					onclick={() => (moreMenuOpen = !moreMenuOpen)}
					class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md"
					style="color: var(--color-text-secondary);"
					title={$i18nText('web.routes.calendar.page.svelte.940af259db')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
						><path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} /></svg
					>
				</button>
				{#if moreMenuOpen}
					<div
						class="fixed inset-0 z-10"
						role="presentation"
						onclick={() => (moreMenuOpen = false)}
					></div>
					<div
						class="absolute right-0 top-full z-20 mt-1 min-w-[180px] overflow-hidden rounded-md border py-1"
						style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
					>
						<button
							onclick={triggerICSImport}
							class="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left text-sm"
							style="color: var(--color-text-secondary);"
							disabled={importing}
						>
							<svg
								class="h-4 w-4 shrink-0"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_UPLOAD} /></svg
							>
							{importing
								? $i18nText('context.60a7a5f153c33276')
								: $i18nText('context.134d7c28beae605f')}
						</button>
					</div>
				{/if}
			</div>
			<input
				bind:this={importInput}
				type="file"
				accept=".ics,text/calendar"
				onchange={handleICSImport}
				class="hidden"
			/>
		</div>
	</div>

	{#if viewMode === 'month'}
		<!-- Month grid -->
		<div class="flex-1 overflow-auto">
			<div
				class="grid grid-cols-7 overflow-hidden border-b"
				style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
			>
				{#each WEEKDAYS as day}
					<div
						class="border-b border-r px-2 py-2 text-xs font-semibold uppercase"
						style="border-color: var(--color-border-primary); color: var(--color-text-tertiary);"
					>
						{day}
					</div>
				{/each}
				{#each monthCells() as cell}
					<div
						onclick={(e) => handleMonthCellClick(e, cell.key)}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								openQuickPopup(cell.key, 400, 300);
							}
						}}
						role="button"
						tabindex="0"
						class="day-cell flex min-h-[110px] cursor-pointer flex-col border-b border-r p-1.5 text-left"
						style="border-color: var(--color-border-secondary); background-color: {cell.key ===
						calendar.selectedDate
							? 'var(--color-accent-subtle)'
							: cell.inMonth
								? 'var(--color-pane-reader)'
								: 'var(--color-bg-secondary)'};"
					>
						<div class="mb-1 flex items-center justify-between">
							<span
								class="inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-medium"
								style="color: {cell.today
									? 'var(--color-text-inverse)'
									: cell.inMonth
										? 'var(--color-text-secondary)'
										: 'var(--color-text-tertiary)'}; background-color: {cell.today
									? 'var(--color-accent)'
									: 'transparent'};"
							>
								{cell.label}
							</span>
						</div>
						<div class="flex flex-col gap-1">
							{#each cell.events.slice(0, 3) as event}
								<button
									onclick={(e) => {
										e.stopPropagation();
										openEdit(event);
									}}
									class="event-pill cursor-pointer rounded px-1.5 py-1 text-[11px]"
									style="background-color: {eventNeedsAction(event)
										? 'var(--color-warning-subtle)'
										: 'var(--color-accent-subtle)'}; color: {eventNeedsAction(event)
										? 'var(--color-warning)'
										: 'var(--color-accent)'}; {eventNeedsAction(event)
										? 'border-left: 2px dashed var(--color-warning);'
										: ''}"
									title={event.title || $i18nText('web.routes.calendar.page.svelte.5d9411fd85')}
								>
									<span class="mr-1 opacity-80"
										>{formatEventTime(event.start, $languageLocale)}</span
									>
									<span class="truncate"
										>{event.title || $i18nText('web.routes.calendar.page.svelte.a6d176cfc6')}</span
									>
								</button>
							{/each}
							{#if cell.events.length > 3}
								<span class="px-1.5 text-[11px]" style="color: var(--color-text-tertiary);"
									>{$i18nText('dynamic.b2a3b8c8ba6fc209', {
										p0: String(cell.events.length - 3)
									})}</span
								>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		</div>
	{:else}
		<!-- Timeline view -->
		{@const columns = timelineColumns()}
		<div class="flex flex-1 flex-col overflow-hidden">
			{#if columns.length > 1}
				<div class="flex shrink-0 border-b" style="border-color: var(--color-border-primary);">
					<div class="w-16 shrink-0"></div>
					{#each columns as col}
						<div
							class="flex-1 border-l px-2 py-2 text-center"
							style="border-color: var(--color-border-primary);"
						>
							<div
								class="text-[11px] font-semibold uppercase"
								style="color: var(--color-text-tertiary);"
							>
								{WEEKDAYS[col.date.getDay()]}
							</div>
							<div
								class="mx-auto mt-0.5 inline-flex h-7 w-7 items-center justify-center rounded-full text-xs font-medium"
								style="background-color: {col.today
									? 'var(--color-accent)'
									: 'transparent'}; color: {col.today
									? 'var(--color-text-inverse)'
									: 'var(--color-text-secondary)'};"
							>
								{col.date.getDate()}
							</div>
						</div>
					{/each}
				</div>
			{/if}

			<div bind:this={timeGridRef} class="flex flex-1 overflow-y-auto">
				<div class="w-16 shrink-0">
					{#each HOURS as hour}
						<div
							class="flex items-start justify-end pr-2 text-[10px]"
							style="height: {HOUR_HEIGHT}px; color: var(--color-text-tertiary);"
						>
							<span class="-mt-1.5">{formatHourLabel(hour, $languageLocale)}</span>
						</div>
					{/each}
				</div>
				{#each columns as col}
					<div
						class="relative flex-1 border-l"
						style="height: {24 * HOUR_HEIGHT}px; border-color: var(--color-border-primary);"
						onclick={(e) => handleTimeGridClick(e, col.key)}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								openQuickPopup(col.key, 400, 300);
							}
						}}
						role="button"
						tabindex="0"
					>
						{#each HOURS as hour}
							<div
								class="absolute left-0 right-0 border-t"
								style="top: {hour * HOUR_HEIGHT}px; border-color: var(--color-border-secondary);"
							></div>
						{/each}
						{#each col.events as event}
							<button
								class="timeline-event absolute cursor-pointer overflow-hidden rounded px-1.5 py-0.5 text-left"
								style="top: {eventTopPx(event.start)}px; height: {eventHeightPx(
									event.duration
								)}px; left: 2px; right: {columns.length === 1
									? '16px'
									: '2px'}; background-color: {eventNeedsAction(event)
									? 'var(--color-warning-subtle)'
									: 'var(--color-accent-subtle)'}; border-left: 3px {eventNeedsAction(event)
									? 'dashed var(--color-warning)'
									: 'solid var(--color-accent)'};"
								onclick={(e) => {
									e.stopPropagation();
									openEdit(event);
								}}
								title={event.title || $i18nText('web.routes.calendar.page.svelte.3928d5a90f')}
							>
								<div
									class="truncate text-[11px] font-medium"
									style="color: {eventNeedsAction(event)
										? 'var(--color-warning)'
										: 'var(--color-accent)'};"
								>
									{event.title || $i18nText('web.routes.calendar.page.svelte.e59d213c05')}
								</div>
								<div class="truncate text-[10px]" style="color: var(--color-text-tertiary);">
									{formatEventTime(event.start, $languageLocale)}{event.location
										? ` \u00B7 ${event.location}`
										: ''}
								</div>
							</button>
						{/each}
						{#if col.today}
							<div
								class="pointer-events-none absolute left-0 right-0 z-10"
								style="top: {nowMinutes * (HOUR_HEIGHT / 60)}px;"
							>
								<div class="flex items-center">
									<div
										class="h-2.5 w-2.5 -ml-[5px] rounded-full"
										style="background-color: var(--color-danger);"
									></div>
									<div class="h-[2px] flex-1" style="background-color: var(--color-danger);"></div>
								</div>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

<!-- Quick popup (Outlook compact form) -->
{#if quickPopupOpen}
	<div class="fixed inset-0 z-[59]" role="presentation" onclick={closeQuickPopup}></div>
	<div
		class="cal-quick-popup fixed z-[60] w-[380px] overflow-hidden rounded-xl border"
		style="left: {quickPopupX}px; top: {quickPopupY}px; background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-lg);"
		onclick={(e) => e.stopPropagation()}
		onkeydown={(e) => {
			if (e.key === 'Escape') closeQuickPopup();
		}}
		role="dialog"
		aria-label={$i18nText('web.routes.calendar.page.svelte.b6a1472206')}
		tabindex="-1"
	>
		<div class="space-y-3 p-4">
			<!-- Title -->
			<input
				type="text"
				bind:value={formTitle}
				class="w-full border-b-2 bg-transparent pb-2 text-base font-medium outline-none"
				style="border-color: var(--color-accent); color: var(--color-text-primary);"
				placeholder={$i18nText('web.routes.calendar.page.svelte.247d473736')}
			/>

			<!-- All day toggle -->
			<div class="flex items-center gap-3">
				<svg
					class="h-4 w-4 shrink-0"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
					style="color: var(--color-text-tertiary);"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOCK} />
				</svg>
				<span class="text-sm" style="color: var(--color-text-secondary);"
					>{$i18nText('web.routes.calendar.page.svelte.d55c1ec22c')}</span
				>
				<button
					onclick={() => (formAllDay = !formAllDay)}
					class="relative h-5 w-9 cursor-pointer rounded-full transition-colors"
					style="background-color: {formAllDay
						? 'var(--color-accent)'
						: 'var(--color-bg-tertiary)'};"
					role="switch"
					aria-checked={formAllDay}
					aria-label={$i18nText('web.routes.calendar.page.svelte.170ac4a352')}
				>
					<span
						class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform"
						style="background-color: var(--color-bg-primary); transform: translateX({formAllDay
							? '16px'
							: '0'});"
					></span>
				</button>
			</div>

			<!-- Date/time -->
			<div class="flex flex-wrap items-center gap-2 pl-7">
				<input
					type="date"
					bind:value={formDate}
					class="rounded border bg-transparent px-2 py-1 text-sm"
					style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
				/>
				{#if !formAllDay}
					<input
						type="time"
						value={formStartTime}
						oninput={(event) => changeStartTime(event.currentTarget.value)}
						class="rounded border bg-transparent px-2 py-1 text-sm"
						style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
					/>
					<span class="text-xs" style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.calendar.page.svelte.1d9b7cf196')}</span
					>
					<input
						type="time"
						bind:value={formEndTime}
						class="rounded border bg-transparent px-2 py-1 text-sm"
						style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
					/>
					{#if formDate && formEndTime && formStartTime && formatDateKey(eventEnd(formDate, formStartTime, formEndTime)) !== formDate}
						<span class="text-xs" style="color: var(--color-text-secondary);"
							>{$i18nText('web.routes.calendar.page.svelte.2c879dc376')}</span
						>
					{/if}
				{/if}
			</div>

			<!-- Location -->
			<div class="flex items-center gap-3">
				<svg
					class="h-4 w-4 shrink-0"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
					style="color: var(--color-text-tertiary);"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MAP_PIN} />
				</svg>
				<input
					type="text"
					bind:value={formLocation}
					class="flex-1 border-b bg-transparent pb-1 text-sm outline-none"
					style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
					placeholder={$i18nText('web.routes.calendar.page.svelte.a0bf0bfeea')}
				/>
			</div>

			<!-- Notes -->
			<div class="flex items-center gap-3">
				<svg
					class="h-4 w-4 shrink-0"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
					style="color: var(--color-text-tertiary);"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_ALIGN_LEFT} />
				</svg>
				<input
					type="text"
					bind:value={formDescription}
					class="flex-1 border-b bg-transparent pb-1 text-sm outline-none"
					style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
					placeholder={$i18nText('web.routes.calendar.page.svelte.fc5b871c72')}
				/>
			</div>
		</div>

		<!-- Footer -->
		<div
			class="flex items-center justify-between border-t px-4 py-3"
			style="border-color: var(--color-border-primary);"
		>
			<button
				onclick={openMoreOptions}
				class="cursor-pointer text-sm font-medium"
				style="color: var(--color-accent);"
			>
				{$i18nText('web.routes.calendar.page.svelte.de9b6771cf')}
			</button>
			<div class="flex items-center gap-2">
				<button
					onclick={closeQuickPopup}
					class="cursor-pointer rounded-md border px-3 py-1.5 text-sm"
					style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
				>
					{$i18nText('web.routes.calendar.page.svelte.549e8fd7fe')}
				</button>
				<button
					onclick={saveEvent}
					class="cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium"
					style="background-color: var(--color-accent); color: var(--color-text-inverse);"
					disabled={saving}
				>
					{saving ? $i18nText('context.58823645ec5d1551') : $i18nText('context.7e1845d2d30b403e')}
				</button>
			</div>
		</div>
	</div>
{/if}

<!-- Full modal (Outlook-style detailed editor with schedule panel) -->
{#if modalOpen}
	<!-- The overlay only catches clicks outside the modal; Escape closes it through the calendar 'escape' command. -->
	<div
		class="cal-event-overlay fixed inset-0 z-[60] flex items-center justify-center p-4"
		style="background-color: var(--color-bg-overlay);"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) closeModal();
		}}
	>
		<div
			class="cal-event-modal flex w-full flex-col rounded-xl border"
			style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-lg);"
			role="dialog"
			aria-modal="true"
			aria-label={$i18nText('web.routes.calendar.page.svelte.fbdb0bdabb')}
		>
			<!-- Title (full width) -->
			<div class="shrink-0 px-6 pt-6 pb-2">
				<input
					type="text"
					bind:value={formTitle}
					readonly={isAttendeeView}
					class="w-full border-b-2 bg-transparent pb-2 text-lg font-medium outline-none"
					style="border-color: {isAttendeeView
						? 'var(--color-border-primary)'
						: 'var(--color-accent)'}; color: var(--color-text-primary);"
					placeholder={$i18nText('web.routes.calendar.page.svelte.45a04cba0f')}
				/>
			</div>

			<!-- Someone else changed this event while it was open. Only shown when the user has
			     unsaved edits — an untouched form just follows the change. -->
			{#if remoteChange}
				<div
					class="mx-6 mb-2 flex shrink-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-sm"
					style="background-color: {remoteChange === 'deleted'
						? 'var(--color-danger-subtle)'
						: 'var(--color-accent-subtle)'}; color: {remoteChange === 'deleted'
						? 'var(--color-danger)'
						: 'var(--color-text-secondary)'};"
					role="status"
				>
					<span>
						{remoteChange === 'deleted'
							? $i18nText('web.routes.calendar.page.svelte.de8493460b')
							: $i18nText('web.routes.calendar.page.svelte.7f0652a1eb')}
					</span>
					{#if remoteChange === 'changed'}
						<button
							onclick={reloadEditingEvent}
							class="shrink-0 cursor-pointer rounded-md border px-2 py-1 text-xs font-medium"
							style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
						>
							{$i18nText('web.routes.calendar.page.svelte.a3e9fbb7a8')}
						</button>
					{/if}
				</div>
			{/if}

			<!-- Two-column body -->
			<div class="flex min-h-0 flex-1 max-md:flex-col">
				<!-- LEFT: Form column -->
				<div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
					<!-- Date / time row -->
					<div
						class="flex items-center gap-3"
						class:pointer-events-none={isAttendeeView}
						class:opacity-75={isAttendeeView}
					>
						<svg
							class="h-5 w-5 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							style="color: var(--color-text-tertiary);"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOCK} />
						</svg>
						<div class="flex flex-1 flex-wrap items-center gap-2">
							<input
								type="date"
								bind:value={formDate}
								readonly={isAttendeeView}
								class="rounded border bg-transparent px-2 py-1.5 text-sm"
								style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
							/>
							{#if !formAllDay}
								<span class="text-sm" style="color: var(--color-text-tertiary);"
									>{$i18nText('web.routes.calendar.page.svelte.977d1fe706')}</span
								>
								<input
									type="time"
									value={formStartTime}
									oninput={(event) => changeStartTime(event.currentTarget.value)}
									readonly={isAttendeeView}
									class="rounded border bg-transparent px-2 py-1.5 text-sm"
									style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
								/>
								<span class="text-sm" style="color: var(--color-text-tertiary);"
									>{$i18nText('web.routes.calendar.page.svelte.4ae0a5c1ae')}</span
								>
								<input
									type="time"
									bind:value={formEndTime}
									readonly={isAttendeeView}
									class="rounded border bg-transparent px-2 py-1.5 text-sm"
									style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
								/>
								{#if formDate && formEndTime && formStartTime && formatDateKey(eventEnd(formDate, formStartTime, formEndTime)) !== formDate}
									<span class="text-xs" style="color: var(--color-text-secondary);"
										>{$i18nText('web.routes.calendar.page.svelte.2c879dc376')}</span
									>
								{/if}
							{/if}
							{#if !isAttendeeView}
								<div class="ml-auto flex items-center gap-2">
									<span class="text-sm" style="color: var(--color-text-secondary);"
										>{$i18nText('web.routes.calendar.page.svelte.7b0151c01b')}</span
									>
									<button
										onclick={() => (formAllDay = !formAllDay)}
										class="relative h-5 w-9 cursor-pointer rounded-full transition-colors"
										style="background-color: {formAllDay
											? 'var(--color-accent)'
											: 'var(--color-bg-tertiary)'};"
										role="switch"
										aria-checked={formAllDay}
										aria-label={$i18nText('web.routes.calendar.page.svelte.226de12a99')}
									>
										<span
											class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-transform"
											style="background-color: var(--color-bg-primary); transform: translateX({formAllDay
												? '16px'
												: '0'});"
										></span>
									</button>
								</div>
							{/if}
						</div>
					</div>

					<!-- RSVP row (attendee view only) -->
					{#if isAttendeeView && editingEvent}
						{@const status = getCurrentUserStatus(editingEvent)}
						<div class="flex items-center gap-3">
							<svg
								class="h-5 w-5 shrink-0"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								style="color: var(--color-text-tertiary);"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MAIL} />
							</svg>
							<div class="flex flex-1 items-center gap-2">
								<span class="text-sm" style="color: var(--color-text-secondary);">
									{status === 'needs-action'
										? $i18nText('context.0f6f65580dff7dde')
										: status === 'accepted'
											? $i18nText('context.c6226a00e4d3c836')
											: status === 'tentative'
												? $i18nText('context.5598cf3d6616c635')
												: $i18nText('context.3ea219d29a2ddc9c')}
								</span>
								{#if status === 'needs-action'}
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'accepted')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-success); color: var(--color-success);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.19a3e08844')}</button
									>
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'tentative')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-accent); color: var(--color-accent);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.c78898f6c9')}</button
									>
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'declined')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-danger); color: var(--color-danger);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.f65b17a4fe')}</button
									>
								{:else if status === 'accepted'}
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'tentative')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-text-tertiary); color: var(--color-text-secondary);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.950efafbfb')}</button
									>
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'declined')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-danger); color: var(--color-danger);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.92075305cc')}</button
									>
								{:else if status === 'tentative'}
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'accepted')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-success); color: var(--color-success);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.ecea6e0858')}</button
									>
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'declined')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-danger); color: var(--color-danger);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.312157bb88')}</button
									>
								{:else}
									<button
										onclick={() => editingEvent && respondToInvitation(editingEvent, 'accepted')}
										class="cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium"
										style="border-color: var(--color-success); color: var(--color-success);"
										disabled={saving}
										>{$i18nText('web.routes.calendar.page.svelte.bb88c42375')}</button
									>
								{/if}
							</div>
						</div>
					{/if}

					<!-- Recurrence row -->
					<div
						class="flex items-start gap-3"
						class:pointer-events-none={isAttendeeView}
						class:opacity-75={isAttendeeView}
					>
						<svg
							class="mt-0.5 h-5 w-5 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							style="color: var(--color-text-tertiary);"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_REPEAT} />
						</svg>
						<div class="flex-1">
							<div class="relative">
								<button
									onclick={() => (recurrenceDropdownOpen = !recurrenceDropdownOpen)}
									class="flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm"
									style="border-color: var(--color-border-primary); color: var(--color-text-secondary); background-color: var(--color-bg-primary);"
								>
									{recurrenceLabel()}
									<svg
										class="h-3.5 w-3.5"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
										><path
											stroke-linecap="round"
											stroke-linejoin="round"
											d={ICON_CHEVRON_DOWN}
										/></svg
									>
								</button>
								{#if recurrenceDropdownOpen}
									{@const recurrenceOptions = (() => {
										const d = parseDateOnly(formDate);
										const dayName = new Intl.DateTimeFormat($languageLocale, {
											weekday: 'long'
										}).format(d);
										const dayNum = d.getDate();
										const monthName = new Intl.DateTimeFormat($languageLocale, {
											month: 'short'
										}).format(d);
										return [
											{ key: 'none', label: $i18nText('context.487f0560a91c0881') },
											{ key: 'daily', label: $i18nText('context.0f3da239c5050ae1') },
											{ key: 'weekdays', label: $i18nText('context.3bef5988def2ca43') },
											{
												key: 'weekly',
												label: $i18nText('dynamic.c8cba1296abb3ec9', { p0: String(dayName) })
											},
											{
												key: 'monthly',
												label: $i18nText('dynamic.4c0dae834d17c600', { p0: String(dayNum) })
											},
											{
												key: 'yearly',
												label: $i18nText('dynamic.bbe48d00b98c9851', {
													p0: String(monthName),
													p1: String(dayNum)
												})
											},
											{ key: 'custom', label: $i18nText('context.b0d1a3f91c15c834') }
										];
									})()}
									<div
										class="fixed inset-0 z-10"
										role="presentation"
										onclick={() => (recurrenceDropdownOpen = false)}
									></div>
									<div
										class="absolute left-0 top-full z-20 mt-1 min-w-[240px] overflow-hidden rounded-md border py-1"
										style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
									>
										{#each recurrenceOptions as item}
											<button
												onclick={() => selectRecurrencePreset(item.key as RecurrencePreset)}
												class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm"
												style="color: {formRecurrence === item.key
													? 'var(--color-accent)'
													: 'var(--color-text-secondary)'}; background-color: {formRecurrence ===
												item.key
													? 'var(--color-accent-subtle)'
													: 'transparent'};"
											>
												{item.label}
											</button>
										{/each}
									</div>
								{/if}
							</div>

							<!-- Custom recurrence sub-panel -->
							{#if customRecurrenceOpen}
								<div
									class="mt-3 space-y-3 rounded-lg border p-3"
									style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
								>
									<!-- Frequency + interval -->
									<div class="flex items-center gap-2">
										<span class="text-sm" style="color: var(--color-text-secondary);"
											>{$i18nText('web.routes.calendar.page.svelte.b557e7fedd')}</span
										>
										<input
											type="number"
											bind:value={formRecurrenceInterval}
											min="1"
											max="99"
											class="w-14 rounded border bg-transparent px-2 py-1 text-center text-sm"
											style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
										/>
										<Select
											bind:value={formRecurrenceFrequency}
											class="text-sm"
											options={[
												{
													value: 'daily',
													label:
														formRecurrenceInterval === 1
															? $i18nText('context.4914a777ebf40016')
															: $i18nText('context.edde57d75683cbd5')
												},
												{
													value: 'weekly',
													label:
														formRecurrenceInterval === 1
															? $i18nText('context.fa9616e8324e9b2e')
															: $i18nText('context.10b416a8144fd529')
												},
												{
													value: 'monthly',
													label:
														formRecurrenceInterval === 1
															? $i18nText('context.d140218e8d66c3d1')
															: $i18nText('context.5560b2f032157250')
												},
												{
													value: 'yearly',
													label:
														formRecurrenceInterval === 1
															? $i18nText('context.4be7a00ca3a5be90')
															: $i18nText('context.e146755b3e587347')
												}
											]}
										/>
									</div>

									<!-- Day-of-week toggles (only for weekly) -->
									{#if formRecurrenceFrequency === 'weekly'}
										<div class="flex items-center gap-1">
											{#each DAY_CODES as code, i}
												<button
													onclick={() => toggleByDay(code)}
													class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-xs font-medium transition-colors"
													style="background-color: {formRecurrenceByDay.includes(code)
														? 'var(--color-accent)'
														: 'var(--color-bg-tertiary)'}; color: {formRecurrenceByDay.includes(
														code
													)
														? 'var(--color-text-inverse)'
														: 'var(--color-text-secondary)'};"
												>
													{DAY_LABELS_SHORT[i]}
												</button>
											{/each}
										</div>
									{/if}

									<!-- End condition -->
									<div class="flex flex-wrap items-center gap-2">
										<span class="text-sm" style="color: var(--color-text-secondary);"
											>{$i18nText('web.routes.calendar.page.svelte.9050199912')}</span
										>
										<Select
											bind:value={formRecurrenceEndType}
											class="text-sm"
											options={[
												{
													value: 'never',
													label: $i18nText('web.routes.calendar.page.svelte.e6632c6220')
												},
												{
													value: 'count',
													label: $i18nText('web.routes.calendar.page.svelte.5c7cc68a59')
												},
												{
													value: 'until',
													label: $i18nText('web.routes.calendar.page.svelte.02abc57f87')
												}
											]}
										/>
										{#if formRecurrenceEndType === 'count'}
											<input
												type="number"
												bind:value={formRecurrenceCount}
												min="1"
												max="999"
												class="w-16 rounded border bg-transparent px-2 py-1 text-center text-sm"
												style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
											/>
											<span class="text-sm" style="color: var(--color-text-tertiary);"
												>{$i18nText('context.d37e9148bc8e775d')}</span
											>
										{/if}
										{#if formRecurrenceEndType === 'until'}
											<input
												type="date"
												bind:value={formRecurrenceUntil}
												class="rounded border bg-transparent px-2 py-1 text-sm"
												style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
											/>
										{/if}
									</div>
								</div>
							{/if}
						</div>
					</div>

					<!-- Attendees (organizer view only — attendee view shows invitees in right panel) -->
					{#if !isAttendeeView}
						<div class="flex items-start gap-3">
							<svg
								class="mt-2 h-5 w-5 shrink-0"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								style="color: var(--color-text-tertiary);"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_USER_PLUS} />
							</svg>
							<div class="flex-1">
								<AttendeeInput
									attendees={formAttendees}
									onchange={(updated) => (formAttendees = updated)}
									placeholder={$i18nText('web.routes.calendar.page.svelte.1f50b095b5')}
									from={formAllDay
										? combineDateTimeToISO(formDate, '00:00')
										: combineDateTimeToISO(formDate, formStartTime)}
									to={formAllDay ? combineDateTimeToISO(formDate, '23:59') : formEndISO()}
								/>
							</div>
						</div>
					{/if}

					<!-- Location -->
					<div class="flex items-center gap-3">
						<svg
							class="h-5 w-5 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							style="color: var(--color-text-tertiary);"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MAP_PIN} />
						</svg>
						<input
							type="text"
							bind:value={formLocation}
							readonly={isAttendeeView}
							class="flex-1 border-b bg-transparent pb-1.5 text-sm outline-none"
							style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
							placeholder={$i18nText('web.routes.calendar.page.svelte.93ac4344e5')}
						/>
					</div>

					<!-- Description -->
					<div class="flex items-start gap-3">
						<svg
							class="mt-1.5 h-5 w-5 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							style="color: var(--color-text-tertiary);"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_ALIGN_LEFT} />
						</svg>
						<textarea
							bind:value={formDescription}
							readonly={isAttendeeView}
							class="min-h-24 flex-1 border-b bg-transparent pb-1.5 text-sm outline-none"
							style="border-color: var(--color-border-primary); color: var(--color-text-primary); resize: {isAttendeeView
								? 'none'
								: 'vertical'};"
							placeholder={$i18nText('web.routes.calendar.page.svelte.3585553542')}
						></textarea>
					</div>
				</div>

				<!-- RIGHT panel (hidden on mobile) -->
				<div
					class="cal-schedule-panel hidden w-[300px] shrink-0 flex-col border-l md:flex"
					style="border-color: var(--color-border-primary);"
				>
					{#if editingEvent && eventHasParticipants(editingEvent)}
						<!-- Invitees panel -->
						{@const groups = groupInviteesByStatus(editingEvent)}
						<div
							class="shrink-0 border-b px-4 py-3"
							style="border-color: var(--color-border-primary);"
						>
							<h3 class="mb-2 text-sm font-semibold" style="color: var(--color-text-primary);">
								{$i18nText('web.routes.calendar.page.svelte.f3566b5995')}
							</h3>

							{#if groups.organiser.length > 0}
								<div class="mb-2">
									<div
										class="mb-1 text-[11px] font-medium uppercase tracking-wide"
										style="color: var(--color-text-tertiary);"
									>
										{$i18nText('web.routes.calendar.page.svelte.f181672c9f')}
									</div>
									{#each groups.organiser as person}
										<div class="flex items-center gap-2 py-0.5">
											<div
												class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
												style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
											>
												{person.name.charAt(0).toUpperCase()}
											</div>
											<div class="truncate text-xs" style="color: var(--color-text-primary);">
												{person.name}
											</div>
										</div>
									{/each}
								</div>
							{/if}

							{#if groups.accepted.length > 0}
								<div class="mb-2">
									<div
										class="mb-1 text-[11px] font-medium uppercase tracking-wide"
										style="color: var(--color-success);"
									>
										{$i18nText('dynamic.770f894eb75670cc', { p0: String(groups.accepted.length) })}
									</div>
									{#each groups.accepted as person}
										<div class="flex items-center gap-2 py-0.5">
											<div
												class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
												style="background-color: var(--color-success-subtle); color: var(--color-success);"
											>
												{person.name.charAt(0).toUpperCase()}
											</div>
											<div class="truncate text-xs" style="color: var(--color-text-primary);">
												{person.name}
											</div>
										</div>
									{/each}
								</div>
							{/if}

							{#if groups.tentative.length > 0}
								<div class="mb-2">
									<div
										class="mb-1 text-[11px] font-medium uppercase tracking-wide"
										style="color: var(--color-accent);"
									>
										{$i18nText('dynamic.567671ce02b6ecd7', { p0: String(groups.tentative.length) })}
									</div>
									{#each groups.tentative as person}
										<div class="flex items-center gap-2 py-0.5">
											<div
												class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
												style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
											>
												{person.name.charAt(0).toUpperCase()}
											</div>
											<div class="truncate text-xs" style="color: var(--color-text-primary);">
												{person.name}
											</div>
										</div>
									{/each}
								</div>
							{/if}

							{#if groups.needsAction.length > 0}
								<div class="mb-2">
									<div
										class="mb-1 text-[11px] font-medium uppercase tracking-wide"
										style="color: var(--color-text-tertiary);"
									>
										{$i18nText('dynamic.bc933df9f642c57d', {
											p0: String(groups.needsAction.length)
										})}
									</div>
									{#each groups.needsAction as person}
										<div class="flex items-center gap-2 py-0.5">
											<div
												class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
												style="background-color: var(--color-bg-tertiary); color: var(--color-text-secondary);"
											>
												{person.name.charAt(0).toUpperCase()}
											</div>
											<div class="truncate text-xs" style="color: var(--color-text-primary);">
												{person.name}
											</div>
										</div>
									{/each}
								</div>
							{/if}

							{#if groups.declined.length > 0}
								<div class="mb-2">
									<div
										class="mb-1 text-[11px] font-medium uppercase tracking-wide"
										style="color: var(--color-danger);"
									>
										{$i18nText('dynamic.8108c4023a52c144', { p0: String(groups.declined.length) })}
									</div>
									{#each groups.declined as person}
										<div class="flex items-center gap-2 py-0.5">
											<div
												class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
												style="background-color: var(--color-danger-subtle); color: var(--color-danger);"
											>
												{person.name.charAt(0).toUpperCase()}
											</div>
											<div class="truncate text-xs" style="color: var(--color-text-primary);">
												{person.name}
											</div>
										</div>
									{/each}
								</div>
							{/if}
						</div>
					{/if}

					<!-- Schedule header with date nav -->
					<div
						class="flex shrink-0 items-center justify-between border-b px-3 py-2"
						style="border-color: var(--color-border-primary);"
					>
						<button
							onclick={() => moveScheduleDay(-1)}
							class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
							style="color: var(--color-text-tertiary);"
							title={$i18nText('web.routes.calendar.page.svelte.446bde9bc6')}
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} /></svg
							>
						</button>
						<span class="text-xs font-medium" style="color: var(--color-text-secondary);"
							>{scheduleFormDateLabel()}</span
						>
						<button
							onclick={() => moveScheduleDay(1)}
							class="flex h-7 w-7 cursor-pointer items-center justify-center rounded"
							style="color: var(--color-text-tertiary);"
							title={$i18nText('web.routes.calendar.page.svelte.42c657e25a')}
						>
							<svg
								class="h-3.5 w-3.5"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} /></svg
							>
						</button>
					</div>

					<!-- Schedule timeline. Dragging is a pointer shortcut; the start and end time fields are the keyboard path. -->
					<div
						bind:this={scheduleGridRef}
						role="presentation"
						class="flex flex-1 overflow-y-auto"
						onpointermove={handleSchedulePointerMove}
						onpointerup={handleSchedulePointerUp}
						style="cursor: {draggingHandle === 'move'
							? 'grabbing'
							: draggingHandle
								? 'ns-resize'
								: 'default'};"
					>
						<!-- Hour labels -->
						<div class="w-12 shrink-0">
							{#each MODAL_HOURS as hour}
								<div
									class="flex items-start justify-end pr-1.5 text-[9px]"
									style="height: {MODAL_HOUR_HEIGHT}px; color: var(--color-text-tertiary);"
								>
									<span class="-mt-1.5">{formatHourLabel(hour, $languageLocale)}</span>
								</div>
							{/each}
						</div>

						<!-- Timeline column -->
						<div
							class="relative flex-1 border-l"
							style="height: {24 *
								MODAL_HOUR_HEIGHT}px; border-color: var(--color-border-secondary);"
						>
							<!-- Hour lines -->
							{#each MODAL_HOURS as hour}
								<div
									class="absolute left-0 right-0 border-t"
									style="top: {hour *
										MODAL_HOUR_HEIGHT}px; border-color: var(--color-border-secondary);"
								></div>
							{/each}

							<!-- Existing events (gray) -->
							{#each scheduleDayEvents.filter((e) => e.id !== editingEventId) as event}
								<div
									class="absolute left-1 right-1 overflow-hidden rounded px-1.5 py-0.5"
									style="top: {scheduleEventTopPx(event.start)}px; height: {scheduleEventHeightPx(
										event.duration
									)}px; background-color: var(--color-bg-tertiary); border-left: 2px solid var(--color-text-tertiary);"
								>
									<div
										class="truncate text-[10px] font-medium"
										style="color: var(--color-text-secondary);"
									>
										{event.title || $i18nText('web.routes.calendar.page.svelte.236a3f3896')}
									</div>
									<div class="truncate text-[9px]" style="color: var(--color-text-tertiary);">
										{formatEventTime(event.start, $languageLocale)}
									</div>
								</div>
							{/each}

							<!-- New/edited event block (accent color, drag to move) -->
							{#if !formAllDay}
								<div
									role="presentation"
									class="schedule-new-event absolute left-1 right-1 overflow-hidden rounded px-1.5 py-0.5"
									style="top: {formEventTopPx()}px; height: {formEventHeightPx()}px; background-color: var(--color-accent-subtle); border-left: 3px solid var(--color-accent); z-index: 5; cursor: {draggingHandle ===
									'move'
										? 'grabbing'
										: 'grab'};"
									onpointerdown={handleScheduleMoveDown}
								>
									<!-- Top drag handle -->
									<div
										class="schedule-drag-handle absolute -top-1 left-1/2 z-10 -translate-x-1/2 cursor-ns-resize"
										onpointerdown={(e) => handleSchedulePointerDown(e, 'start')}
										role="slider"
										aria-label={$i18nText('web.routes.calendar.page.svelte.ebfc912e01')}
										tabindex="0"
										aria-valuemin={0}
										aria-valuemax={1439}
										aria-valuenow={timeStrToMinutes(formStartTime)}
										aria-valuetext={formStartTime}
									>
										<div
											class="h-2.5 w-2.5 rounded-full border-2"
											style="border-color: var(--color-accent); background-color: var(--color-bg-elevated);"
										></div>
									</div>

									<div class="truncate text-[10px] font-medium" style="color: var(--color-accent);">
										{formTitle || $i18nText('web.routes.calendar.page.svelte.ded2253fe9')}
									</div>
									<div class="text-[9px]" style="color: var(--color-accent); opacity: 0.7;">
										{formStartTime}–{formEndTime} ({formEventDurationLabel()})
									</div>

									<!-- Bottom drag handle -->
									<div
										class="schedule-drag-handle absolute -bottom-1 left-1/2 z-10 -translate-x-1/2 cursor-ns-resize"
										onpointerdown={(e) => handleSchedulePointerDown(e, 'end')}
										role="slider"
										aria-label={$i18nText('web.routes.calendar.page.svelte.3a130b7340')}
										tabindex="0"
										aria-valuemin={0}
										aria-valuemax={1439}
										aria-valuenow={timeStrToMinutes(formEndTime)}
										aria-valuetext={formEndTime}
									>
										<div
											class="h-2.5 w-2.5 rounded-full border-2"
											style="border-color: var(--color-accent); background-color: var(--color-bg-elevated);"
										></div>
									</div>
								</div>
							{/if}

							<!-- Current time indicator -->
							{#if formDate === formatDateKey(new Date())}
								<div
									class="pointer-events-none absolute left-0 right-0 z-10"
									style="top: {nowMinutes * (MODAL_HOUR_HEIGHT / 60)}px;"
								>
									<div class="flex items-center">
										<div
											class="h-2 w-2 -ml-1 rounded-full"
											style="background-color: var(--color-danger);"
										></div>
										<div
											class="h-[1.5px] flex-1"
											style="background-color: var(--color-danger);"
										></div>
									</div>
								</div>
							{/if}
						</div>
					</div>
				</div>
			</div>

			<!-- Recurrence scope choice popup -->
			{#if recurrenceChoiceAction}
				<div
					class="flex items-center justify-end gap-3 border-t px-6 py-3"
					style="flex-shrink: 0; border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
				>
					<span class="text-sm" style="color: var(--color-text-secondary);">
						{recurrenceChoiceAction === 'delete'
							? $i18nText('context.20af57b219083082')
							: $i18nText('context.b51a4a125b0b73f5')}:
					</span>
					<button
						onclick={() => handleRecurrenceChoice('this')}
						class="cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium"
						style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
						disabled={saving}
					>
						{$i18nText('web.routes.calendar.page.svelte.4968e6f679')}
					</button>
					<button
						onclick={() => handleRecurrenceChoice('all')}
						class="cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium"
						style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
						disabled={saving}
					>
						{$i18nText('web.routes.calendar.page.svelte.5affbf8cf9')}
					</button>
					<button
						onclick={() => (recurrenceChoiceAction = null)}
						class="cursor-pointer rounded-md px-3 py-1.5 text-sm"
						style="color: var(--color-text-tertiary);"
					>
						{$i18nText('web.routes.calendar.page.svelte.2e54e21e67')}
					</button>
				</div>
			{/if}

			<!-- Footer -->
			<div
				class="flex items-center justify-between border-t px-6 py-3"
				style="flex-shrink: 0; border-color: var(--color-border-primary); {recurrenceChoiceAction
					? 'display:none;'
					: ''}"
			>
				<div>
					{#if editingEventId && !isAttendeeView}
						{#if hasAttendees}
							<button
								onclick={cancelEvent}
								class="cursor-pointer rounded-md px-3 py-1.5 text-sm"
								style="background-color: var(--color-danger-subtle); color: var(--color-danger);"
								disabled={saving || remoteChange === 'deleted'}
							>
								{$i18nText('web.routes.calendar.page.svelte.d05daab721')}
							</button>
						{:else}
							<button
								onclick={removeEvent}
								class="cursor-pointer rounded-md px-3 py-1.5 text-sm"
								style="background-color: var(--color-danger-subtle); color: var(--color-danger);"
								disabled={saving || remoteChange === 'deleted'}
							>
								{$i18nText('web.routes.calendar.page.svelte.d0655f22b0')}
							</button>
						{/if}
					{/if}
				</div>
				<div class="flex items-center gap-2">
					<button
						onclick={closeModal}
						class="cursor-pointer rounded-md border px-4 py-1.5 text-sm"
						style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
						disabled={saving}
					>
						{isAttendeeView
							? $i18nText('context.62edbe4062385ef6')
							: editingEventId
								? $i18nText('context.52b704b9bde60676')
								: $i18nText('context.c448ffe459a70730')}
					</button>
					{#if !isAttendeeView}
						<button
							onclick={saveEvent}
							class="cursor-pointer rounded-md px-4 py-1.5 text-sm font-medium"
							style="background-color: var(--color-accent); color: var(--color-text-inverse);"
							disabled={saving || remoteChange === 'deleted'}
						>
							{saving
								? $i18nText('context.58823645ec5d1551')
								: $i18nText('context.7e1845d2d30b403e')}
						</button>
					{/if}
				</div>
			</div>
		</div>
	</div>
{/if}

{#if confirmDeleteEvent}
	<ConfirmDialog
		title={$i18nText('web.routes.calendar.page.svelte.d5f455ae06')}
		onconfirm={() => void doDeleteAll()}
		oncancel={() => (confirmDeleteEvent = false)}
		bind:open={confirmDeleteEvent}
	/>
{/if}

<style>
	.day-cell:hover {
		background-color: var(--color-bg-secondary) !important;
	}
	.event-pill {
		display: flex;
		align-items: center;
		gap: 2px;
		max-width: 100%;
	}
	.event-pill .truncate {
		display: inline-block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.view-dropdown button:hover {
		background-color: var(--color-bg-tertiary);
	}
	.schedule-drag-handle:hover div,
	.schedule-drag-handle:active div {
		transform: scale(1.3);
		background-color: var(--color-accent) !important;
	}
	.schedule-new-event {
		transition:
			top 0.05s ease-out,
			height 0.05s ease-out;
	}

	.cal-event-modal {
		max-width: 64rem;
		max-height: calc(100vh - 2rem);
		overflow: hidden;
	}

	/* ── Mobile overrides ── */
	@media (max-width: 768px) {
		/* Quick popup → bottom-sheet-like */
		.cal-quick-popup {
			left: 0 !important;
			right: 0 !important;
			bottom: 0 !important;
			top: auto !important;
			width: 100% !important;
			max-width: 100% !important;
			border-radius: var(--mobile-bottom-sheet-radius, 16px) var(--mobile-bottom-sheet-radius, 16px)
				0 0;
			animation: calSlideUp 250ms cubic-bezier(0.32, 0.72, 0, 1);
		}

		.cal-event-overlay {
			padding: 0;
			align-items: flex-end;
		}

		.cal-event-modal {
			max-width: 100%;
			max-height: calc(100dvh - 56px);
			overflow-y: auto;
			border-radius: 16px 16px 0 0;
		}

		/* Hide schedule panel (right column) on mobile */
		.cal-schedule-panel {
			display: none !important;
		}

		/* Touch-friendly nav buttons */
		.day-cell {
			min-height: var(--mobile-touch-target);
		}
	}

	@keyframes calSlideUp {
		from {
			transform: translateY(100%);
		}
		to {
			transform: translateY(0);
		}
	}
</style>
