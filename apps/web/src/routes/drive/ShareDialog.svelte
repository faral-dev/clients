<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { getDirectory } from '$lib/api/contacts.js';
	import type { DirectoryEntry } from '$lib/api/types.js';
	import type { DriveLink, NodeMember, SharePermission } from '$lib/api/drive.js';
	import type { CreatedLink } from '$lib/vault/drive-links.js';
	import { ICON_CLOSE } from '$lib/icons.js';
	import Select from '@faral/ui/Select.svelte';
	import Combobox from '@faral/ui/Combobox.svelte';

	// Share one of the caller's files or folders with people in their organization, or through a
	// link. The key for each person or link is made here; the server never sees one. People and
	// links can view and download; a folder shares everything in it.

	let {
		item,
		people = true,
		onclose
	}: {
		item: { id: string; name: string; isFolder: boolean };
		people?: boolean;
		onclose: () => void;
	} = $props();

	let dialog: HTMLDialogElement;
	let input = $state('');
	let error = $state('');
	let busy = $state<'share' | string | null>(null);
	let directory = $state<DirectoryEntry[]>([]);
	let members = $state<NodeMember[]>([]);
	let loaded = $state(false);
	let addAs = $state<SharePermission>('view');

	// Links
	let links = $state<DriveLink[]>([]);
	let created = $state<CreatedLink | null>(null);
	let expiryDays = $state(7);
	let withPassphrase = $state(false);
	let limitDownloads = $state(false);
	let maxDownloads = $state(10);
	let copied = $state<string | null>(null);
	const EXPIRY_CHOICES = [1, 7, 30, 90, 365];

	const candidates = $derived(
		directory.filter((d) => !members.some((m) => m.user_id === d.userId))
	);

	onMount(() => {
		const trigger = document.activeElement as HTMLElement | null;
		dialog.showModal();
		void load();
		return () => {
			dialog.close();
			if (trigger?.isConnected) trigger.focus();
		};
	});

	async function load() {
		try {
			const [dir, mem, lnk] = await Promise.all([
				people ? getDirectory() : Promise.resolve([]),
				people ? driveStore.listMembers(item.id) : Promise.resolve([]),
				driveStore.listLinks(item.id)
			]);
			[directory, members, links] = [dir, mem, lnk];
		} catch {
			error = $i18nText('web.routes.drive.ShareDialog.svelte.62b55f3678');
		} finally {
			loaded = true;
		}
	}

	function resolve(value: string): DirectoryEntry | undefined {
		const v = value.trim().toLowerCase();
		return directory.find((d) => d.email.toLowerCase() === v || d.name.toLowerCase() === v);
	}

	async function share() {
		error = '';
		const person = resolve(input);
		if (!person) {
			error = $i18nText('web.routes.drive.ShareDialog.svelte.d29167a0c3');
			return;
		}
		if (members.some((m) => m.user_id === person.userId)) {
			error = $i18nText('dynamic.df1f724644fdf2d7', { p0: String(person.name) });
			return;
		}
		busy = 'share';
		try {
			await driveStore.shareItem(item.id, { id: person.userId, email: person.email }, addAs);
			members = await driveStore.listMembers(item.id);
			input = '';
			toast.success($i18nText('dynamic.42a6e844459d473d', { p0: String(person.name) }));
		} catch (err) {
			error =
				err instanceof Error && err.message
					? $i18nText('dynamic.17bac8ece4c26fe5', { p0: String(err.message) })
					: $i18nText('context.ed751d1cc90ebea2');
		} finally {
			busy = null;
		}
	}

	async function setPermission(member: NodeMember, permission: SharePermission) {
		if (permission === member.permission) return;
		error = '';
		busy = member.user_id;
		try {
			await driveStore.setMemberPermission(item.id, member.user_id, permission);
			members = members.map((m) => (m.user_id === member.user_id ? { ...m, permission } : m));
		} catch {
			error = $i18nText('dynamic.c6783bd3281db1d8', { p0: String(member.name) });
		} finally {
			busy = null;
		}
	}

	async function remove(member: NodeMember) {
		error = '';
		busy = member.user_id;
		try {
			await driveStore.unshareItem(item.id, member.user_id);
			members = members.filter((m) => m.user_id !== member.user_id);
			toast.success($i18nText('dynamic.cae0071bb6255414', { p0: String(member.name) }));
		} catch {
			error = $i18nText('dynamic.87df1f0b66553665', { p0: String(member.name) });
		} finally {
			busy = null;
		}
	}

	async function createLink() {
		error = '';
		created = null;
		busy = 'link';
		try {
			created = await driveStore.createLink(item.id, {
				expiresAt: new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000),
				passphrase: withPassphrase,
				maxDownloads: limitDownloads ? Math.max(1, Math.floor(maxDownloads)) : null
			});
			links = await driveStore.listLinks(item.id);
		} catch (err) {
			error =
				err instanceof Error && err.message
					? $i18nText('dynamic.4ef739ae81792371', { p0: String(err.message) })
					: $i18nText('context.00682f6894940f17');
		} finally {
			busy = null;
		}
	}

	async function copy(text: string, what: string) {
		try {
			await navigator.clipboard.writeText(text);
			copied = what;
			setTimeout(() => {
				if (copied === what) copied = null;
			}, 2000);
		} catch {
			error = $i18nText('web.routes.drive.ShareDialog.svelte.8d61a2f216');
		}
	}

	async function copyLink(link: DriveLink) {
		error = '';
		try {
			await copy(await driveStore.linkUrl(item.id, link), link.id);
		} catch {
			error = $i18nText('web.routes.drive.ShareDialog.svelte.2018342454');
		}
	}

	async function revokeLink(link: DriveLink) {
		error = '';
		busy = link.id;
		try {
			await driveStore.revokeLink(item.id, link.id);
			links = links.filter((l) => l.id !== link.id);
			if (created?.link.id === link.id) created = null;
			toast.success($i18nText('web.routes.drive.ShareDialog.svelte.ef1e884e81'));
		} catch {
			error = $i18nText('web.routes.drive.ShareDialog.svelte.8a06ef7319');
		} finally {
			busy = null;
		}
	}

	async function unlockLink(link: DriveLink) {
		error = '';
		busy = link.id;
		try {
			await driveStore.unlockLink(link.id);
			links = links.map((l) =>
				l.id === link.id ? { ...l, locked_until: null, failed_attempts: 0 } : l
			);
		} catch {
			error = $i18nText('web.routes.drive.ShareDialog.svelte.7e3600981f');
		} finally {
			busy = null;
		}
	}

	const isLocked = (l: DriveLink) =>
		!!l.locked_until && new Date(l.locked_until).getTime() > Date.now();
	const isExpired = (l: DriveLink) => new Date(l.expires_at).getTime() <= Date.now();
	const day = (d: string) =>
		new Date(d).toLocaleDateString($languageLocale, {
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		});

	// Keep Tab inside the dialog.
	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== 'Tab') return;
		const focusable = Array.from(
			dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
		);
		if (focusable.length === 0) return;
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}
</script>

