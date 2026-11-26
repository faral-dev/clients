<!--
	The notice for an organization whose key has one holder and no recovery phrase. With one
	holder the organization key is lost when that person loses the password and the personal
	recovery phrase. The notice gives both ways out: a recovery phrase (the owner makes it)
	and a second administrator. It is gone with a phrase, or with a second holder.
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';
	import { onMount } from 'svelte';
	import { session } from '$lib/stores/session.svelte.js';
	import { orgOwnership } from '$lib/stores/org-ownership.svelte.js';

	onMount(() => {
		if (session.isAdmin) void orgOwnership.refresh();
	});
</script>

{#if session.isAdmin && orgOwnership.needsAttention}
	<aside class="phrase-notice" role="status" aria-labelledby="phrase-notice-title">
		<p id="phrase-notice-title" class="phrase-notice-title">
			{$i18nText('admin.orgPhrase.notice.title')}
		</p>
		<p class="phrase-notice-text">
			{session.isOwner
				? $i18nText('admin.orgPhrase.notice.owner')
				: $i18nText('admin.orgPhrase.notice.admin')}
		</p>
		<p class="phrase-notice-links">
			{#if session.isOwner}
				<a href="/settings#org-recovery-phrase">{$i18nText('admin.orgPhrase.notice.makeLink')}</a>
			{/if}
			<a href="/invites">{$i18nText('admin.orgPhrase.notice.inviteLink')}</a>
		</p>
	</aside>
{/if}

<style>
	.phrase-notice {
		margin: 16px 24px 0;
		padding: 12px 16px;
		border: 1px solid var(--color-border-primary);
		border-left: 3px solid var(--color-accent);
		border-radius: var(--radius-md);
		background-color: var(--color-bg-elevated);
	}

	.phrase-notice-title {
		margin: 0 0 4px;
		font-size: 13px;
		font-weight: 600;
		color: var(--color-text-primary);
	}

	.phrase-notice-text {
		margin: 0 0 8px;
		font-size: 13px;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.phrase-notice-links {
		margin: 0;
		display: flex;
		flex-wrap: wrap;
		gap: 16px;
		font-size: 13px;
	}

	.phrase-notice-links a {
		color: var(--color-accent);
		font-weight: 500;
		text-decoration: underline;
	}

	.phrase-notice-links a:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
</style>
