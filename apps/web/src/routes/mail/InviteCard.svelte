<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	/**
	 * The invitation in a mail, as a card above the body: what, when, where, who, and the user's
	 * answer. Answering adds the event to the user's own calendar (unless it is there already),
	 * saves the answer, and lets the server send faral's reply to an organizer outside faral.
	 * See docs/designs/mail-invites.md.
	 */
	import { onMount } from 'svelte';
	import {
		deleteCalendarEvent,
		findCalendarEventByUID,
		respondToCalendarEvent,
		type InvitationAnswer
	} from '$lib/api/calendar.js';
	import type { CalendarEvent } from '$lib/api/types.js';
	import {
		findMe,
		inviteEnd,
		inviteState,
		parseInvite,
		rruleToRecurrence,
		zonedTimeToDate,
		type InvitePerson,
		type ParsedInvite
	} from '$lib/calendar/invite.js';
	import { addInviteToCalendar, applyInviteUpdate } from '$lib/calendar/invite-actions.js';
	import { toast } from '$lib/stores/toast.svelte.js';

	let {
		load,
		myEmails,
		mailboxId = null
	}: {
		/** Reads the text of the mail's text/calendar part. */
		load: () => Promise<string>;
		/** Every address the user may answer as in the mailbox in view. */
		myEmails: string[];
		/** The mailbox in view when it is not the user's primary one. */
		mailboxId?: string | null;
	} = $props();

	let invite = $state<ParsedInvite | null>(null);
	let me = $state<InvitePerson | null>(null);
	let existing = $state<CalendarEvent | null>(null);
	let loaded = $state(false);
	let lookupFailed = $state(false);
	let busy = $state<InvitationAnswer | 'remove' | null>(null);
	let error = $state('');
	/** Set after a decline removed the event, so the card says so instead of offering to add it. */
	let declined = $state(false);

	const uid = $props.id();
	const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

	onMount(async () => {
		try {
			const parsed = parseInvite(await load());
			if (!parsed || (parsed.method !== 'REQUEST' && parsed.method !== 'CANCEL')) return;
			const mine = findMe(parsed, myEmails);
			if (!mine) return;
			invite = parsed;
			me = mine;
			try {
				existing = await findCalendarEventByUID(parsed.uid);
			} catch {
				lookupFailed = true;
			}
		} catch {
			// An unreadable calendar part shows no card; the attachment stays downloadable.
		} finally {
			loaded = true;
		}
	});

	let card = $derived(invite && me ? inviteState(invite, existing, me.email) : null);
	let answer = $derived(
		card && (card.kind === 'added' || card.kind === 'updated')
			? card.status
			: declined
				? 'declined'
				: null
	);

	let startAt = $derived(invite ? zonedTimeToDate(invite.start, invite.timeZone) : null);
	let endAt = $derived(invite ? inviteEnd(invite) : null);

	let monthLabel = $derived(
		startAt ? startAt.toLocaleDateString($languageLocale, { month: 'short' }) : ''
	);
	let dayLabel = $derived(startAt ? String(startAt.getDate()) : '');
	let weekdayLabel = $derived(
		startAt ? startAt.toLocaleDateString($languageLocale, { weekday: 'short' }) : ''
	);

	let whenLabel = $derived.by(() => {
		if (!invite || !startAt || !endAt) return '';
		const date = startAt.toLocaleDateString($languageLocale, {
			weekday: 'long',
			day: 'numeric',
			month: 'long',
			year: 'numeric'
		});
		if (invite.allDay) {
			const days = Math.round((endAt.getTime() - startAt.getTime()) / 86400000);
			return days > 1
				? $i18nText('dynamic.0697dc34d04da853', { p0: String(date), p1: String(days) })
				: $i18nText('dynamic.c33c8808636c68cf', { p0: String(date) });
		}
		const time = (d: Date) =>
			d.toLocaleTimeString($languageLocale, { hour: '2-digit', minute: '2-digit' });
		return `${date} · ${time(startAt)} – ${time(endAt)}`;
	});

	/** The organizer's own wall-clock time, when it differs from the viewer's zone. */
	let organizerZoneLabel = $derived.by(() => {
		if (!invite || invite.allDay || !invite.timeZone || invite.timeZone === viewerZone || !startAt)
			return '';
		const at = (d: Date) =>
			d.toLocaleTimeString($languageLocale, {
				hour: '2-digit',
				minute: '2-digit',
				timeZone: invite!.timeZone
			});
		if (
			at(startAt) ===
			startAt.toLocaleTimeString($languageLocale, { hour: '2-digit', minute: '2-digit' })
		)
			return '';
		return $i18nText('dynamic.6591eba9f8c0ee8d', {
			p0: String(at(startAt)),
			p1: String(at(endAt!)),
			p2: String(invite.timeZone.replace(/_/g, ' '))
		});
	});

	let repeats = $derived(!!invite?.rrule);
	let repeatUnsupported = $derived(!!invite?.rrule && !rruleToRecurrence(invite.rrule));
	let locationIsLink = $derived(!!invite?.location && /^https?:\/\/\S+$/i.test(invite.location));
	let otherGuests = $derived(
		invite
			? invite.attendees.filter(
					(a) => a.email !== me?.email && a.email !== invite?.organizer?.email
				)
			: []
	);
	let organizerLabel = $derived(
		invite?.organizer ? invite.organizer.name || invite.organizer.email : ''
	);

	const ANSWERS: { status: InvitationAnswer; label: string; icon: string }[] = $derived([
		{
			status: 'accepted',
			label: $i18nText('web.routes.mail.InviteCard.svelte.3295da8a1c'),
			icon: 'M5 13l4 4L19 7'
		},
		{
			status: 'tentative',
			label: $i18nText('web.routes.mail.InviteCard.svelte.ef2de44256'),
			icon: 'M8.2 9a3.8 3.8 0 117.3 1.4c-.6 1.4-2.1 1.9-2.9 2.8-.4.4-.6.9-.6 1.6M12 18h.01'
		},
		{
			status: 'declined',
			label: $i18nText('web.routes.mail.InviteCard.svelte.6f966d06c5'),
			icon: 'M6 6l12 12M18 6L6 18'
		}
	]);

	const STATUS_TEXT: Record<string, string> = $derived({
		accepted: $i18nText('web.routes.mail.InviteCard.svelte.fac1ab6d1b'),
		tentative: $i18nText('web.routes.mail.InviteCard.svelte.73f18fcc62'),
		declined: $i18nText('web.routes.mail.InviteCard.svelte.791ea6c4fc'),
		'needs-action': $i18nText('web.routes.mail.InviteCard.svelte.bf1cd3b227')
	});

	async function respond(status: InvitationAnswer) {
		if (!invite || !me || busy) return;
		busy = status;
		error = '';
		try {
			let id = existing?.id;
			if (!id) {
				id = await addInviteToCalendar(invite, me);
			} else if (card?.kind === 'updated') {
				await applyInviteUpdate(invite, existing!, myEmails);
			}
			const result = await respondToCalendarEvent(id, status, mailboxId);
			if (status === 'declined' && result.removed !== false) {
				existing = null;
				declined = true;
			} else {
				declined = false;
				existing = await findCalendarEventByUID(invite.uid);
			}
			const organizer = organizerLabel || $i18nText('web.routes.mail.InviteCard.svelte.71a08b89ba');
			toast.success(
				result.replySent
					? $i18nText('dynamic.5747504485e81f45', {
							p0: String(STATUS_TEXT[status]),
							p1: String(organizer)
						})
					: $i18nText('dynamic.05af8e5fb42f76b4', { p0: String(STATUS_TEXT[status]) })
			);
		} catch (err) {
			error =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.mail.InviteCard.svelte.30e7498190');
			try {
				existing = await findCalendarEventByUID(invite.uid);
			} catch {
				// Keep what the card showed.
			}
		} finally {
			busy = null;
		}
	}

	async function removeCancelled() {
		if (!existing || busy) return;
		busy = 'remove';
		error = '';
		try {
			await deleteCalendarEvent(existing.id);
			existing = null;
			toast.success($i18nText('web.routes.mail.InviteCard.svelte.6b57533c18'));
		} catch (err) {
			error =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.mail.InviteCard.svelte.bd930ff484');
		} finally {
			busy = null;
		}
	}
