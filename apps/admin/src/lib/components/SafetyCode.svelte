<!--
	The safety code of a member, in the admin portal: an administrator hands keys of shared
	mailboxes and calendars to members, so being sure of a member matters here too. The screen is
	shared with the mail app (@faral/ui); this supplies the portal's lookup and memory.
-->
<script lang="ts">
	import SharedSafetyCode from '@faral/ui/SafetyCode.svelte';
	import { markSafetyCodeChecked, safetyCodeFor } from '$lib/crypto/key-trust.js';

	let { email }: { email: string } = $props();
</script>

<SharedSafetyCode {email} lookup={safetyCodeFor} mark={markSafetyCodeChecked} />
