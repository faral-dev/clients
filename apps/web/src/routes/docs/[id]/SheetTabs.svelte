<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import type { SheetTab } from './sheet-types.js';

	let {
		sheets,
		activeSheetId,
		onSelect,
		onAdd,
		onRename,
		onDelete
	}: {
		sheets: SheetTab[];
		activeSheetId: string;
		onSelect: (id: string) => void;
		onAdd: () => void;
		onRename: (id: string, name: string) => void;
		onDelete: (id: string) => void;
	} = $props();

	let editingTabId = $state<string | null>(null);
	let editingName = $state('');
	let editInput: HTMLInputElement | undefined = $state();
	let contextMenuTabId = $state<string | null>(null);
	let contextMenuPos = $state({ x: 0, y: 0 });

	function startRename(id: string, currentName: string) {
		editingTabId = id;
		editingName = currentName;
		contextMenuTabId = null;
		requestAnimationFrame(() => editInput?.select());
	}

	function finishRename() {
		if (editingTabId && editingName.trim()) {
			onRename(editingTabId, editingName.trim());
		}
		editingTabId = null;
	}

	function handleRenameKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			(e.target as HTMLInputElement).blur();
		} else if (e.key === 'Escape') {
			editingTabId = null;
		}
	}

	function handleTabDblClick(id: string, name: string) {
		startRename(id, name);
	}

	function handleContextMenu(e: MouseEvent, id: string) {
		e.preventDefault();
		contextMenuTabId = id;
		contextMenuPos = { x: e.clientX, y: e.clientY };
	}

	function handleDeleteTab(id: string) {
		contextMenuTabId = null;
		if (sheets.length <= 1) return;
		onDelete(id);
	}

	function closeContextMenu() {
		contextMenuTabId = null;
	}
</script>

<svelte:window onclick={closeContextMenu} />

<div class="sheet-tabs-bar">
	<div class="tabs-scroll">
		{#each sheets as sheet (sheet.id)}
			{#if editingTabId === sheet.id}
				<div class="tab tab-active">
					<input
						bind:this={editInput}
						bind:value={editingName}
						onblur={finishRename}
						onkeydown={handleRenameKeydown}
						class="tab-rename-input"
						spellcheck="false"
					/>
				</div>
			{:else}
				<button
					class="tab"
					class:tab-active={sheet.id === activeSheetId}
					onclick={() => onSelect(sheet.id)}
					ondblclick={() => handleTabDblClick(sheet.id, sheet.name)}
					oncontextmenu={(e) => handleContextMenu(e, sheet.id)}
				>
					{sheet.name}
				</button>
			{/if}
		{/each}

		<button
			class="tab tab-add"
			onclick={onAdd}
			title={$i18nText('web.routes.docs.id.SheetTabs.svelte.0e4343d3b0')}
		>
			<svg
				class="h-3.5 w-3.5"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m-7-7h14" />
			</svg>
		</button>
	</div>
</div>

<!-- Context menu -->
{#if contextMenuTabId}
	<div
		class="context-menu"
		style="left: {contextMenuPos.x}px; bottom: {window.innerHeight - contextMenuPos.y}px;"
	>
		<button
			class="context-item"
			onclick={() => {
				const s = sheets.find((s) => s.id === contextMenuTabId);
				if (s) startRename(s.id, s.name);
			}}
		>
			{$i18nText('web.routes.docs.id.SheetTabs.svelte.fe6097ac1c')}
		</button>
		{#if sheets.length > 1}
			<button
				class="context-item context-item-danger"
				onclick={() => contextMenuTabId && handleDeleteTab(contextMenuTabId)}
			>
				{$i18nText('web.routes.docs.id.SheetTabs.svelte.1ecd395847')}
			</button>
		{/if}
	</div>
{/if}

<style>
	.sheet-tabs-bar {
		display: flex;
		align-items: center;
		height: 30px;
		border-top: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-secondary);
		flex-shrink: 0;
		overflow: hidden;
	}

	.tabs-scroll {
		display: flex;
		align-items: center;
		gap: 0;
		overflow-x: auto;
		padding: 0 4px;
		height: 100%;
	}

	.tab {
		display: flex;
		align-items: center;
		justify-content: center;
		height: 24px;
		padding: 0 14px;
		font-size: 12px;
		color: var(--color-text-secondary);
		background: transparent;
		border: 1px solid transparent;
		border-bottom: none;
		border-radius: 4px 4px 0 0;
		cursor: pointer;
		white-space: nowrap;
		user-select: none;
		transition: background-color 0.1s;
	}

	.tab:hover {
		background-color: var(--color-bg-hover);
		color: var(--color-text-primary);
	}

	.tab-active {
		background-color: var(--color-bg-primary);
		color: var(--color-text-primary);
		border-color: var(--color-border-primary);
		font-weight: 500;
	}

	.tab-add {
		padding: 0 8px;
		color: var(--color-text-tertiary);
		border: none;
	}

	.tab-add:hover {
		color: var(--color-text-primary);
	}

	.tab-rename-input {
		width: 80px;
		height: 18px;
		padding: 0 4px;
		font-size: 12px;
		border: 1px solid var(--color-accent);
		border-radius: 2px;
		outline: none;
		background: var(--color-bg-primary);
		color: var(--color-text-primary);
	}

	.context-menu {
		position: fixed;
		z-index: 100;
		min-width: 140px;
		padding: 4px 0;
		border-radius: 6px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
	}

	:global([data-theme='dark']) .context-menu {
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
	}

	.context-item {
		display: block;
		width: 100%;
		padding: 6px 12px;
		font-size: 13px;
		color: var(--color-text-primary);
		background: none;
		border: none;
		cursor: pointer;
		text-align: left;
	}

	.context-item:hover {
		background-color: var(--color-bg-hover);
	}

	.context-item-danger {
		color: var(--color-danger, #ef4444);
	}
</style>
