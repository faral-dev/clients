<script lang="ts">
	import { onMount } from 'svelte';

	let {
		anchorEl,
		onselect,
		onclose
	}: {
		anchorEl: HTMLElement;
		onselect: (color: string) => void;
		onclose: () => void;
	} = $props();

	let pickerEl = $state<HTMLDivElement | null>(null);
	let top = $state(0);
	let left = $state(0);

	onMount(() => {
		const rect = anchorEl.getBoundingClientRect();
		top = rect.bottom + 4;
		left = Math.max(4, rect.left);
	});

	const colors = [
		[
			'#000000',
			'#434343',
			'#666666',
			'#999999',
			'#b7b7b7',
			'#cccccc',
			'#d9d9d9',
			'#efefef',
			'#f3f3f3',
			'#ffffff'
		],
		[
			'#980000',
			'#ff0000',
			'#ff9900',
			'#ffff00',
			'#00ff00',
			'#00ffff',
			'#4a86e8',
			'#0000ff',
			'#9900ff',
			'#ff00ff'
		],
		[
			'#e6b8af',
			'#f4cccc',
			'#fce5cd',
			'#fff2cc',
			'#d9ead3',
			'#d0e0e3',
			'#c9daf8',
			'#cfe2f3',
			'#d9d2e9',
			'#ead1dc'
		],
		[
			'#dd7e6b',
			'#ea9999',
			'#f9cb9c',
			'#ffe599',
			'#b6d7a8',
			'#a2c4c9',
			'#a4c2f4',
			'#9fc5e8',
			'#b4a7d6',
			'#d5a6bd'
		],
		[
			'#cc4125',
			'#e06666',
			'#f6b26b',
			'#ffd966',
			'#93c47d',
			'#76a5af',
			'#6d9eeb',
			'#6fa8dc',
			'#8e7cc3',
			'#c27ba0'
		],
		[
			'#a61c00',
			'#cc0000',
			'#e69138',
			'#f1c232',
			'#6aa84f',
			'#45818e',
			'#3c78d8',
			'#3d85c6',
			'#674ea7',
			'#a64d79'
		],
		[
			'#85200c',
			'#990000',
			'#b45f06',
			'#bf9000',
			'#38761d',
			'#134f5c',
			'#1155cc',
			'#0b5394',
			'#351c75',
			'#741b47'
		]
	];
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape') onclose();
	}}
/>

<!-- Click-catcher only; Escape closes the picker through the window keydown handler. -->
<div class="fixed inset-0 z-[60]" role="presentation" onclick={onclose}></div>
<div
	bind:this={pickerEl}
	class="fixed z-[61] rounded-lg border p-2 shadow-lg"
	style="top: {top}px; left: {left}px; background-color: var(--color-bg-elevated); border-color: var(--color-border-primary);"
>
	{#each colors as row}
		<div class="flex gap-0.5">
			{#each row as color}
				<button
					type="button"
					class="h-5 w-5 rounded-sm border hover:scale-110"
					style="background-color: {color}; border-color: {color === '#ffffff'
						? '#d1d5db'
						: color};"
					title={color}
					onclick={(e) => {
						e.stopPropagation();
						onselect(color);
						onclose();
					}}
				></button>
			{/each}
		</div>
	{/each}
</div>
