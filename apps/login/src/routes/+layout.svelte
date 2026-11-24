<script lang="ts">
	import LanguageSetting from '@faral/i18n/LanguageSetting.svelte';
	import LanguageProvider from '@faral/i18n/LanguageProvider.svelte';
	import '../app.css';
	let { children } = $props();
</script>

<LanguageProvider />

<div style="padding: 1rem; display: flex; justify-content: flex-end">
	<LanguageSetting compact />
</div>
{@render children()}
