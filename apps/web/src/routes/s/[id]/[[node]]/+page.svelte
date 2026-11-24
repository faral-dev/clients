<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { afterNavigate, goto } from '$app/navigation';
	import { getLinkInfo, LinkError, LinkViewer, type LinkedItem } from '$lib/links/link-viewer.js';
	import {
		forgetIkm,
		savedIkm,
		savedPath,
		saveIkm,
		savePath,
		takeSecret,
		type Crumb
	} from '$lib/links/link-session.js';
	import { imageRefs, renderDocument } from '$lib/links/doc-render.js';
	import { linkIkm, passphraseHash } from '$lib/vault/link-crypto.js';
	import { fromBase64 } from '$lib/vault/key-wrap.js';
	import { canPreview, saveFile, viewFile } from '$lib/utils/platform.js';
	import { ICON_DOWNLOAD, ICON_FOLDER, ICON_LOCK, getFileIcon } from '$lib/icons.js';

	// A Drive link, opened by someone without an account (drive-key-tree, phase 6). The secret in
	// the URL fragment never reaches the server; the page takes it, removes it from the address bar,
	// and keeps it for this tab only, with the folder it shows in the path, so a refresh comes back
	// to the same place.

	type View = 'loading' | 'incomplete' | 'unavailable' | 'gone' | 'passphrase' | 'ready' | 'error';

	const linkId = page.params.id ?? '';
	let view = $state<View>('loading');
	let message = $state('');
	let viewer = $state<LinkViewer | null>(null);
	let current = $state<LinkedItem | null>(null);
	let items = $state<LinkedItem[]>([]);
	let path = $state<Crumb[]>([]);
	let docHtml = $state<string | null>(null);
	let docNote = $state('');
	let passphrase = $state('');
	let unlocking = $state(false);
	let busy = $state<string | null>(null);
	let secret: Uint8Array | null = null;
	let objectUrls: string[] = [];

	const SHEET = new Set(['application/vnd.faral.sheet']);
	const DOC = new Set(['application/vnd.faral.doc']);
	const isSheet = (i: LinkedItem) => SHEET.has(i.mime_type) || i.name.endsWith('.fxls');
	const isDoc = (i: LinkedItem) => DOC.has(i.mime_type) || i.name.endsWith('.fdoc');

	onMount(() => {
		void start();
		return () => objectUrls.forEach((u) => URL.revokeObjectURL(u));
	});

	afterNavigate((nav) => {
		if (nav.type !== 'enter' && viewer) void show(page.params.node ?? null);
	});

	async function start() {
		secret = takeSecret(linkId);
		if (!secret) {
			view = 'incomplete';
			return;
		}
		try {
			const kept = savedIkm(linkId);
			if (kept) {
				try {
					await openWith(kept);
					return;
				} catch (err) {
					if (!(err instanceof LinkError && err.status === 401)) throw err;
					forgetIkm(linkId);
				}
			}
			const info = await getLinkInfo(linkId);
			if (info.needs_passphrase) {
				view = 'passphrase';
				return;
			}
			await openWith(linkIkm(secret));
		} catch (err) {
			fail(err);
		}
	}

	async function openWith(ikm: Uint8Array<ArrayBuffer>) {
		viewer = await LinkViewer.open(linkId, ikm);
		saveIkm(linkId, ikm);
		await show(page.params.node ?? null);
		view = 'ready';
	}

	async function unlock() {
		if (!secret || !passphrase.trim() || unlocking) return;
		unlocking = true;
		message = '';
		try {
			const info = await getLinkInfo(linkId);
			if (!info.kdf_salt || !info.kdf_params) throw new LinkError(404, 'link unavailable');
			const hash = await passphraseHash(passphrase, fromBase64(info.kdf_salt), info.kdf_params);
			await openWith(linkIkm(secret, hash));
			passphrase = '';
		} catch (err) {
			if (err instanceof LinkError && err.status === 401)
				message = $i18nText('web.routes.s.id.node.page.svelte.d717a476ac');
			else fail(err);
		} finally {
			unlocking = false;
		}
	}

	function fail(err: unknown) {
		if (err instanceof LinkError) {
			if (err.status === 404) {
				view = 'unavailable';
				return;
			}
			if (err.status === 410) {
				view = 'gone';
				message =
					err.message === 'link revoked'
						? $i18nText('web.routes.s.id.node.page.svelte.056dc28e00')
						: err.message === 'download limit reached'
							? $i18nText('web.routes.s.id.node.page.svelte.5e84cff125')
							: $i18nText('web.routes.s.id.node.page.svelte.b0bcfb3503');
				return;
			}
			if (err.status === 429) {
				view = 'passphrase';
				message = $i18nText('share.retryAfter', { count: err.retryAfter ?? 1 });
				return;
			}
		}
		view = 'error';
		message =
			err instanceof Error && err.message
				? err.message
				: $i18nText('web.routes.s.id.node.page.svelte.27299d0f25');
	}

	async function show(nodeId: string | null) {
		const v = viewer;
		if (!v) return;
		try {
			const target = nodeId ? await v.node(nodeId) : v.root;
			current = target;
			docHtml = null;
			docNote = '';
			items = target.is_folder ? await v.children(target.id) : [];
			if (target.id === v.root.id) {
				path = [];
			} else {
				const kept = savedPath(linkId);
				const at = kept.findIndex((c) => c.id === target.id);
				path = at >= 0 ? kept.slice(0, at + 1) : [{ id: target.id, name: target.name }];
			}
			savePath(linkId, path);
			if (!target.is_folder && isDoc(target)) await openDoc(target);
			if (!target.is_folder && isSheet(target))
				docNote = $i18nText('web.routes.s.id.node.page.svelte.4229ef521c');
		} catch (err) {
			fail(err);
		}
	}

	async function openDoc(item: LinkedItem) {
		const v = viewer!;
		const content = await v.readDocument(item);
		const images = new Map<string, string>();
		for (const [ref, mime] of imageRefs(content as never)) {
			const imageId = ref.split('/')[1];
			if (!imageId) continue;
			try {
				const url = await v.documentImage(item.id, imageId, mime);
				objectUrls.push(url);
				images.set(ref, url);
			} catch {
				/* an image that can't be read is left out */
			}
		}
		docHtml = renderDocument(content, images);
	}

	async function enter(item: LinkedItem) {
		if (item.is_folder || isDoc(item) || isSheet(item)) {
			savePath(linkId, [...path, { id: item.id, name: item.name }]);
			await goto(`/s/${linkId}/${item.id}`);
			return;
		}
		await download(item, true);
	}

	async function download(item: LinkedItem, preview = false) {
		if (!viewer) return;
		busy = item.id;
		message = '';
		try {
			const blob = await viewer.readFile(item);
			const url = URL.createObjectURL(blob);
			const mime = item.mime_type || 'application/octet-stream';
			if (preview && canPreview(mime)) {
				objectUrls.push(url);
				viewFile(url, mime, item.name);
			} else {
				saveFile(url, item.name);
				URL.revokeObjectURL(url);
			}
		} catch (err) {
			if (err instanceof LinkError && err.status === 410) fail(err);
			else
				message =
					err instanceof Error && err.message
						? err.message
						: $i18nText('dynamic.b4591f272d517bdf', { p0: String(item.name) });
		} finally {
			busy = null;
		}
	}

	function formatSize(bytes: number): string {
		if (!bytes) return '';
		const units = ['B', 'KB', 'MB', 'GB'];
		const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
		return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
	}

	const expires = $derived(
		viewer
			? new Date(viewer.expiresAt).toLocaleDateString($languageLocale, {
					day: 'numeric',
					month: 'long',
					year: 'numeric'
				})
			: ''
	);
