<script lang="ts">
	let {
		width = '100%',
		height = '12px',
		rounded = 'var(--radius-sm)'
	}: { width?: string; height?: string; rounded?: string } = $props();
</script>

<div
	class="shrink-0"
	style="
		width: {width};
		height: {height};
		border-radius: {rounded};
		background-color: var(--color-bg-tertiary);
		animation: pulse 1.5s ease-in-out infinite;
	"
></div>
