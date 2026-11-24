<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import type { Editor } from '@tiptap/core';
	import { browser } from '$app/env';
	import { onMount, onDestroy } from 'svelte';
	import { toast } from '$lib/stores/toast.svelte.js';

	let {
		editor = null,
		hidden = false,
		onNewDocument,
		onSaveVersion,
		onToggleVersions,
		onPrint,
		onTrash,
		outlineOpen = false,
		onToggleOutline,
		onZoomIn,
		onZoomOut,
		onZoomReset,
		pageSizeId = 'a4',
		pageSizes = [] as { id: string; label: string }[],
		onSetPageSize,
		marginPresetId = 'normal',
		marginPresets = [] as { id: string; label: string }[],
		onSetMarginPreset,
		documentTitle = 'Document'
	}: {
		editor?: Editor | null;
		hidden?: boolean;
		onNewDocument?: () => void;
		onSaveVersion?: () => void;
		onToggleVersions?: () => void;
		onPrint?: () => void;
		onTrash?: () => void;
		outlineOpen?: boolean;
		onToggleOutline?: () => void;
		onZoomIn?: () => void;
		onZoomOut?: () => void;
		onZoomReset?: () => void;
		pageSizeId?: string;
		pageSizes?: { id: string; label: string }[];
		onSetPageSize?: (id: string) => void;
		marginPresetId?: string;
		marginPresets?: { id: string; label: string }[];
		onSetMarginPreset?: (id: string) => void;
		documentTitle?: string;
	} = $props();

	const isMac = browser && navigator.platform.includes('Mac');
	const mod = isMac ? '⌘' : 'Ctrl';
	const shift = isMac ? '⇧' : 'Shift';

	// Menu state
	let activeMenu = $state<string | null>(null);

	function openMenu(name: string) {
		activeMenu = activeMenu === name ? null : name;
	}

	function hoverMenu(name: string) {
		if (activeMenu !== null) activeMenu = name;
	}

	function closeMenu() {
		activeMenu = null;
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') closeMenu();
	}

	// Menu item types
	type MenuItem =
		| { type: 'action'; label: string; shortcut?: string; action: () => void; disabled?: boolean }
		| { type: 'toggle'; label: string; shortcut?: string; checked: boolean; action: () => void }
		| { type: 'submenu'; label: string; children: MenuItem[] }
		| { type: 'separator' };

	let openSubmenu = $state<string | null>(null);

	// Menu definitions
	const fileMenu = $derived.by((): MenuItem[] => [
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.2b14197e1f'),
			action: () => {
				closeMenu();
				onNewDocument?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.ca81ea0d9f'),
			shortcut: `${mod}+S`,
			action: () => {
				closeMenu();
				onSaveVersion?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.4bdbaf2bc2'),
			action: () => {
				closeMenu();
				onToggleVersions?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'submenu',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.3c2da6cd87'),
			children: [
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.MenuBar.svelte.b7ba741661'),
					action: () => {
						closeMenu();
						downloadAs('docx');
					}
				},
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.MenuBar.svelte.556dde823b'),
					action: () => {
						closeMenu();
						downloadAs('html');
					}
				},
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.MenuBar.svelte.cfd2252577'),
					action: () => {
						closeMenu();
						downloadAs('txt');
					}
				},
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.MenuBar.svelte.049242b7ac'),
					action: () => {
						closeMenu();
						downloadAs('md');
					}
				}
			]
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.41f694fa53'),
			shortcut: `${mod}+P`,
			action: () => {
				closeMenu();
				onPrint?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.be4ed30610'),
			action: () => {
				closeMenu();
				onTrash?.();
			}
		}
	]);

	function fileName(ext: string): string {
		return `${documentTitle.replace(/[/\\?%*:|"<>]/g, '-')}.${ext}`;
	}

	async function downloadAs(format: string) {
		if (!editor) return;

		if (format === 'docx') {
			await downloadAsDocx();
			return;
		}

		let content = '';
		let mime = 'text/plain';

		if (format === 'html') {
			const html = editor.getHTML();
			content = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${documentTitle}</title></head><body>${html}</body></html>`;
			mime = 'text/html';
		} else if (format === 'txt') {
			content = editor.getText();
		} else if (format === 'md') {
			content = editor.getText();
		}

		triggerDownload(new Blob([content], { type: mime }), fileName(format));
	}

	async function downloadAsDocx() {
		if (!editor) return;
		try {
			const [{ documentToDocx }, { imageForExport }] = await Promise.all([
				import('./docx-export.js'),
				import('./encrypted-image.js')
			]);
			const { blob, missingImages } = await documentToDocx(editor.state.doc, imageForExport);
			triggerDownload(blob, fileName('docx'));
			if (missingImages > 0) {
				toast.error(
					missingImages === 1
						? $i18nText('context.1c32d20e7912bb04')
						: $i18nText('dynamic.967b57c3054f08bc', { p0: String(missingImages) })
				);
			}
		} catch (err) {
			console.error('Failed to export as .docx', err);
			toast.error($i18nText('web.routes.docs.id.MenuBar.svelte.9244217822'));
		}
	}

	function triggerDownload(blob: Blob, filename: string) {
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);
	}

	const editMenu = $derived.by((): MenuItem[] => [
		{
			type: 'action',
			label: 'Undo',
			shortcut: `${mod}+Z`,
			action: () => {
				closeMenu();
				editor?.chain().focus().undo().run();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.81672214f0'),
			shortcut: `${mod}+${shift}+Z`,
			action: () => {
				closeMenu();
				editor?.chain().focus().redo().run();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.1c9aa519a3'),
			shortcut: `${mod}+A`,
			action: () => {
				closeMenu();
				editor?.chain().focus().selectAll().run();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.6d552a56f6'),
			shortcut: `${mod}+\\`,
			action: () => {
				closeMenu();
				editor?.chain().focus().clearNodes().unsetAllMarks().run();
			}
		}
	]);

	const viewMenu = $derived.by((): MenuItem[] => [
		{
			type: 'toggle',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.c276e4ec8f'),
			checked: outlineOpen,
			action: () => {
				closeMenu();
				onToggleOutline?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.45d3ed0041'),
			shortcut: `${mod}+=`,
			action: () => {
				closeMenu();
				onZoomIn?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.de38d61359'),
			shortcut: `${mod}+-`,
			action: () => {
				closeMenu();
				onZoomOut?.();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.941d4880cc'),
			shortcut: `${mod}+0`,
			action: () => {
				closeMenu();
				onZoomReset?.();
			}
		},
		{ type: 'separator' },
		{
			type: 'submenu',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.52b0a74df2'),
			children: pageSizes.map((ps) => ({
				type: 'toggle' as const,
				label: ps.label,
				checked: ps.id === pageSizeId,
				action: () => {
					closeMenu();
					onSetPageSize?.(ps.id);
				}
			}))
		},
		{
			type: 'submenu',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.3d70cb33f3'),
			children: marginPresets.map((mp) => ({
				type: 'toggle' as const,
				label: mp.label,
				checked: mp.id === marginPresetId,
				action: () => {
					closeMenu();
					onSetMarginPreset?.(mp.id);
				}
			}))
		},
		{ type: 'separator' },
		{
			type: 'submenu',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.3ffa815a18'),
			children: [
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.MenuBar.svelte.c60857dda4'),
					action: () => {
						closeMenu();
						editor?.chain().focus().setLineHeight('1').run();
					}
				},
				{
					type: 'action',
					label: '1.15',
					action: () => {
						closeMenu();
						editor?.chain().focus().setLineHeight('1.15').run();
					}
				},
				{
					type: 'action',
					label: '1.5',
					action: () => {
						closeMenu();
						editor?.chain().focus().setLineHeight('1.5').run();
					}
				},
				{
					type: 'action',
					label: $i18nText('web.routes.docs.id.MenuBar.svelte.4474bf8cad'),
					action: () => {
						closeMenu();
						editor?.chain().focus().setLineHeight('2').run();
					}
				}
			]
		}
	]);

	const insertMenu: MenuItem[] = $derived([
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.8086ec4236'),
			shortcut: `${mod}+Enter`,
			action: () => {
				closeMenu();
				editor?.commands.setPageBreak();
			}
		},
		{
			type: 'action',
			label: $i18nText('web.routes.docs.id.MenuBar.svelte.afb8fae7f7'),
			action: () => {
				closeMenu();
				editor?.chain().focus().setHorizontalRule().run();
			}
		}
	]);

	const menus = $derived([
		{ id: 'file', label: $i18nText('context.91d7ebc5ec01910b'), items: fileMenu },
		{ id: 'edit', label: $i18nText('context.77ebe28961043978'), items: editMenu },
		{ id: 'view', label: $i18nText('context.94fab0a279d934d9'), items: viewMenu },
		{ id: 'insert', label: $i18nText('context.f50bed0f9dff3083'), items: insertMenu }
	]);

	// Listen for native menu download events (forwarded from Tauri OS menu)
	function handleNativeDownload(e: Event) {
		const format = (e as CustomEvent).detail;
		if (format) downloadAs(format);
	}
	onMount(() => window.addEventListener('faral:download', handleNativeDownload));
	onDestroy(() => window.removeEventListener('faral:download', handleNativeDownload));
</script>

<svelte:window onkeydown={handleKeydown} />

{#if activeMenu}
	<!-- Backdrop to catch clicks outside -->
	<!-- Click-catcher only; Escape closes the menu through the window keydown handler. -->
	<div class="fixed inset-0 z-40" role="presentation" onclick={closeMenu}></div>
{/if}

<div class="menu-bar flex shrink-0 items-center px-2" class:hidden>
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
											{#if child.type === 'separator'}
												<div class="menu-separator"></div>
											{:else if child.type === 'toggle'}
												<button class="menu-item" onclick={child.action}>
													<span class="menu-check">{child.checked ? '✓' : ''}</span>
													<span class="menu-label">{child.label}</span>
												</button>
											{:else if child.type === 'action'}
												<button
													class="menu-item"
													class:menu-item-disabled={child.disabled}
													onclick={child.disabled ? undefined : child.action}
												>
													<span class="menu-check"></span>
													<span class="menu-label">{child.label}</span>
													{#if child.shortcut}
														<span class="menu-shortcut">{child.shortcut}</span>
													{/if}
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
								{#if item.shortcut}
									<span class="menu-shortcut">{item.shortcut}</span>
								{/if}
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

	:global(.menu-trigger) {
		padding: 1px 8px;
		font-size: 13px;
		color: var(--color-text-secondary);
		border: none;
		background: transparent;
		border-radius: 3px;
		cursor: pointer;
		line-height: 1.3;
	}
	:global(.menu-trigger:hover) {
		background-color: var(--color-bg-hover);
		color: var(--color-text-primary);
	}
	:global(.menu-trigger-active) {
		background-color: var(--color-accent-subtle);
		color: var(--color-text-primary);
	}

	:global(.menu-dropdown) {
		position: absolute;
		top: 100%;
		left: 0;
		min-width: 260px;
		padding: 4px 0;
		border-radius: 8px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
	}
	:global([data-theme='dark'] .menu-dropdown) {
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
	}

	:global(.menu-item) {
		display: flex;
		align-items: center;
		width: 100%;
		padding: 0 12px;
		height: 30px;
		font-size: 13px;
		color: var(--color-text-primary);
		border: none;
		background: transparent;
		cursor: pointer;
		text-align: left;
		gap: 0;
	}
	:global(.menu-item:hover) {
		background-color: var(--color-bg-hover);
	}
	:global(.menu-item-disabled) {
		color: var(--color-text-tertiary);
		cursor: default;
	}
	:global(.menu-item-disabled:hover) {
		background: transparent;
	}

	:global(.menu-check) {
		width: 20px;
		flex-shrink: 0;
		font-size: 12px;
		text-align: center;
	}

	:global(.menu-label) {
		flex: 1;
		min-width: 0;
	}

	:global(.menu-shortcut) {
		flex-shrink: 0;
		margin-left: 24px;
		font-size: 12px;
		color: var(--color-text-tertiary);
	}

	:global(.menu-separator) {
		height: 1px;
		margin: 4px 8px;
		background-color: var(--color-border-subtle);
	}

	/* Submenu */
	:global(.menu-submenu-trigger) {
		position: relative;
	}
	:global(.menu-submenu) {
		position: absolute;
		left: 100%;
		top: -4px;
		min-width: 200px;
		padding: 4px 0;
		border-radius: 8px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
	}
	:global([data-theme='dark'] .menu-submenu) {
		box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
	}

	@media (max-width: 768px) {
		/* Compact toolbar: horizontal scroll, hide non-essential items */
		:global(.menu-bar) {
			overflow-x: auto;
			-webkit-overflow-scrolling: touch;
			flex-wrap: nowrap !important;
			gap: 2px;
		}

		:global(.menu-bar button),
		:global(.menu-bar [role='button']) {
			min-height: var(--mobile-touch-target-sm, 36px);
			min-width: var(--mobile-touch-target-sm, 36px);
		}

		/* Hide less-used menus on mobile to save space */
		:global(.menu-bar > :nth-child(n + 6):not(:last-child)) {
			display: none;
		}
	}
</style>
