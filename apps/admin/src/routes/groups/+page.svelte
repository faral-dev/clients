<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import Groups from '$lib/components/Groups.svelte';
</script>

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.groups.page.svelte.2066f98996')}
		description={$i18nText('admin.routes.groups.page.svelte.5b1d2f238d')}
	/>
	<Groups />
</div>
