<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	let {
		direction = 'horizontal',
		onresize
	}: {
		direction?: 'horizontal' | 'vertical';
		onresize: (delta: number) => void;
	} = $props();

	let dragging = $state(false);

	function handlePointerDown(e: PointerEvent) {
		e.preventDefault();
		dragging = true;
		const target = e.currentTarget as HTMLElement;
		target.setPointerCapture(e.pointerId);

		let lastPos = direction === 'horizontal' ? e.clientX : e.clientY;

		function onPointerMove(ev: PointerEvent) {
			const currentPos = direction === 'horizontal' ? ev.clientX : ev.clientY;
			const delta = currentPos - lastPos;
			if (delta !== 0) {
				onresize(delta);
				lastPos = currentPos;
			}
		}

		function onPointerUp() {
			dragging = false;
			target.removeEventListener('pointermove', onPointerMove);
			target.removeEventListener('pointerup', onPointerUp);
		}

		target.addEventListener('pointermove', onPointerMove);
		target.addEventListener('pointerup', onPointerUp);
	}
</script>

<div
	class="flex shrink-0 items-center justify-center transition-colors"
	class:cursor-col-resize={direction === 'horizontal'}
	class:cursor-row-resize={direction === 'vertical'}
	style="
		{direction === 'horizontal' ? 'width: 4px; min-width: 4px;' : 'height: 4px; min-height: 4px;'}
		background-color: {dragging ? 'var(--color-accent)' : 'var(--color-border-primary)'};
	"
	onpointerdown={handlePointerDown}
	role="separator"
	aria-orientation={direction}
	aria-label={$i18nText('web.lib.components.ResizeHandle.svelte.9f5347d2cf')}
>
	<!-- Grip indicator (visible on hover) -->
	<div
		class="rounded-full opacity-0 transition-opacity hover:opacity-100"
		style="
			{direction === 'horizontal' ? 'width: 2px; height: 24px;' : 'width: 24px; height: 2px;'}
			background-color: var(--color-text-tertiary);
		"
	></div>
</div>
