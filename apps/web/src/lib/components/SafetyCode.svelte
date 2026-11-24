<!--
	The safety code under a person's address in the mail app. The screen itself is shared with
	the admin portal (@faral/ui); this supplies the mail app's lookup and memory.
-->
<script lang="ts">
	import SharedSafetyCode from '@faral/ui/SafetyCode.svelte';
	import { markSafetyCodeChecked, safetyCodeFor } from '$lib/kms/key-trust.js';

	let { email }: { email: string } = $props();
</script>

<div class="safety">
	<SharedSafetyCode {email} lookup={safetyCodeFor} mark={markSafetyCodeChecked} />
</div>

<style>
	.safety {
		margin-left: 28px;
	}
</style>