</script>

{#if loaded && invite && me && card}
	<section
		class="invite-card mb-4 overflow-hidden rounded-xl border"
		style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
		aria-label={$i18nText('web.routes.mail.InviteCard.svelte.df6ebde12c')}
	>
		<div class="flex gap-4 p-4">
			<!-- Date tile -->
			<div
				class="flex h-16 w-14 shrink-0 flex-col items-center overflow-hidden rounded-lg border text-center"
				style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
				aria-hidden="true"
			>
				<div
					class="w-full py-0.5 text-[10px] font-semibold uppercase tracking-wide"
					style="background-color: {card.kind === 'cancelled'
						? 'var(--color-danger)'
						: 'var(--color-accent)'}; color: #fff;"
				>
					{monthLabel}
				</div>
				<div class="flex flex-1 flex-col items-center justify-center leading-none">
					<span class="text-xl font-semibold" style="color: var(--color-text-primary);"
						>{dayLabel}</span
					>
					<span class="mt-0.5 text-[10px]" style="color: var(--color-text-tertiary);"
						>{weekdayLabel}</span
					>
				</div>
			</div>

			<div class="min-w-0 flex-1">
				<div class="flex flex-wrap items-center gap-2">
					{#if card.kind === 'cancelled'}
						<span
							class="chip"
							style="background-color: var(--color-danger-subtle); color: var(--color-danger);"
							>{$i18nText('web.routes.mail.InviteCard.svelte.2015d8f482')}</span
						>
					{:else if card.kind === 'updated'}
						<span
							class="chip"
							style="background-color: var(--color-warning-subtle); color: var(--color-warning);"
							>{$i18nText('web.routes.mail.InviteCard.svelte.b0a1fa2741')}</span
						>
					{:else if card.kind === 'added'}
						<span
							class="chip"
							style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
							>{$i18nText('web.routes.mail.InviteCard.svelte.ad829972b8')}</span
						>
						{#if invite.sequence > 0}
							<!-- A later version, already applied (by the background processor or an earlier click). -->
							<span
								class="chip"
								style="background-color: var(--color-warning-subtle); color: var(--color-warning);"
								>{$i18nText('web.routes.mail.InviteCard.svelte.d0cc0a5eee')}</span
							>
						{/if}
					{:else}
						<span
							class="chip"
							style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
							>{$i18nText('web.routes.mail.InviteCard.svelte.c3a8acf705')}</span
						>
					{/if}
					{#if answer}
						<span class="text-xs" style="color: var(--color-text-secondary);"
							>{STATUS_TEXT[answer] ?? ''}</span
						>
					{/if}
				</div>

				<h3
					class="mt-1.5 text-[15px] font-semibold leading-snug"
					style="color: var(--color-text-primary); {card.kind === 'cancelled'
						? 'text-decoration: line-through;'
						: ''}"
				>
					{invite.title || $i18nText('web.routes.mail.InviteCard.svelte.c9d7b07d1b')}
				</h3>

				<dl class="mt-1.5 space-y-1 text-[13px]" style="color: var(--color-text-secondary);">
					<div class="flex items-start gap-2">
						<dt class="sr-only">{$i18nText('web.routes.mail.InviteCard.svelte.ecd3cd3718')}</dt>
						<svg
							class="mt-0.5 h-3.5 w-3.5 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							aria-hidden="true"
						>
							<circle cx="12" cy="12" r="9" /><path stroke-linecap="round" d="M12 7v5l3 2" />
						</svg>
						<dd>
							{whenLabel}
							{#if repeats}<span style="color: var(--color-text-tertiary);">
									· {$i18nText('calendar.repeats')}</span
								>{/if}
							{#if organizerZoneLabel}
								<span class="block text-xs" style="color: var(--color-text-tertiary);"
									>{organizerZoneLabel}</span
								>
							{/if}
							{#if invite.unknownZone}
								<span class="block text-xs" style="color: var(--color-warning);"
									>{$i18nText('web.routes.mail.InviteCard.svelte.f0e2a56d2c')}</span
								>
							{/if}
						</dd>
					</div>
					{#if invite.location}
						<div class="flex items-start gap-2">
							<dt class="sr-only">{$i18nText('web.routes.mail.InviteCard.svelte.6471ce7cea')}</dt>
							<svg
								class="mt-0.5 h-3.5 w-3.5 shrink-0"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								aria-hidden="true"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M12 21s-7-6.2-7-11.5a7 7 0 1114 0C19 14.8 12 21 12 21z"
								/><circle cx="12" cy="9.5" r="2.5" />
							</svg>
							<dd class="min-w-0 break-words">
								{#if locationIsLink}
									<a
										href={invite.location}
										target="_blank"
										rel="noopener noreferrer"
										class="underline"
										style="color: var(--color-accent);">{invite.location}</a
									>
								{:else}
									{invite.location}
								{/if}
							</dd>
						</div>
					{/if}
					{#if organizerLabel}
						<div class="flex items-start gap-2">
							<dt class="sr-only">{$i18nText('web.routes.mail.InviteCard.svelte.ae8ae39d22')}</dt>
							<svg
								class="mt-0.5 h-3.5 w-3.5 shrink-0"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
								aria-hidden="true"
							>
								<circle cx="9" cy="8" r="3.5" /><path
									stroke-linecap="round"
									d="M2.5 20a6.5 6.5 0 0113 0M16 4.5a3.5 3.5 0 010 7M21.5 20a6.5 6.5 0 00-4-6"
								/>
							</svg>
							<dd class="min-w-0">
								<span title={invite.organizer?.email}>{organizerLabel}</span>
								<span style="color: var(--color-text-tertiary);">
									{$i18nText(
										'web.routes.mail.InviteCard.svelte.743b289aec'
									)}{#if otherGuests.length > 0}, {otherGuests.length === 1
											? otherGuests[0].name || otherGuests[0].email
											: $i18nText('dynamic.c2f409d777b29332', {
													p0: String(otherGuests.length)
												})}{/if}
								</span>
							</dd>
						</div>
					{/if}
				</dl>
			</div>
		</div>

		<div
			class="flex flex-wrap items-center gap-2 border-t px-4 py-3"
			style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
		>
			{#if card.kind === 'cancelled'}
				<span class="text-xs" style="color: var(--color-text-secondary);">
					{card.inCalendar
						? $i18nText('context.25cbd830c826fe04')
						: $i18nText('context.f7a5ecb417ab3887')}
				</span>
				{#if card.inCalendar}
					<button class="action ml-auto" onclick={removeCancelled} disabled={busy !== null}>
						{busy === 'remove'
							? $i18nText('context.b1a508bd188dbdad')
							: $i18nText('context.2895609a06df8441')}
					</button>
				{/if}
			{:else}
				<span
					class="mr-1 text-xs font-medium"
					style="color: var(--color-text-secondary);"
					id="{uid}-answer"
				>
					{card.kind === 'new' && !declined
						? $i18nText('context.b5012711768f97ac')
						: $i18nText('context.bb37f9358c8996b2')}
				</span>
				<div class="flex gap-1.5" role="group" aria-labelledby="{uid}-answer">
					{#each ANSWERS as option (option.status)}
						{@const selected = answer === option.status}
						<button
							class="answer"
							class:selected
							class:decline={option.status === 'declined'}
							aria-pressed={selected}
							disabled={busy !== null}
							onclick={() => respond(option.status)}
						>
							{#if busy === option.status}
								<span class="spinner" aria-hidden="true"></span>
							{:else}
								<svg
									class="h-3.5 w-3.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2.2"
									viewBox="0 0 24 24"
									aria-hidden="true"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={option.icon} />
								</svg>
							{/if}
							{option.label}
						</button>
					{/each}
				</div>
				{#if existing}
					<a
						href="/calendar"
						class="ml-auto text-xs underline-offset-2 hover:underline"
						style="color: var(--color-text-secondary);"
						>{$i18nText('web.routes.mail.InviteCard.svelte.959c577b9b')}</a
					>
				{/if}
			{/if}
		</div>

		{#if card.kind === 'new' && !declined && !lookupFailed}
			<p
				class="px-4 pb-3 text-xs"
				style="background-color: var(--color-bg-primary); color: var(--color-text-tertiary);"
			>
				{organizerLabel
					? $i18nText('invite.answer.organizer', { p0: String(organizerLabel) })
					: $i18nText('invite.answer.noOrganizer')}{#if repeatUnsupported}
					{$i18nText('context.111b8cb3e48669e6')}{/if}
			</p>
		{/if}
		{#if lookupFailed}
			<p
				class="px-4 pb-3 text-xs"
				style="background-color: var(--color-bg-primary); color: var(--color-warning);"
			>
				{$i18nText('web.routes.mail.InviteCard.svelte.4f8e705169')}
			</p>
		{/if}
		{#if error}
			<p
				class="px-4 pb-3 text-xs"
				role="alert"
				style="background-color: var(--color-bg-primary); color: var(--color-danger);"
			>
				{error}
			</p>
		{/if}
	</section>
{/if}

<style>
	.chip {
		display: inline-flex;
		align-items: center;
		border-radius: 9999px;
		padding: 1px 8px;
		font-size: 11px;
		font-weight: 600;
	}
	.answer,
	.action {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		border-radius: 8px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-secondary);
		color: var(--color-text-primary);
		padding: 5px 12px;
		font-size: 13px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color var(--transition-fast, 120ms),
			border-color var(--transition-fast, 120ms),
			color var(--transition-fast, 120ms);
	}
	.answer:hover:not(:disabled),
	.action:hover:not(:disabled) {
		border-color: var(--color-accent);
	}
	.answer.selected {
		background-color: var(--color-accent);
		border-color: var(--color-accent);
		color: #fff;
	}
	.answer.decline.selected {
		background-color: var(--color-danger);
		border-color: var(--color-danger);
	}
	.answer:focus-visible,
	.action:focus-visible {
		outline: 2px solid var(--color-border-focus);
		outline-offset: 2px;
	}
	.answer:disabled,
	.action:disabled {
		cursor: default;
		opacity: 0.6;
	}
	.spinner {
		width: 12px;
		height: 12px;
		border-radius: 9999px;
		border: 2px solid currentColor;
		border-top-color: transparent;
		animation: spin 0.8s linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
