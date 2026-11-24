<!--
	Shows the quiet notice when a key was refused, and carries out "trust again" when the
	user chooses it in the explanation (after asking the person).
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import KeyTrustNotice from '@faral/ui/KeyTrustNotice.svelte';
	import { trustNotice } from '$lib/kms/trust-notice.svelte.js';
	import { acceptIdentity, safetyCodeFor } from '$lib/kms/key-trust.js';
	import { invalidateCachedKey } from '$lib/vault/keys.js';

	// For an account that looks different, the explanation also gives the safety code the two
	// people can compare: it is what makes "ask them" something they can actually check.
	let safetyLine = $state('');
	let safetyFor: unknown = null;

	async function loadSafetyCode(refusal: NonNullable<typeof trustNotice.current>) {
		safetyFor = refusal;
		safetyLine = '';
		if (refusal.code !== 'identity-changed') return;
		try {
			const found = await safetyCodeFor(refusal.email);
			if (safetyFor === refusal && found.status !== 'none') {
				safetyLine = $i18nText('dynamic.00f8c2ca4056cabb', {
					p0: String(found.code),
					p1: String(refusal.email)
				});
			}
		} catch {
			// The explanation stands without it.
		}
	}

	// Looked up when a refusal arrives, not while the screen is drawn.
	$effect(() => {
		const refusal = trustNotice.current;
		if (refusal && safetyFor !== refusal) void loadSafetyCode(refusal);
	});

	const shownParagraphs = $derived(
		trustNotice.explanation
			? safetyLine
				? [...trustNotice.explanation.paragraphs, safetyLine]
				: trustNotice.explanation.paragraphs
			: []
	);

	function trustAgain() {
		const refusal = trustNotice.current;
		if (refusal?.code === 'identity-changed' && refusal.newFingerprint) {
			acceptIdentity(refusal.email, refusal.newFingerprint);
			// A recipient that was blocked is looked up again, now against the new identity.
			invalidateCachedKey(refusal.email);
		}
		trustNotice.dismiss();
	}
</script>

{#if trustNotice.current && trustNotice.explanation}
	<KeyTrustNotice
		summary={trustNotice.current.message}
		title={trustNotice.explanation.title}
		paragraphs={shownParagraphs}
		trustAgainLabel={trustNotice.explanation.trustAgainLabel}
		openExplanation={trustNotice.explaining}
		ontrustagain={trustAgain}
		ondismiss={() => trustNotice.dismiss()}
	/>
{/if}
