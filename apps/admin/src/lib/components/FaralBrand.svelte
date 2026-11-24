<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import FaralMark from '@faral/ui/FaralMark.svelte';
</script>

<a
	class="admin-brand"
	href="/"
	aria-label={$i18nText('admin.lib.components.FaralBrand.svelte.1039ca3136')}
>
	<FaralMark id="admin-mark" class="h-6 w-6 shrink-0" />
	<span class="text-base font-bold tracking-tight" style="color: var(--color-brand);">
		{$i18nText('admin.lib.components.FaralBrand.svelte.206f74f8bd')}
	</span>
</a>
