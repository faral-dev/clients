<!--
	Shows the quiet notice when a key was refused, and carries out "trust again" when the
	user chooses it in the explanation (after asking the person).
-->
<script lang="ts">
	import KeyTrustNotice from '@faral/ui/KeyTrustNotice.svelte';
	import { trustNotice } from '$lib/crypto/trust-notice.svelte.js';
	import { acceptIdentity } from '$lib/crypto/key-trust.js';

	function trustAgain() {
		const refusal = trustNotice.current;
		if (refusal?.code === 'identity-changed' && refusal.newFingerprint) {
			acceptIdentity(refusal.email, refusal.newFingerprint);
		}
		trustNotice.dismiss();
	}
</script>

{#if trustNotice.current && trustNotice.explanation}
	<KeyTrustNotice
		summary={trustNotice.current.message}
		title={trustNotice.explanation.title}
		paragraphs={trustNotice.explanation.paragraphs}
		trustAgainLabel={trustNotice.explanation.trustAgainLabel}
		ontrustagain={trustAgain}
		ondismiss={() => trustNotice.dismiss()}
	/>
{/if}
