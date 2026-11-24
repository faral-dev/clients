<script lang="ts">
  import { t, type MessageId } from './index';
  let { id }: { id: MessageId } = $props();
  // Only emphasis is supported. All other content remains escaped Svelte text.
  const parts = $derived($t(id).split(/(<strong>[^]*?<\/strong>)/g));
</script>

{#each parts as part}
  {#if part.startsWith('<strong>') && part.endsWith('</strong>')}
    <strong>{part.slice(8, -9)}</strong>
  {:else}
    {part}
  {/if}
{/each}
