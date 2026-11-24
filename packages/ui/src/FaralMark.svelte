<script lang="ts">
	/**
	 * The Faral mark: the gradient F, exactly as supplied in the brand source
	 * (`faral-logo.svg`). Geometry and colours are not to be changed here.
	 *
	 * `id` prefixes the three gradients. Two marks on one page need two different values, or
	 * the second one takes the gradients of the first.
	 */
	let { id = 'faral-mark', class: className = '' }: { id?: string; class?: string } = $props();
</script>

<svg
	class={className}
	xmlns="http://www.w3.org/2000/svg"
	viewBox="0 0 64 64"
	fill="none"
	aria-hidden="true"
>
	<defs>
		<linearGradient id="{id}-a" x1="0" y1="0" x2="1" y2="1">
			<stop stop-color="#7764ff" />
			<stop offset=".48" stop-color="#6251ff" />
			<stop offset="1" stop-color="#aaa5ff" />
		</linearGradient>
		<linearGradient id="{id}-b" x1="0" y1="0" x2="1" y2="1">
			<stop stop-color="#6856ff" />
			<stop offset="1" stop-color="#aaa5ff" />
		</linearGradient>
		<linearGradient id="{id}-c" x1="0" y1="1" x2="1" y2="0">
			<stop stop-color="#aaa5ff" />
			<stop offset="1" stop-color="#5141e8" />
		</linearGradient>
	</defs>
	<path d="M2 36C.5 17 11 3 28 3H63C61 17 51 23 38 23H24C13 23 6 28 2 36Z" fill="url(#{id}-a)" />
	<path
		d="M2 51V46C2 34 10 27 24 27H48C46 38 39 44 28 44H18C10 44 5 47 2 51Z"
		fill="url(#{id}-b)"
	/>
	<path d="M2 61V51C5 47 10 44 18 44H21C19 54 11 60 2 61Z" fill="url(#{id}-c)" />
</svg>