<dialog
	bind:this={dialog}
	class="share-dialog"
	aria-labelledby="share-dialog-title"
	aria-describedby="share-dialog-note"
	onkeydown={handleKeydown}
	oncancel={(event) => {
		event.preventDefault();
		if (busy !== 'share') onclose();
	}}
>
	<div class="mb-3 flex items-center justify-between gap-2">
		<h2 id="share-dialog-title" class="truncate text-sm font-semibold">
			{$i18nText('dynamic.be2dd6ec92866942', { p0: String(item.name) })}
		</h2>
		<button
			type="button"
			onclick={onclose}
			disabled={busy === 'share'}
			class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded"
			style="color: var(--color-text-tertiary);"
			aria-label={$i18nText('web.routes.drive.ShareDialog.svelte.7c1b8d7241')}
		>
			<svg
				class="h-4 w-4"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
				aria-hidden="true"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
			</svg>
		</button>
	</div>

	<p id="share-dialog-note" class="mb-3 text-xs" style="color: var(--color-text-secondary);">
		{$i18nText(item.isFolder ? 'share.folderExplanation' : 'share.fileExplanation')}
	</p>

	{#if people}
		<label
			for="share-dialog-person"
			class="mb-1 block text-xs"
			style="color: var(--color-text-tertiary);"
			>{$i18nText('web.routes.drive.ShareDialog.svelte.31d6fd13ad')}</label
		>
		<div class="flex gap-2">
			<Combobox
				id="share-dialog-person"
				bind:value={input}
				suggestions={candidates.map((person) => ({
					value: person.email,
					label: person.name,
					detail: person.email
				}))}
				placeholder={$i18nText('web.routes.drive.ShareDialog.svelte.832aca2a6c')}
				disabled={!loaded || busy === 'share'}
				aria-invalid={error ? 'true' : undefined}
				aria-errormessage={error ? 'share-dialog-error' : undefined}
				class="min-w-0 flex-1 rounded-md border px-3 py-2 text-sm"
				style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
				onenter={() => void share()}
			/>
			<Select
				bind:value={addAs}
				ariaLabel={$i18nText('web.routes.drive.ShareDialog.svelte.8d19fab97e')}
				disabled={!loaded || busy === 'share'}
				class="shrink-0 text-sm"
				options={[
					{
						value: 'view' as const,
						label: $i18nText('web.routes.drive.ShareDialog.svelte.d042430da0')
					},
					{
						value: 'edit' as const,
						label: $i18nText('web.routes.drive.ShareDialog.svelte.0a6f79d4fc')
					}
				]}
			/>
			<button
				type="button"
				onclick={share}
				disabled={!input.trim() || busy !== null}
				class="shrink-0 cursor-pointer rounded-md px-4 py-2 text-sm font-medium disabled:cursor-default disabled:opacity-40"
				style="background-color: var(--color-accent); color: white;"
			>
				{busy === 'share'
					? $i18nText('context.3c31c173fcbdfedc')
					: $i18nText('context.c62be1fa22f90939')}
			</button>
		</div>
	{/if}

	<p
		role="status"
		aria-live="polite"
		class="mt-2 min-h-4 text-xs"
		style="color: var(--color-text-tertiary);"
	>
		{#if busy === 'share'}{$i18nText(
				item.isFolder ? 'share.prepareFolder' : 'share.prepareFile'
			)}{:else if busy === 'link'}{$i18nText(
				item.isFolder ? 'share.linkFolder' : 'share.linkFile'
			)}{:else if copied}{$i18nText('web.routes.drive.ShareDialog.svelte.84b2b73338')}{/if}
	</p>
	{#if error}
		<p
			id="share-dialog-error"
			role="alert"
			class="mt-1 text-xs"
			style="color: var(--color-danger);"
		>
			{error}
		</p>
	{/if}

	{#if people}
		<h3 class="mb-1 mt-4 text-xs font-medium" style="color: var(--color-text-tertiary);">
			{$i18nText('web.routes.drive.ShareDialog.svelte.f1025a75e6')}
		</h3>
		{#if !loaded}
			<p class="py-2 text-sm" style="color: var(--color-text-tertiary);">
				{$i18nText('web.routes.drive.ShareDialog.svelte.fe86794a15')}
			</p>
		{:else if members.length === 0}
			<p class="py-2 text-sm" style="color: var(--color-text-tertiary);">
				{$i18nText('web.routes.drive.ShareDialog.svelte.f9cbcd9e96')}
			</p>
		{:else}
			<ul class="max-h-56 overflow-y-auto">
				{#each members as member (member.user_id)}
					<li class="flex items-center gap-2 py-1.5 text-sm">
						<div class="min-w-0 flex-1">
							<div class="truncate">{member.name}</div>
							{#if member.name !== member.email}
								<div class="truncate text-xs" style="color: var(--color-text-tertiary);">
									{member.email}
								</div>
							{/if}
						</div>
						<Select
							value={member.permission}
							ariaLabel={$i18nText('dynamic.8d1e388146510eb5', { p0: String(member.name) })}
							disabled={busy !== null}
							onchange={(permission) => setPermission(member, permission)}
							class="shrink-0 text-xs"
							options={[
								{
									value: 'view' as const,
									label: $i18nText('web.routes.drive.ShareDialog.svelte.83ee4ae1c7')
								},
								{
									value: 'edit' as const,
									label: $i18nText('web.routes.drive.ShareDialog.svelte.0a6f79d4fc')
								}
							]}
						/>
						<button
							type="button"
							onclick={() => remove(member)}
							disabled={busy !== null}
							class="shrink-0 cursor-pointer rounded px-2 py-1 text-xs disabled:cursor-default disabled:opacity-40"
							style="color: var(--color-danger);"
							aria-label={$i18nText('dynamic.9fda30dff27f8748', { p0: String(member.name) })}
						>
							{busy === member.user_id
								? $i18nText('context.7a430ad9626eca53')
								: $i18nText('context.4256369bd9b1811d')}
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}

	<h3 class="mb-1 mt-4 text-xs font-medium" style="color: var(--color-text-tertiary);">
		{$i18nText('web.routes.drive.ShareDialog.svelte.63bd572cfe')}
	</h3>
	<div class="space-y-2 rounded-md border p-3" style="border-color: var(--color-border-subtle);">
		<div class="flex flex-wrap items-center gap-3 text-xs">
			<label class="flex items-center gap-1.5">
				<span style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.drive.ShareDialog.svelte.1319f251ae')}</span
				>
				<Select
					bind:value={expiryDays}
					disabled={busy !== null}
					class="text-xs"
					options={EXPIRY_CHOICES.map((d) => ({
						value: d,
						label:
							d === 1
								? $i18nText('context.3e79ab9aa3c0606e')
								: d === 365
									? $i18nText('context.408c70501802a1c9')
									: $i18nText('context.32859bc9a5db83b3', { p0: String(d) })
					}))}
				/>
			</label>
			<label class="flex items-center gap-1.5">
				<input type="checkbox" bind:checked={withPassphrase} disabled={busy !== null} />
				{$i18nText('web.routes.drive.ShareDialog.svelte.d8dc328c0a')}
			</label>
			<label class="flex items-center gap-1.5">
				<input type="checkbox" bind:checked={limitDownloads} disabled={busy !== null} />
				{$i18nText('context.fd1e31aef6b4d462')}
			</label>
			<input
				type="number"
				min="1"
				bind:value={maxDownloads}
				disabled={!limitDownloads || busy !== null}
				aria-label={$i18nText('web.routes.drive.ShareDialog.svelte.56a56107c6')}
				class="w-16 rounded border px-1.5 py-1 text-xs"
				style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
			/>
			<span style="color: var(--color-text-tertiary);">{$i18nText('context.fa3875954b17d2f4')}</span
			>
		</div>
		<button
			type="button"
			onclick={createLink}
			disabled={busy !== null || !loaded}
			class="cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium disabled:cursor-default disabled:opacity-40"
			style="background-color: var(--color-accent); color: white;"
		>
			{busy === 'link'
				? $i18nText('context.0500a21f600dc0d2')
				: $i18nText('context.cd0f0255588dc882')}
		</button>

		{#if created}
			<div class="space-y-2 text-xs">
				<label class="block">
					<span class="mb-1 block" style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.drive.ShareDialog.svelte.8f0fe9e491')}</span
					>
					<span class="flex gap-2">
						<input
							readonly
							value={created.url}
							class="min-w-0 flex-1 rounded border px-2 py-1 font-mono text-xs"
							style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
							onfocus={(e) => (e.currentTarget as HTMLInputElement).select()}
						/>
						<button
							type="button"
							class="shrink-0 cursor-pointer rounded border px-2 py-1"
							style="border-color: var(--color-border-primary);"
							onclick={() => copy(created!.url, 'new-url')}
							>{$i18nText('web.routes.drive.ShareDialog.svelte.a3ad90e098')}</button
						>
					</span>
				</label>
				{#if created.passphrase}
					<label class="block">
						<span class="mb-1 block" style="color: var(--color-text-tertiary);"
							>{$i18nText('web.routes.drive.ShareDialog.svelte.6e2f9328c8')}</span
						>
						<span class="flex gap-2">
							<input
								readonly
								value={created.passphrase}
								class="min-w-0 flex-1 rounded border px-2 py-1 font-mono text-xs"
								style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
								onfocus={(e) => (e.currentTarget as HTMLInputElement).select()}
							/>
							<button
								type="button"
								class="shrink-0 cursor-pointer rounded border px-2 py-1"
								style="border-color: var(--color-border-primary);"
								onclick={() => copy(created!.passphrase!, 'new-pass')}
								>{$i18nText('web.routes.drive.ShareDialog.svelte.79a7be4712')}</button
							>
						</span>
					</label>
				{/if}
			</div>
		{/if}

		{#if links.length > 0}
			<ul class="max-h-48 overflow-y-auto">
				{#each links as link (link.id)}
					<li class="flex flex-wrap items-center gap-2 py-1.5 text-xs">
						<span class="min-w-0 flex-1">
							{isExpired(link)
								? $i18nText('context.f19c8213ab168daf')
								: $i18nText('context.0941bbeda6598b8b', {
										p0: String(day(link.expires_at))
									})}{link.needs_passphrase
								? $i18nText('context.77445cc8bf73a943')
								: ''}{link.max_downloads
								? $i18nText('context.a6e1566f96407503', {
										p0: String(link.download_count),
										p1: String(link.max_downloads)
									})
								: $i18nText('context.ebd84b7fbed52f32', {
										p0: String(link.download_count)
									})}{isLocked(link) ? $i18nText('context.db6773209f7a0e77') : ''}
						</span>
						<button
							type="button"
							class="cursor-pointer rounded px-2 py-1 disabled:opacity-40"
							style="color: var(--color-text-secondary);"
							onclick={() => copyLink(link)}
							disabled={busy !== null}
						>
							{copied === link.id
								? $i18nText('context.ed5d9e151fe4f568')
								: $i18nText('context.a1f29c5f8247a0bd')}
						</button>
						{#if isLocked(link)}
							<button
								type="button"
								class="cursor-pointer rounded px-2 py-1 disabled:opacity-40"
								style="color: var(--color-text-secondary);"
								onclick={() => unlockLink(link)}
								disabled={busy !== null}
							>
								{$i18nText('web.routes.drive.ShareDialog.svelte.7cf345c1bb')}
							</button>
						{/if}
						<button
							type="button"
							class="cursor-pointer rounded px-2 py-1 disabled:opacity-40"
							style="color: var(--color-danger);"
							onclick={() => revokeLink(link)}
							disabled={busy !== null}
							aria-label={$i18nText('web.routes.drive.ShareDialog.svelte.253afa69d0')}
						>
							{busy === link.id
								? $i18nText('context.fdd7a062c81a7596')
								: $i18nText('context.11b8f07ce5a7e5ee')}
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</dialog>

<style>
	.share-dialog {
		margin: auto;
		width: min(28rem, calc(100vw - 2rem));
		padding: 20px;
		border: 1px solid var(--color-border-primary);
		border-radius: 12px;
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
	}
	.share-dialog::backdrop {
		background: var(--color-bg-overlay);
	}
	.share-dialog button:focus-visible,
	.share-dialog :global(input:focus-visible) {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	@media (max-width: 768px) {
		.share-dialog {
			margin: auto 0 0;
			width: 100%;
			max-width: 100%;
			border-radius: var(--mobile-bottom-sheet-radius, 16px) var(--mobile-bottom-sheet-radius, 16px)
				0 0;
			padding-bottom: calc(24px + env(safe-area-inset-bottom, 0px));
		}
		.share-dialog button,
		.share-dialog :global(input),
		.share-dialog :global(.faral-select-trigger) {
			min-height: var(--mobile-touch-target);
			font-size: 16px;
		}
	}
</style>
