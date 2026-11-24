<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { calendar } from '$lib/stores/calendar.svelte.js';

	/** The user's own calendars — everything not backed by a shared resource. */
	function ownCalendars() {
		return calendar.calendars.filter((c) => !c.resourceId);
	}

	/** Calendars reached through a shared-resource grant. */
	function sharedCalendars() {
		return calendar.calendars.filter((c) => c.resourceId);
	}
	import { ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT, ICON_PLUS } from '$lib/icons.js';

	const WEEKDAY_LABELS = $derived(
		Array.from({ length: 7 }, (_, i) =>
			new Intl.DateTimeFormat($languageLocale, { weekday: 'narrow' }).format(
				new Date(2023, 0, 1 + i)
			)
		)
	);

	let miniDate = $state(parseMiniDate(calendar.selectedDate));

	$effect(() => {
		const sel = calendar.selectedDate;
		const parsed = parseMiniDate(sel);
		if (
			miniDate.getFullYear() !== parsed.getFullYear() ||
			miniDate.getMonth() !== parsed.getMonth()
		) {
			miniDate = parsed;
		}
	});

	function parseMiniDate(dateISO: string): Date {
		const d = new Date(`${dateISO}T12:00:00`);
		if (Number.isNaN(d.getTime())) return new Date();
		return d;
	}

	function formatMiniMonth(): string {
		return miniDate.toLocaleDateString($languageLocale, { month: 'long', year: 'numeric' });
	}

	function moveMiniMonth(delta: number) {
		miniDate = new Date(miniDate.getFullYear(), miniDate.getMonth() + delta, 1, 12);
	}

	function todayKey(): string {
		return new Date().toISOString().slice(0, 10);
	}

	function formatDateKey(d: Date): string {
		const year = d.getFullYear();
		const month = String(d.getMonth() + 1).padStart(2, '0');
		const day = String(d.getDate()).padStart(2, '0');
		return `${year}-${month}-${day}`;
	}

	type MiniDayCell = {
		key: string;
		label: number;
		inMonth: boolean;
		today: boolean;
		selected: boolean;
	};

	function miniCells(): MiniDayCell[] {
		const year = miniDate.getFullYear();
		const month = miniDate.getMonth();
		const first = new Date(year, month, 1);
		const offset = first.getDay();
		const gridStart = new Date(year, month, 1 - offset);
		const today = todayKey();
		const selected = calendar.selectedDate;
		const cells: MiniDayCell[] = [];

		for (let i = 0; i < 42; i++) {
			const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
			const key = formatDateKey(d);
			cells.push({
				key,
				label: d.getDate(),
				inMonth: d.getMonth() === month,
				today: key === today,
				selected: key === selected
			});
		}
		return cells;
	}

	function selectDate(key: string) {
		calendar.setSelectedDate(key);
	}

	function handleNewEvent() {
		calendar.requestNewEvent();
	}

	function calendarColor(color?: string): string {
		return color || 'var(--color-accent)';
	}

	function displayCalendarName(name?: string): string {
		if (!name) return $i18nText('web.routes.calendar.Sidebar.svelte.9af03d1cbe');
		const lower = name.toLowerCase();
		if (lower === 'default' || lower.includes('stalwart'))
			return $i18nText('web.routes.calendar.Sidebar.svelte.8961a2cd5c');
		return name;
	}
</script>

