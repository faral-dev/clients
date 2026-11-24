<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, onDestroy } from 'svelte';
	import { ICON_CLOSE, ICON_DOWNLOAD } from '$lib/icons.js';
	import { saveFile } from '$lib/utils/platform.js';

	let visible = $state(false);
	let fileUrl = $state('');
	let mimeType = $state('');
	let fileName = $state('');

	function handleViewFile(e: Event) {
		const { url, mimeType: mime, fileName: name } = (e as CustomEvent).detail;
		fileUrl = url;
		mimeType = mime;
		fileName = name;
		visible = true;
	}

	function close() {
		visible = false;
		if (fileUrl) {
			URL.revokeObjectURL(fileUrl);
			fileUrl = '';
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape' && visible) close();
	}

	function handleDownload() {
		if (fileUrl) saveFile(fileUrl, fileName);
	}

	onMount(() => {
		window.addEventListener('faral:view-file', handleViewFile);
	});

	onDestroy(() => {
		window.removeEventListener('faral:view-file', handleViewFile);
	});
</script>

<svelte:window onkeydown={handleKeydown} />

{#if visible}
	<div class="fixed inset-0 z-[9999] flex flex-col" style="background-color: rgba(0,0,0,0.9);">
		<!-- Header -->
		<div class="flex h-12 shrink-0 items-center justify-between px-4">
			<span class="truncate text-sm font-medium text-white">{fileName}</span>
			<div class="flex items-center gap-2">
				<button
					onclick={handleDownload}
					class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full hover:bg-white/10"
					title={$i18nText('web.lib.components.FileViewer.svelte.a0467c35d7')}
				>
					<svg
						class="h-5 w-5 text-white"
						fill="none"
						stroke="currentColor"
						stroke-width="1.6"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DOWNLOAD} />
					</svg>
				</button>
				<button
					onclick={close}
					class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full hover:bg-white/10"
					title={$i18nText('web.lib.components.FileViewer.svelte.e057cdec13')}
				>
					<svg
						class="h-5 w-5 text-white"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
					</svg>
				</button>
			</div>
		</div>

		<!-- Content -->
		<div class="flex flex-1 items-center justify-center overflow-auto p-4">
			{#if mimeType.startsWith('image/')}
				<img src={fileUrl} alt={fileName} class="max-h-full max-w-full object-contain" />
			{:else if mimeType === 'application/pdf'}
				<embed src={fileUrl} type="application/pdf" class="h-full w-full rounded" />
			{:else if mimeType.startsWith('video/')}
				<video src={fileUrl} controls class="max-h-full max-w-full">
					<track kind="captions" />
				</video>
			{:else if mimeType.startsWith('audio/')}
				<audio src={fileUrl} controls></audio>
			{:else if mimeType.startsWith('text/')}
				<iframe src={fileUrl} title={fileName} sandbox="" class="h-full w-full rounded bg-white"
				></iframe>
			{:else}
				<div class="text-center text-white">
					<p class="mb-2 text-lg">{$i18nText('web.lib.components.FileViewer.svelte.3e9c84db07')}</p>
					<p class="text-sm opacity-60">{mimeType}</p>
				</div>
			{/if}
		</div>
	</div>
{/if}
