<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { chat } from '$lib/stores/chat.svelte.js';

	let { onclose }: { onclose: () => void } = $props();

	let name = $state('');
	let topic = $state('');
	let channelType = $state<'public' | 'private' | 'shared'>('public');
	let creating = $state(false);

	async function handleCreate() {
		if (!name.trim()) return;
		creating = true;
		const slug = name
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9-]/g, '-')
			.replace(/-+/g, '-')
			.replace(/^-|-$/g, '');
		const id = await chat.createChannel(slug, name.trim(), topic.trim(), channelType);
		creating = false;
		if (id) onclose();
	}
</script>

<div
	class="relative z-10 w-[400px] rounded-lg border p-5"
	style="
		background-color: var(--color-bg-primary);
		border-color: var(--color-border-primary);
		box-shadow: 0 16px 48px rgba(0,0,0,0.2);
	"
>
	<h2 class="mb-4 text-base font-semibold" style="color: var(--color-text-primary);">
		{$i18nText('web.routes.chat.CreateChannelModal.svelte.33efe3232c')}
	</h2>

	<label class="mb-3 block">
		<span class="mb-1 block text-xs font-medium" style="color: var(--color-text-secondary);"
			>{$i18nText('web.routes.chat.CreateChannelModal.svelte.b7ee2491ab')}</span
		>
		<input
			type="text"
			bind:value={name}
			class="w-full rounded border bg-transparent px-3 py-2 text-sm outline-none"
			style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
			placeholder={$i18nText('web.routes.chat.CreateChannelModal.svelte.88d518ade6')}
			{@attach (el) => el.focus()}
			onkeydown={(e) => {
				if (e.key === 'Enter') handleCreate();
				if (e.key === 'Escape') onclose();
			}}
		/>
	</label>

	<label class="mb-3 block">
		<span class="mb-1 block text-xs font-medium" style="color: var(--color-text-secondary);"
			>{$i18nText('web.routes.chat.CreateChannelModal.svelte.6ff1fea49c')}</span
		>
		<input
			type="text"
			bind:value={topic}
			class="w-full rounded border bg-transparent px-3 py-2 text-sm outline-none"
			style="border-color: var(--color-border-primary); color: var(--color-text-primary);"
			placeholder={$i18nText('web.routes.chat.CreateChannelModal.svelte.0dba5db1ee')}
		/>
	</label>

	<div class="mb-4 flex flex-col gap-2">
		<label
			class="flex cursor-pointer items-center gap-1.5 text-sm"
			style="color: var(--color-text-secondary);"
		>
			<input type="radio" bind:group={channelType} value="public" />
			<span>{$i18nText('channel.description.5')}</span>
		</label>
		<label
			class="flex cursor-pointer items-center gap-1.5 text-sm"
			style="color: var(--color-text-secondary);"
		>
			<input type="radio" bind:group={channelType} value="private" />
			<span>{$i18nText('channel.description.6')}</span>
		</label>
		<label
			class="flex cursor-pointer items-center gap-1.5 text-sm"
			style="color: var(--color-text-secondary);"
		>
			<input type="radio" bind:group={channelType} value="shared" />
			<span>{$i18nText('channel.description.7')}</span>
		</label>
	</div>

	<div class="flex justify-end gap-2">
		<button
			type="button"
			onclick={onclose}
			class="cursor-pointer rounded px-4 py-2 text-sm"
			style="color: var(--color-text-secondary);"
		>
			{$i18nText('web.routes.chat.CreateChannelModal.svelte.eb8a6245e8')}
		</button>
		<button
			type="button"
			onclick={handleCreate}
			disabled={!name.trim() || creating}
			class="cursor-pointer rounded px-4 py-2 text-sm font-medium disabled:opacity-50"
			style="
				background-color: var(--color-accent);
				color: var(--color-text-inverse);
			"
		>
			{creating ? $i18nText('context.723f22793a24ab34') : $i18nText('context.930e08978a34dea3')}
		</button>
	</div>
</div>
