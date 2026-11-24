<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import SharedResources from '$lib/components/SharedResources.svelte';
	import PersonalMailboxes from '$lib/components/PersonalMailboxes.svelte';
</script>

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.shared.resources.page.svelte.fc52d6d9ce')}
		description={$i18nText('admin.routes.shared.resources.page.svelte.94554eddea')}
	/>
	<SharedResources />
	<PersonalMailboxes />
</div>