</script>

<svelte:head>
	<title>{$i18nText('web.routes.s.id.node.page.svelte.0c5453daae')}</title>
	<meta name="referrer" content="no-referrer" />
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="link-page">
	<div class="link-box">
		{#if view === 'loading'}
			<p role="status" class="muted">{$i18nText('web.routes.s.id.node.page.svelte.637a9f3492')}</p>
		{:else if view === 'incomplete'}
			<h1>{$i18nText('web.routes.s.id.node.page.svelte.395b4f43d5')}</h1>
			<p class="muted">{$i18nText('web.routes.s.id.node.page.svelte.485b767e52')}</p>
		{:else if view === 'unavailable'}
			<h1>{$i18nText('web.routes.s.id.node.page.svelte.ac06fc3ab9')}</h1>
			<p class="muted">{$i18nText('web.routes.s.id.node.page.svelte.3698a9b347')}</p>
		{:else if view === 'gone'}
			<h1>{$i18nText('web.routes.s.id.node.page.svelte.ef2d54f13c')}</h1>
			<p class="muted">{message}</p>
		{:else if view === 'error'}
			<h1>{$i18nText('web.routes.s.id.node.page.svelte.81340b68e6')}</h1>
			<p class="muted" role="alert">{message}</p>
		{:else if view === 'passphrase'}
			<div class="lock" aria-hidden="true">
				<svg
					class="h-6 w-6"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					viewBox="0 0 24 24"
					><path stroke-linecap="round" stroke-linejoin="round" d={ICON_LOCK} /></svg
				>
			</div>
			<h1>{$i18nText('web.routes.s.id.node.page.svelte.843ae307f8')}</h1>
			<p class="muted">{$i18nText('web.routes.s.id.node.page.svelte.62316eb071')}</p>
			<label for="link-passphrase" class="label"
				>{$i18nText('web.routes.s.id.node.page.svelte.0afb3579e7')}</label
			>
			<input
				id="link-passphrase"
				type="password"
				autocomplete="off"
				spellcheck="false"
				bind:value={passphrase}
				disabled={unlocking}
				aria-invalid={message ? 'true' : undefined}
				aria-describedby={message ? 'link-passphrase-error' : undefined}
				onkeydown={(e) => {
					if (e.key === 'Enter') void unlock();
				}}
			/>
			{#if message}
				<p id="link-passphrase-error" class="error" role="alert">{message}</p>
			{/if}
			<button
				type="button"
				class="primary"
				onclick={unlock}
				disabled={!passphrase.trim() || unlocking}
			>
				{unlocking ? $i18nText('context.87d694c5ac34ed6b') : $i18nText('context.52a40cc84e039e3a')}
			</button>
		{:else if view === 'ready' && viewer && current}
			<header class="head">
				<nav aria-label={$i18nText('web.routes.s.id.node.page.svelte.50c75668e6')} class="crumbs">
					{#if path.length === 0}
						<h1 class="title">{viewer.root.name}</h1>
					{:else}
						<a href={`/s/${linkId}`} class="crumb">{viewer.root.name}</a>
						{#each path as crumb, i (crumb.id)}
							<span aria-hidden="true">/</span>
							{#if i === path.length - 1}
								<h1 class="title" aria-current="page">{crumb.name}</h1>
							{:else}
								<a href={`/s/${linkId}/${crumb.id}`} class="crumb">{crumb.name}</a>
							{/if}
						{/each}
					{/if}
				</nav>
				<p class="muted small">
					{$i18nText('share.available', {
						expires,
						downloads: viewer.maxDownloads
							? $i18nText('share.downloads', {
									remaining: Math.max(viewer.maxDownloads - viewer.downloadCount, 0),
									maximum: viewer.maxDownloads
								})
							: ''
					})}
				</p>
			</header>

			{#if message}
				<p class="error" role="alert">{message}</p>
			{/if}

			{#if current.is_folder}
				{#if items.length === 0}
					<p class="muted">{$i18nText('web.routes.s.id.node.page.svelte.8b562d0503')}</p>
				{:else}
					<ul class="items">
						{#each items as item (item.id)}
							{@const icon = getFileIcon(item.mime_type, item.name)}
							<li>
								<button
									type="button"
									class="item"
									onclick={() => enter(item)}
									disabled={busy === item.id}
								>
									<svg
										class="h-5 w-5 shrink-0"
										style="color: {item.is_folder ? 'var(--color-accent)' : icon.color};"
										fill="none"
										stroke="currentColor"
										stroke-width="1.6"
										viewBox="0 0 24 24"
										aria-hidden="true"
									>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											d={item.is_folder ? ICON_FOLDER : icon.icon}
										/>
									</svg>
									<span class="name">{item.name}</span>
									<span class="muted small"
										>{item.is_folder ? '' : formatSize(item.size_bytes)}</span
									>
								</button>
								{#if !item.is_folder && !isDoc(item) && !isSheet(item)}
									<button
										type="button"
										class="icon-button"
										onclick={() => download(item)}
										disabled={busy === item.id}
										aria-label={$i18nText('dynamic.56b8ef5b86b6a2e2', { p0: String(item.name) })}
									>
										<svg
											class="h-4 w-4"
											fill="none"
											stroke="currentColor"
											stroke-width="1.8"
											viewBox="0 0 24 24"
											aria-hidden="true"
											><path
												stroke-linecap="round"
												stroke-linejoin="round"
												d={ICON_DOWNLOAD}
											/></svg
										>
									</button>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			{:else if docHtml !== null}
				<!-- eslint-disable-next-line svelte/no-at-html-tags -- renderDocument escapes every text and attribute (lib/links/doc-render.ts) -->
				<article class="doc">{@html docHtml}</article>
			{:else if docNote}
				<p class="muted">{docNote}</p>
			{:else}
				<div class="file">
					<p class="name">{current.name}</p>
					<p class="muted small">{formatSize(current.size_bytes)}</p>
					<div class="actions">
						<button
							type="button"
							class="primary"
							onclick={() => download(current!, true)}
							disabled={busy !== null}
							>{$i18nText('web.routes.s.id.node.page.svelte.c6ddceb06c')}</button
						>
						<button
							type="button"
							class="secondary"
							onclick={() => download(current!)}
							disabled={busy !== null}
							>{$i18nText('web.routes.s.id.node.page.svelte.6d4c3ecdc4')}</button
						>
					</div>
				</div>
			{/if}
		{/if}
	</div>
</main>

<style>
	.link-page {
		min-height: 100vh;
		background: var(--color-bg-primary);
		color: var(--color-text-primary);
		padding: 48px 16px;
	}
	.link-box {
		max-width: 48rem;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	h1 {
		font-size: 18px;
		font-weight: 600;
		margin: 0;
	}
	.muted {
		color: var(--color-text-secondary);
		font-size: 14px;
	}
	.small {
		font-size: 12px;
	}
	.error {
		color: var(--color-danger);
		font-size: 13px;
	}
	.label {
		font-size: 12px;
		color: var(--color-text-tertiary);
	}
	input {
		border: 1px solid var(--color-border-primary);
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
		border-radius: 8px;
		padding: 8px 12px;
		font-size: 14px;
		max-width: 28rem;
	}
	.primary,
	.secondary {
		border-radius: 8px;
		padding: 8px 16px;
		font-size: 14px;
		font-weight: 500;
		cursor: pointer;
		width: fit-content;
	}
	.primary {
		background: var(--color-accent);
		color: white;
	}
	.secondary {
		border: 1px solid var(--color-border-primary);
		color: var(--color-text-primary);
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	button:focus-visible,
	a:focus-visible,
	input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	.lock {
		color: var(--color-text-tertiary);
	}
	.head {
		display: flex;
		flex-direction: column;
		gap: 4px;
		border-bottom: 1px solid var(--color-border-primary);
		padding-bottom: 12px;
	}
	.crumbs {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 6px;
		color: var(--color-text-tertiary);
	}
	.crumb {
		color: var(--color-text-secondary);
		font-size: 14px;
	}
	.title {
		display: inline;
	}
	.items {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.items li {
		display: flex;
		align-items: center;
		gap: 8px;
		border-bottom: 1px solid var(--color-border-subtle);
	}
	.item {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: center;
		gap: 12px;
		padding: 10px 4px;
		text-align: left;
		cursor: pointer;
		color: var(--color-text-primary);
		font-size: 14px;
	}
	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.icon-button {
		padding: 8px;
		border-radius: 6px;
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.file {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.actions {
		display: flex;
		gap: 8px;
	}
	.doc {
		line-height: 1.6;
		font-size: 15px;
		overflow-wrap: anywhere;
	}
	.doc :global(img) {
		max-width: 100%;
	}
	.doc :global(table) {
		border-collapse: collapse;
	}
	.doc :global(td),
	.doc :global(th) {
		border: 1px solid var(--color-border-primary);
		padding: 4px 8px;
	}
	.doc :global(li.task) {
		list-style: none;
	}
</style>
