<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, onDestroy } from 'svelte';
	import { ICON_CLOSE } from '$lib/icons.js';

	let open = $state(false);

	function handleToggle() {
		open = !open;
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && open) {
			e.preventDefault();
			open = false;
		}
	}

	onMount(() => {
		window.addEventListener('toggle-shortcuts-modal', handleToggle);
		window.addEventListener('keydown', handleKeydown);
	});

	onDestroy(() => {
		if (typeof window !== 'undefined') {
			window.removeEventListener('toggle-shortcuts-modal', handleToggle);
			window.removeEventListener('keydown', handleKeydown);
		}
	});

	interface ShortcutGroup {
		title: string;
		shortcuts: { keys: string[]; desc: string }[];
	}

	let { groups: customGroups }: { groups?: ShortcutGroup[] } = $props();

	const defaultGroups: ShortcutGroup[] = $derived([
		{
			title: $i18nText('web.lib.components.ShortcutsModal.svelte.4c1ab7fa46'),
			shortcuts: [
				{ keys: ['j'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.f59537a67b') },
				{ keys: ['k'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.21d8fbbe50') },
				{ keys: ['Enter'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.82cf845a4e') },
				{ keys: ['Esc'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.be7824dd8b') }
			]
		},
		{
			title: $i18nText('web.lib.components.ShortcutsModal.svelte.8e617fb7de'),
			shortcuts: [
				{
					keys: ['g', 'i'],
					desc: $i18nText('web.lib.components.ShortcutsModal.svelte.7832525907')
				},
				{
					keys: ['g', 's'],
					desc: $i18nText('web.lib.components.ShortcutsModal.svelte.3e0d294a78')
				},
				{
					keys: ['g', 'd'],
					desc: $i18nText('web.lib.components.ShortcutsModal.svelte.c8fd3d4100')
				},
				{ keys: ['g', 't'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.2f81eba421') }
			]
		},
		{
			title: $i18nText('web.lib.components.ShortcutsModal.svelte.6025c5b102'),
			shortcuts: [
				{ keys: ['c'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.44f3c1367c') },
				{ keys: ['r'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.1b9d5f9da7') },
				{ keys: ['a'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.c65901214b') },
				{ keys: ['f'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.d125ad36dc') },
				{ keys: ['e'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.1f429c2919') },
				{ keys: ['#'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.5db7c024e1') },
				{ keys: ['/'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.9f4511941c') },
				{ keys: ['?'], desc: $i18nText('web.lib.components.ShortcutsModal.svelte.f4eccc4492') }
			]
		}
	]);
</script>

{#if open}
	<!-- Backdrop -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center"
		style="background-color: var(--color-bg-overlay);"
		onclick={() => (open = false)}
		onkeydown={(e) => e.key === 'Enter' && (open = false)}
		role="button"
		tabindex="-1"
	>
		<!-- Modal -->
		<div
			class="w-full max-w-lg rounded-xl border p-6"
			style="
				background-color: var(--color-bg-elevated);
				border-color: var(--color-border-primary);
				box-shadow: var(--shadow-lg);
				animation: slideUp 150ms ease;
			"
			onclick={(e) => e.stopPropagation()}
			onkeydown={(e) => e.stopPropagation()}
			role="dialog"
			aria-label={$i18nText('web.lib.components.ShortcutsModal.svelte.c300d95e76')}
			tabindex="-1"
		>
			<!-- Header -->
			<div class="mb-4 flex items-center justify-between">
				<h2 class="text-lg font-semibold" style="color: var(--color-text-primary);">
					{$i18nText('web.lib.components.ShortcutsModal.svelte.66a3f99c43')}
				</h2>
				<button
					onclick={() => (open = false)}
					class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
					style="color: var(--color-text-tertiary);"
					aria-label={$i18nText('web.lib.components.ShortcutsModal.svelte.c72d71d29e')}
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

			<!-- Groups -->
			<div class="grid grid-cols-1 gap-6 sm:grid-cols-2">
				{#each customGroups ?? defaultGroups as group}
					<div>
						<h3
							class="mb-2 text-[11px] font-semibold uppercase tracking-wider"
							style="color: var(--color-text-tertiary);"
						>
							{group.title}
						</h3>
						<div class="space-y-1.5">
							{#each group.shortcuts as shortcut}
								<div class="flex items-center justify-between text-sm">
									<span style="color: var(--color-text-secondary);">{shortcut.desc}</span>
									<div class="flex gap-1">
										{#each shortcut.keys as key}
											<kbd
												class="inline-flex h-6 min-w-[1.5rem] items-center justify-center rounded border px-1.5 text-xs font-medium"
												style="
													background-color: var(--color-bg-secondary);
													border-color: var(--color-border-primary);
													color: var(--color-text-primary);
												"
											>
												{key}
											</kbd>
										{/each}
									</div>
								</div>
							{/each}
						</div>
					</div>
				{/each}
			</div>
		</div>
	</div>
{/if}
