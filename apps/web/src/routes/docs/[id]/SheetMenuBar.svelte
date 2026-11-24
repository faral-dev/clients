<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { browser } from '$app/env';

	let {
		onSaveVersion,
		onToggleVersions,
		onImport,
		onExport,
		onExportCsv,
		onTrash,
		onUndo,
		onRedo,
		onSelectAll,
		onClearFormatting,
		onInsertRowAbove,
		onInsertRowBelow,
		onInsertColLeft,
		onInsertColRight,
		onDeleteRow,
		onDeleteCol,
		freezeFirstRow = false,
		onToggleFreezeRow
	}: {
		onSaveVersion?: () => void;
		onToggleVersions?: () => void;
		onImport?: () => void;
		onExport?: () => void;
		onExportCsv?: () => void;
		onTrash?: () => void;
		onUndo?: () => void;
		onRedo?: () => void;
		onSelectAll?: () => void;
		onClearFormatting?: () => void;
		onInsertRowAbove?: () => void;
		onInsertRowBelow?: () => void;
		onInsertColLeft?: () => void;
		onInsertColRight?: () => void;
		onDeleteRow?: () => void;
		onDeleteCol?: () => void;
		freezeFirstRow?: boolean;
		onToggleFreezeRow?: () => void;
	} = $props();

	const isMac = browser && navigator.platform.includes('Mac');
	const mod = isMac ? '⌘' : $i18nText('shortcut.0');
	const shift = isMac ? '⇧' : $i18nText('shortcut.1');

	let activeMenu = $state<string | null>(null);
	let openSubmenu = $state<string | null>(null);

	function openMenu(name: string) {
		activeMenu = activeMenu === name ? null : name;
	}

	function hoverMenu(name: string) {
		if (activeMenu !== null) activeMenu = name;
	}

	function closeMenu() {
		activeMenu = null;
		openSubmenu = null;
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') closeMenu();
	}

	type MenuItem =
		| { type: 'action'; label: string; shortcut?: string; action: () => void; disabled?: boolean }
		| { type: 'toggle'; label: string; shortcut?: string; checked: boolean; action: () => void }
		| { type: 'submenu'; label: string; children: MenuItem[] }
		| { type: 'separator' };

	const fileMenu = $derived.by((): MenuItem[] => [
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.b8c3484c2b'),
			shortcut: `${mod}+S`,
			action: () => {
				closeMenu();
				onSaveVersion?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.fa9ab7a89e'),
			action: () => {
				closeMenu();
				onToggleVersions?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.98d3f8a309'),
			action: () => {
				closeMenu();
				onImport?.();
			}
		},
		{
			type: 'submenu',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.68f9713f6c'),
			children: [
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.07adff65a2'),
					action: () => {
						closeMenu();
						onExport?.();
					}
				},
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.4d29786d91'),
					action: () => {
						closeMenu();
						onExportCsv?.();
					}
				}
			]
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.c0752220f5'),
			action: () => {
				closeMenu();
				onTrash?.();
			}
		}
	]);

	const editMenu = $derived.by((): MenuItem[] => [
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.761a50c21b'),
			shortcut: `${mod}+Z`,
			action: () => {
				closeMenu();
				onUndo?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.6d966ea104'),
			shortcut: `${mod}+${shift}+Z`,
			action: () => {
				closeMenu();
				onRedo?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.099e1c400f'),
			shortcut: `${mod}+A`,
			action: () => {
				closeMenu();
				onSelectAll?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.8a0643da7f'),
			action: () => {
				closeMenu();
				onClearFormatting?.();
			}
		}
	]);

	const viewMenu = $derived.by((): MenuItem[] => [
		{
			type: 'toggle',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.3628b1cce8'),
			checked: freezeFirstRow,
			action: () => {
				closeMenu();
				onToggleFreezeRow?.();
			}
		}
	]);

	const insertMenu = $derived.by((): MenuItem[] => [
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.f25cfb0790'),
			action: () => {
				closeMenu();
				onInsertRowAbove?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.7c8da60a6d'),
			action: () => {
				closeMenu();
				onInsertRowBelow?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.3f147ed124'),
			action: () => {
				closeMenu();
				onInsertColLeft?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.90a1717b4e'),
			action: () => {
				closeMenu();
				onInsertColRight?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.3071abe1cb'),
			action: () => {
				closeMenu();
				onDeleteRow?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.SheetMenuBar.svelte.3ae3e8a071'),
			action: () => {
				closeMenu();
				onDeleteCol?.();
			}
		}
	]);

	const menus = $derived([
		{ id: 'file', label: $i18nText('context.346689fe3c56680d'), items: fileMenu },
		{ id: 'edit', label: $i18nText('context.e195a91d826988b4'), items: editMenu },
		{ id: 'view', label: $i18nText('context.450f64b69504ecba'), items: viewMenu },
		{ id: 'insert', label: $i18nText('context.6f11cb5242305759'), items: insertMenu }
	]);
</script>

<svelte:window onkeydown={handleKeydown} />

{#if activeMenu}
	<!-- Click-catcher only; Escape closes the menu through the window keydown handler. -->
	<div class="fixed inset-0 z-40" role="presentation" onclick={closeMenu}></div>
{/if}

<div class="menu-bar flex shrink-0 items-center px-2">
	{#each menus as menu (menu.id)}
		<div class="relative">
			<button
				class="menu-trigger"
				class:menu-trigger-active={activeMenu === menu.id}
				onclick={() => openMenu(menu.id)}
				onmouseenter={() => hoverMenu(menu.id)}
			>
				{menu.label}
			</button>

			{#if activeMenu === menu.id}
				<div class="menu-dropdown" style="z-index: 50;">
					{#each menu.items as item}
						{#if item.type === 'separator'}
							<div class="menu-separator"></div>
						{:else if item.type === 'submenu'}
							<div
								class="menu-submenu-trigger"
								role="none"
								onmouseenter={() => (openSubmenu = item.label)}
								onmouseleave={() => (openSubmenu = null)}
							>
								<button
									class="menu-item"
									aria-haspopup="menu"
									aria-expanded={openSubmenu === item.label}
									onclick={() => (openSubmenu = item.label)}
								>
									<span class="menu-check"></span>
									<span class="menu-label">{item.label}</span>
									<span class="menu-shortcut">▸</span>
								</button>
								{#if openSubmenu === item.label}
									<div class="menu-submenu">
										{#each item.children as child}
											{#if child.type === 'action'}
												<button class="menu-item" onclick={child.action}>
													<span class="menu-check"></span>
													<span class="menu-label">{child.label}</span>
												</button>
											{/if}
										{/each}
									</div>
								{/if}
							</div>
						{:else if item.type === 'toggle'}
							<button class="menu-item" onclick={item.action}>
								<span class="menu-check">{item.checked ? '✓' : ''}</span>
								<span class="menu-label">{item.label}</span>
							</button>
						{:else}
							<button
								class="menu-item"
								class:menu-item-disabled={item.disabled}
								onclick={item.disabled ? undefined : item.action}
							>
								<span class="menu-check"></span>
								<span class="menu-label">{item.label}</span>
								{#if item.shortcut}
									<span class="menu-shortcut">{item.shortcut}</span>
								{/if}
							</button>
						{/if}
					{/each}
				</div>
			{/if}
		</div>
	{/each}
</div>

<style>
	.menu-bar {
		height: 24px;
		gap: 0;
		user-select: none;
	}
</style>