<nav class="flex flex-col gap-0.5 px-2">
	<!-- New Event button -->
	<button
		onclick={handleNewEvent}
		class="mb-3 flex cursor-pointer items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium"
		style="
			background-color: var(--color-accent);
			color: var(--color-text-inverse);
			transition: background-color 80ms ease;
		"
		title={$i18nText('web.routes.calendar.Sidebar.svelte.a423e1a3f7')}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
		</svg>
		<span>{$i18nText('web.routes.calendar.Sidebar.svelte.2e82bd38ad')}</span>
	</button>

	<!-- Mini month calendar -->
	<div class="px-1 pb-2">
		<div class="mb-2 flex items-center justify-between">
			<span class="text-sm font-semibold" style="color: var(--color-text-primary);"
				>{formatMiniMonth()}</span
			>
			<div class="flex items-center gap-0.5">
				<button
					onclick={() => moveMiniMonth(-1)}
					class="flex h-6 w-6 cursor-pointer items-center justify-center rounded"
					style="color: var(--color-text-tertiary);"
					title={$i18nText('web.routes.calendar.Sidebar.svelte.03c802ae65')}
				>
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} />
					</svg>
				</button>
				<button
					onclick={() => moveMiniMonth(1)}
					class="flex h-6 w-6 cursor-pointer items-center justify-center rounded"
					style="color: var(--color-text-tertiary);"
					title={$i18nText('web.routes.calendar.Sidebar.svelte.c292e3c063')}
				>
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
					</svg>
				</button>
			</div>
		</div>

		<!-- Weekday header -->
		<div class="grid grid-cols-7 mb-0.5">
			{#each WEEKDAY_LABELS as wd}
				<div
					class="flex h-6 items-center justify-center text-[10px] font-semibold"
					style="color: var(--color-text-tertiary);"
				>
					{wd}
				</div>
			{/each}
		</div>

		<!-- Date grid -->
		<div class="grid grid-cols-7">
			{#each miniCells() as cell}
				<button
					onclick={() => selectDate(cell.key)}
					class="flex h-7 w-full cursor-pointer items-center justify-center rounded-full text-[11px] font-medium"
					style="
						background-color: {cell.today
						? 'var(--color-accent)'
						: cell.selected
							? 'var(--color-accent-subtle)'
							: 'transparent'};
						color: {cell.today
						? 'var(--color-text-inverse)'
						: cell.selected
							? 'var(--color-accent)'
							: cell.inMonth
								? 'var(--color-text-secondary)'
								: 'var(--color-text-tertiary)'};
					"
					title={cell.key}
				>
					{cell.label}
				</button>
			{/each}
		</div>
	</div>

	<!-- Calendar list -->
	<div class="border-t px-1 pb-3 pt-3" style="border-color: var(--color-border-primary);">
		<div
			class="mb-2 text-[11px] font-semibold uppercase tracking-wide"
			style="color: var(--color-text-tertiary);"
		>
			{$i18nText('web.routes.calendar.Sidebar.svelte.5525882046')}
		</div>

		{#if calendar.calendars.length === 0}
			<div class="flex items-center gap-2 rounded-md px-1 py-1.5">
				<span
					class="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
					style="background-color: var(--color-accent);"
				></span>
				<span class="text-xs" style="color: var(--color-text-secondary);"
					>{$i18nText('web.routes.calendar.Sidebar.svelte.296fe171c1')}</span
				>
			</div>
		{:else}
			<div class="flex flex-col gap-0.5">
				{#each ownCalendars() as cal (cal.id)}
					<button
						class="cal-row flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left"
						class:is-selected={cal.id === calendar.selectedCalendarId}
						onclick={() => calendar.selectCalendar(cal.id)}
					>
						<span
							class="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
							style="background-color: {calendarColor(cal.color)};"
						></span>
						<span class="truncate text-xs" style="color: var(--color-text-secondary);"
							>{displayCalendarName(cal.name)}</span
						>
					</button>
				{/each}
			</div>
		{/if}

		<!-- Calendars the organization shares with this person. Separate from their own,
		     because who can change them is different: a `view` grant is read-only. -->
		{#if sharedCalendars().length > 0}
			<div
				class="mb-2 mt-4 text-[11px] font-semibold uppercase tracking-wide"
				style="color: var(--color-text-tertiary);"
			>
				{$i18nText('web.routes.calendar.Sidebar.svelte.bdf311dcfa')}
			</div>
			<div class="flex flex-col gap-0.5">
				{#each sharedCalendars() as cal (cal.id)}
					<button
						class="cal-row flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left"
						class:is-selected={cal.id === calendar.selectedCalendarId}
						onclick={() => calendar.selectCalendar(cal.id)}
						title={cal.readOnly
							? $i18nText('dynamic.2c647300cecc79aa', { p0: String(cal.resourceName) })
							: cal.resourceName}
					>
						<span
							class="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
							style="background-color: {calendarColor(cal.color)};"
						></span>
						<span class="truncate text-xs" style="color: var(--color-text-secondary);">
							{cal.resourceName || displayCalendarName(cal.name)}
						</span>
						{#if cal.readOnly}
							<span class="shrink-0 text-[10px]" style="color: var(--color-text-tertiary);"
								>{$i18nText('web.routes.calendar.Sidebar.svelte.010214562c')}</span
							>
						{/if}
					</button>
				{/each}
			</div>
		{/if}
	</div>
</nav>

<style>
	.cal-row {
		background: transparent;
		border: none;
		cursor: pointer;
		transition: background-color 80ms ease;
	}

	.cal-row:hover {
		background-color: var(--color-bg-hover, var(--color-row-hover));
	}

	.cal-row.is-selected {
		background-color: var(--color-accent-muted);
	}
</style>
