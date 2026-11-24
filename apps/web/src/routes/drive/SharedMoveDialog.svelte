<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, untrack } from 'svelte';
	import * as driveApi from '$lib/api/drive.js';
	import type { DriveItem } from '$lib/api/types.js';
	import { ICON_FOLDER } from '$lib/icons.js';

	// Pick where to move an item within a folder shared with the caller: only the folders inside
	// the shared one (the item stays inside what is shared with them). A themed native <dialog>
	// that traps focus, closes on Escape and gives focus back.

	let {
		item,
		root,
		onmove,
		onclose
	}: {
		item: DriveItem;
		/** The shared folder the item is in (the first of the shared path). */
		root: { id: string; name: string };
		onmove: (folderId: string) => Promise<void>;
		onclose: () => void;
	} = $props();

	let dialog: HTMLDialogElement;
	let stack = $state<Array<{ id: string; name: string }>>(untrack(() => [root]));
	let folders = $state<DriveItem[]>([]);
	let loading = $state(true);
	let busy = $state(false);
	let error = $state('');
	const here = $derived(stack[stack.length - 1]);

	onMount(() => {
		const trigger = document.activeElement as HTMLElement | null;
		dialog.showModal();
		void load(stack[0].id);
		return () => {
			dialog.close();
			if (trigger?.isConnected) trigger.focus();
		};
	});

	async function load(id: string) {
		loading = true;
		error = '';
		try {
			const { items } = await driveApi.listSharedChildren(id);
			folders = items.filter((i) => i.is_folder && i.id !== item.id);
		} catch {
			error = $i18nText('web.routes.drive.SharedMoveDialog.svelte.3a17dd1611');
			folders = [];
		} finally {
			loading = false;
		}
	}

	async function open(folder: DriveItem) {
		stack = [...stack, { id: folder.id, name: folder.name }];
		await load(folder.id);
	}

	async function up(i: number) {
		stack = stack.slice(0, i + 1);
		await load(stack[i].id);
	}

	async function move() {
		busy = true;
		error = '';
		try {
			await onmove(here.id);
			onclose();
		} catch (err) {
			error =
				err instanceof Error && err.message === 'rotation_required'
					? $i18nText('web.routes.drive.SharedMoveDialog.svelte.7471c1434f')
					: err instanceof Error && err.message
						? err.message
						: $i18nText('web.routes.drive.SharedMoveDialog.svelte.ca5297345f');
		} finally {
			busy = false;
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== 'Tab') return;
		const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('button:not([disabled])'));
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
	class="move-dialog"
	aria-labelledby="move-dialog-title"
	onkeydown={handleKeydown}
	oncancel={(event) => {
		event.preventDefault();
		if (!busy) onclose();
	}}
>
	<h2 id="move-dialog-title" class="mb-2 truncate text-sm font-semibold">
		{$i18nText('dynamic.76f352c877281745', { p0: String(item.name) })}
	</h2>
	<nav
		aria-label={$i18nText('web.routes.drive.SharedMoveDialog.svelte.a70d697815')}
		class="mb-2 flex flex-wrap gap-1 text-xs"
		style="color: var(--color-text-tertiary);"
	>
		{#each stack as crumb, i (crumb.id)}
			{#if i > 0}<span aria-hidden="true">/</span>{/if}
			{#if i === stack.length - 1}
				<span aria-current="page" style="color: var(--color-text-primary);">{crumb.name}</span>
			{:else}
				<button type="button" class="link" onclick={() => up(i)}>{crumb.name}</button>
			{/if}
		{/each}
	</nav>
	<ul class="list" aria-busy={loading}>
		{#if loading}
			<li class="muted">{$i18nText('web.routes.drive.SharedMoveDialog.svelte.4c88092ce9')}</li>
		{:else if folders.length === 0}
			<li class="muted">{$i18nText('web.routes.drive.SharedMoveDialog.svelte.cfdb609034')}</li>
		{:else}
			{#each folders as folder (folder.id)}
				<li>
					<button
						type="button"
						class="row"
						onclick={() => open(folder)}
						aria-label={$i18nText('dynamic.84564a09c6208a49', { p0: String(folder.name) })}
					>
						<svg
							class="h-4 w-4 shrink-0"
							style="color: var(--color-accent);"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
							viewBox="0 0 24 24"
							aria-hidden="true"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
						</svg>
						<span class="truncate">{folder.name}</span>
					</button>
				</li>
			{/each}
		{/if}
	</ul>
	{#if error}
		<p role="alert" class="mt-2 text-xs" style="color: var(--color-danger);">{error}</p>
	{/if}
	<div class="mt-4 flex justify-end gap-2">
		<button type="button" class="secondary" onclick={onclose} disabled={busy}
			>{$i18nText('web.routes.drive.SharedMoveDialog.svelte.4bd4af8647')}</button
		>
		<button type="button" class="primary" onclick={move} disabled={busy || loading}>
			{busy
				? $i18nText('context.cfe9b85a3a0cdbbc')
				: $i18nText('context.e8f3e005fc9ff927', { p0: String(here.name) })}
		</button>
	</div>
</dialog>

<style>
	.move-dialog {
		margin: auto;
		width: min(26rem, calc(100vw - 2rem));
		padding: 20px;
		border: 1px solid var(--color-border-primary);
		border-radius: 12px;
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
	}
	.move-dialog::backdrop {
		background: var(--color-bg-overlay);
	}
	.list {
		list-style: none;
		margin: 0;
		padding: 0;
		max-height: 16rem;
		overflow-y: auto;
		border: 1px solid var(--color-border-subtle);
		border-radius: 8px;
	}
	.muted {
		padding: 10px 12px;
		font-size: 13px;
		color: var(--color-text-tertiary);
	}
	.row {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 8px;
		padding: 8px 12px;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
		color: var(--color-text-primary);
	}
	.link {
		cursor: pointer;
		text-decoration: underline;
		color: var(--color-text-secondary);
	}
	.primary,
	.secondary {
		border-radius: 6px;
		padding: 6px 14px;
		font-size: 13px;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.primary {
		background: var(--color-accent);
		color: white;
	}
	.secondary {
		border: 1px solid var(--color-border-primary);
		color: var(--color-text-secondary);
	}
	button:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	@media (max-width: 768px) {
		button {
			min-height: var(--mobile-touch-target);
			font-size: 16px;
		}
	}
</style>
