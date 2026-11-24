<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import Applications from '$lib/components/Applications.svelte';
</script>

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.applications.page.svelte.0325ae9cf4')}
		description={$i18nText('admin.routes.applications.page.svelte.e941bed879')}
	/>
	<Applications />
</div>
