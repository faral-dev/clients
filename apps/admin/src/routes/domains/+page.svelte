<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import PageHeader from '$lib/components/PageHeader.svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { onMount } from 'svelte';
	import { admin, type Domain, type DomainWithRecords, type VerificationResult } from '$lib/api.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_GLOBE, ICON_PLUS, ICON_TRASH, ICON_CHECK, ICON_COPY } from '$lib/icons.js';

	let domains = $state<Domain[]>([]);
	let loading = $state(true);
	let creating = $state(false);
	let newDomain = $state('');
	let selectedDomain = $state<DomainWithRecords | null>(null);
	let verifying = $state(false);
	let activating = $state(false);
	let lastResult = $state<VerificationResult | null>(null);
	let loadError = $state('');
	let detailError = $state('');
	let detailLoading = $state(false);
	let removingId = $state('');
	let detailRequest = 0;
	const selectionKey = 'faral:admin:selectedDomain';

	async function loadDomains() {
		loading = true;
		loadError = '';
		try {
			domains = await admin.listDomains();
		} catch {
			loadError = $i18nText('admin.routes.domains.page.svelte.f64c8ac991');
		} finally {
			loading = false;
		}
	}

	async function addDomain() {
		if (creating) return;
		const d = newDomain.trim().toLowerCase();
		if (!d) return;
		creating = true;
		try {
			const created = await admin.createDomain(d);
			toast.success($i18nText('dynamic.f026de41809be59c', { p0: String(d) }));
			newDomain = '';
			await loadDomains();
			selectedDomain = created;
			lastResult = null;
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('admin.routes.domains.page.svelte.d476a14c71')
			);
		} finally {
			creating = false;
		}
	}

	async function selectDomain(d: Domain) {
		const request = ++detailRequest;
		detailLoading = true;
		detailError = '';
		selectedDomain = null;
		try {
			const detail = await admin.getDomain(d.id);
			if (request !== detailRequest) return;
			selectedDomain = detail;
			lastResult = null;
			try {
				localStorage.setItem(selectionKey, d.id);
			} catch {
				/* Storage is optional. */
			}
		} catch {
			if (request === detailRequest)
				detailError = $i18nText('admin.routes.domains.page.svelte.77e17c5a41');
		} finally {
			if (request === detailRequest) detailLoading = false;
		}
	}

	async function verifyAll() {
		if (!selectedDomain) return;
		verifying = true;
		try {
			lastResult = await admin.verifyDomain(selectedDomain.id);
			selectedDomain = await admin.getDomain(selectedDomain.id);
			await loadDomains();
			if (lastResult.all_verified)
				toast.success($i18nText('admin.routes.domains.page.svelte.233492dbc2'));
		} catch {
			toast.error($i18nText('admin.routes.domains.page.svelte.d98c9dec9f'));
		} finally {
			verifying = false;
		}
	}

	// Activation runs once, which is why the button disappears afterwards.
	//
	// It was briefly offered again as "re-sync", to repair faral.io: that domain was registered
	// through the pre-0.16 REST API and did not survive the move to 0.16's domain registry, so
	// faral believed it was configured while the mail server had never heard of it. That cause is
	// gone — activation now refuses unless it actually pushed (503 with no mail server, 500 on
	// failure, and the configured flag set only after success), so the flag can no longer claim a
	// push that did not happen.
	//
	// Leaving a repeatable push in the UI would mean every re-run reinstalling the DKIM signature,
	// and whether Stalwart rejects a duplicate for the same selector is not verified against a
	// running server — so an admin clicking it twice could quietly accumulate signatures. Rotating
	// a DKIM key is the operation actually worth having, and it is a different one: it mints a new
	// key, changes the DNS record and requires re-verification. See
	// docs/designs/dkim-key-rotation.md.
	async function activate() {
		if (!selectedDomain) return;
		activating = true;
		try {
			await admin.activateDomain(selectedDomain.id);
			toast.success($i18nText('admin.routes.domains.page.svelte.2bc7c4742c'));
			selectedDomain = await admin.getDomain(selectedDomain.id);
			await loadDomains();
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('admin.routes.domains.page.svelte.a0ab2d00d2')
			);
		} finally {
			activating = false;
		}
	}

	// The domain waiting for the administrator to confirm its removal.
	let pendingRemove = $state<Domain | null>(null);

	function removeDomain(d: Domain) {
		if (removingId) return;
		pendingRemove = d;
	}

	// Runs only from the dialog, which removeDomain doesn't open while a removal is running.
	async function removeConfirmed(d: Domain) {
		const id = d.id;
		removingId = id;
		++detailRequest;
		detailLoading = false;
		try {
			await admin.deleteDomain(id);
			toast.success($i18nText('admin.routes.domains.page.svelte.9b9f48f737'));
			if (selectedDomain?.id === id) selectedDomain = null;
			try {
				if (localStorage.getItem(selectionKey) === id) localStorage.removeItem(selectionKey);
			} catch {
				/* Storage is optional. */
			}
			await loadDomains();
		} catch {
			toast.error($i18nText('admin.routes.domains.page.svelte.fca209ea13'));
		} finally {
			removingId = '';
		}
	}

	function copyToClipboard(text: string) {
		navigator.clipboard.writeText(text).then(
			() => toast.success($i18nText('admin.routes.domains.page.svelte.e754eb7c11')),
			() => toast.error($i18nText('admin.routes.domains.page.svelte.527bb453c7'))
		);
	}

	function requiredVerified(d: Domain): boolean {
		return d.txt_verified && d.mx_verified && d.spf_verified && d.dkim_verified;
	}

	function statusLabel(d: Domain): string {
		if (d.stalwart_configured) return $i18nText('admin.routes.domains.page.svelte.9ab8b3df2e');
		if (requiredVerified(d)) return $i18nText('admin.routes.domains.page.svelte.44bdef62a9');
		return $i18nText('admin.routes.domains.page.svelte.5b7248edee');
	}

	function statusColor(d: Domain): string {
		if (d.stalwart_configured) return 'var(--color-success, #22c55e)';
		if (requiredVerified(d)) return 'var(--color-accent)';
		return 'var(--color-warning, #f59e0b)';
	}

	onMount(async () => {
		await loadDomains();
		try {
			const saved = localStorage.getItem(selectionKey);
			const domain = domains.find((d) => d.id === saved);
			if (domain) await selectDomain(domain);
		} catch {
			/* Storage is optional. */
		}
	});
</script>

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.domains.page.svelte.77526ff1eb')}
		description={$i18nText('admin.routes.domains.page.svelte.160895a63b')}
	/>
	<div>
		<!-- Add domain -->
		<div class="admin-form-row domain-add mb-6">
			<div class="flex-1">
				<label
					for="domain-name"
					class="mb-1 block text-xs font-medium"
					style="color: var(--color-text-secondary);"
					>{$i18nText('admin.routes.domains.page.svelte.b833980d9e')}</label
				>
				<input
					id="domain-name"
					type="text"
					bind:value={newDomain}
					placeholder={$i18nText('admin.routes.domains.page.svelte.c3497ba77a')}
					onkeydown={(e) => {
						if (e.key === 'Enter' && !creating) addDomain();
					}}
					class="w-full rounded-md border px-3 py-2 text-sm outline-none"
					style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary); color: var(--color-text-primary);"
				/>
			</div>
			<button
				onclick={addDomain}
				disabled={creating || !newDomain.trim()}
				class="flex cursor-pointer items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
				style="background-color: var(--color-accent);"
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
				</svg>
				{creating
					? $i18nText('admin.routes.domains.page.svelte.7af08b3bbf')
					: $i18nText('admin.routes.domains.page.svelte.4331ef7d49')}
			</button>
		</div>

		{#if loading}
			<div class="flex justify-center py-8" style="color: var(--color-text-tertiary);">
				<div
					class="h-6 w-6 animate-spin rounded-full border-2 border-transparent"
					style="border-top-color: var(--color-accent);"
				></div>
			</div>
		{:else if loadError}
			<div class="msg msg--error" role="alert">
				{loadError}
				<button class="btn btn--ghost" onclick={loadDomains}
					>{$i18nText('admin.routes.domains.page.svelte.e5f9fa242c')}</button
				>
			</div>
		{:else}
			{#if domains.length === 0}<p class="admin-empty">
					{$i18nText('admin.routes.domains.page.svelte.eae40b8724')}
				</p>{/if}
			<!-- Domain list -->
			{#if domains.length > 0}
				<div class="mb-6 rounded-xl border" style="border-color: var(--color-border-primary);">
					{#each domains as d (d.id)}
						<div class="domain-row" class:domain-selected={selectedDomain?.id === d.id}>
							<button
								class="domain-select"
								onclick={() => selectDomain(d)}
								aria-expanded={selectedDomain?.id === d.id}
								disabled={!!removingId}
							>
								<svg
									class="h-5 w-5 shrink-0"
									fill="none"
									stroke="currentColor"
									stroke-width="1.5"
									viewBox="0 0 24 24"
									style="color: var(--color-accent);"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_GLOBE} />
								</svg>
								<div class="flex-1">
									<div class="text-sm font-medium">{d.domain}</div>
									<div
										class="mt-0.5 flex items-center gap-3 text-xs"
										style="color: var(--color-text-tertiary);"
									>
										<span class="flex items-center gap-1">
											<span
												class="inline-block h-2 w-2 rounded-full"
												style="background-color: {statusColor(d)};"
											></span>
											{statusLabel(d)}
										</span>
										<span
											>{$i18nText('bound.19fdabf7d3ea00a6f6dd.8', {
												p0: String(
													[
														d.txt_verified,
														d.mx_verified,
														d.spf_verified,
														d.dkim_verified,
														d.dmarc_verified
													].filter(Boolean).length
												)
											})}</span
										>
									</div>
								</div>
							</button>
							<button
								disabled={!!removingId}
								onclick={() => removeDomain(d)}
								class="btn btn--danger-ghost domain-remove"
								style="color: var(--color-danger, #ef4444);"
								title={$i18nText('admin.routes.domains.page.svelte.5c62aa951e')}
							>
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
								</svg>
							</button>
						</div>
					{/each}
				</div>
			{/if}

			{#if detailLoading}<p role="status" class="admin-empty">
					{$i18nText('admin.routes.domains.page.svelte.f824d6225c')}
				</p>{/if}
			{#if detailError}<p role="alert" class="msg msg--error">{detailError}</p>{/if}
			<!-- DNS Setup Wizard -->
			{#if selectedDomain}
				{@const dns = selectedDomain.dns_records}
				<div class="rounded-xl border" style="border-color: var(--color-border-primary);">
					<div
						class="flex items-center justify-between px-5 py-4 border-b"
						style="border-color: var(--color-border-primary);"
					>
						<div>
							<h2 class="text-sm font-semibold">
								{$i18nText('dynamic.e36ca763b6acc6bf', { p0: String(selectedDomain.domain) })}
							</h2>
							<p class="mt-0.5 text-xs" style="color: var(--color-text-tertiary);">
								{$i18nText('admin.routes.domains.page.svelte.6a9f511312')}
							</p>
						</div>
						<div class="flex items-center gap-2">
							<button
								onclick={verifyAll}
								disabled={verifying}
								class="flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-black/3 dark:hover:bg-white/3 disabled:opacity-40"
								style="border-color: var(--color-border-primary); color: var(--color-text-secondary);"
							>
								{verifying
									? $i18nText('admin.routes.domains.page.svelte.ccbcb42dbe')
									: $i18nText('admin.routes.domains.page.svelte.0e2c82c0b4')}
							</button>
							{#if requiredVerified(selectedDomain) && !selectedDomain.stalwart_configured}
								<button
									onclick={activate}
									disabled={activating}
									class="flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
									style="background-color: var(--color-success, #22c55e);"
								>
									{activating
										? $i18nText('admin.routes.domains.page.svelte.d3b9da993d')
										: $i18nText('admin.routes.domains.page.svelte.d0eb4e46b0')}
								</button>
							{/if}
							{#if selectedDomain.stalwart_configured}
								<span
									class="flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium"
									style="color: var(--color-success, #22c55e);"
								>
									<svg
										class="h-4 w-4"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHECK} />
									</svg>
									{$i18nText('admin.routes.domains.page.svelte.9ab8b3df2e')}
								</span>
							{/if}
						</div>
					</div>

					<!-- DNS Record Cards -->
					{#each [{ label: $i18nText('context.8c54fc61388949db'), description: $i18nText('context.ed82587bb6bb08f0'), record: dns.txt_verification }, { label: $i18nText('context.fb84fedb47131d9a'), description: $i18nText('context.63443af8e016a9b6'), record: dns.mx }, { label: $i18nText('context.a3da6ed2b1056ce6'), description: $i18nText('context.9bb5b81fa3b7bc73'), record: dns.spf }, { label: $i18nText('context.0a950d613a143731'), description: $i18nText('context.0ee38094f6488f7f'), record: dns.dkim }, { label: $i18nText('context.d516667ee10f79d7'), description: $i18nText('context.5f197637968bcb06'), record: dns.dmarc }] as { label, description, record }, i}
						<div
							class="px-5 py-4"
							class:border-t={i > 0}
							style="border-color: var(--color-border-secondary);"
						>
							<div class="flex items-center gap-2 mb-2">
								{#if record.verified}
									<svg
										class="h-4 w-4 shrink-0"
										fill="none"
										stroke="var(--color-success, #22c55e)"
										stroke-width="2"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHECK} />
									</svg>
								{:else}
									<div
										class="h-4 w-4 shrink-0 rounded-full border-2"
										style="border-color: var(--color-text-tertiary);"
									></div>
								{/if}
								<h3 class="text-sm font-medium">{label}</h3>
								{#if record.verified}
									<span class="text-xs" style="color: var(--color-success, #22c55e);"
										>{$i18nText('admin.routes.domains.page.svelte.2f1b45b538')}</span
									>
								{/if}
							</div>
							<p class="mb-3 text-xs" style="color: var(--color-text-tertiary);">{description}</p>

							<!-- Record details table -->
							<div
								class="overflow-hidden rounded-lg border"
								style="border-color: var(--color-border-secondary);"
							>
								<table class="w-full text-xs">
									<thead>
										<tr style="background-color: var(--color-bg-tertiary);">
											<th
												class="px-3 py-1.5 text-left font-medium"
												style="color: var(--color-text-secondary);"
												>{$i18nText('admin.routes.domains.page.svelte.d645a2bb1f')}</th
											>
											<th
												class="px-3 py-1.5 text-left font-medium"
												style="color: var(--color-text-secondary);"
												>{$i18nText('admin.routes.domains.page.svelte.54085becfa')}</th
											>
											{#if record.priority}
												<th
													class="px-3 py-1.5 text-left font-medium"
													style="color: var(--color-text-secondary);"
													>{$i18nText('admin.routes.domains.page.svelte.8ca3b9a087')}</th
												>
											{/if}
											<th
												class="px-3 py-1.5 text-left font-medium"
												style="color: var(--color-text-secondary);"
												>{$i18nText('admin.routes.domains.page.svelte.018d31cfe3')}</th
											>
											<th class="w-10 px-3 py-1.5"></th>
										</tr>
									</thead>
									<tbody>
										<tr>
											<td class="px-3 py-2 font-mono" style="color: var(--color-text-primary);"
												>{record.type}</td
											>
											<td class="px-3 py-2 font-mono" style="color: var(--color-text-primary);"
												>{record.host}</td
											>
											{#if record.priority}
												<td class="px-3 py-2 font-mono" style="color: var(--color-text-primary);"
													>{record.priority}</td
												>
											{/if}
											<td
												class="max-w-[400px] break-all px-3 py-2 font-mono text-[11px]"
												style="color: var(--color-text-primary);"
											>
												{record.value}
											</td>
											<td class="px-3 py-2">
												<button
													onclick={() => copyToClipboard(record.value)}
													class="flex h-6 w-6 cursor-pointer items-center justify-center rounded hover:bg-black/5 dark:hover:bg-white/5"
													style="color: var(--color-text-tertiary);"
													title={$i18nText('admin.routes.domains.page.svelte.4624b56b89')}
												>
													<svg
														class="h-3.5 w-3.5"
														fill="none"
														stroke="currentColor"
														stroke-width="2"
														viewBox="0 0 24 24"
													>
														<path stroke-linecap="round" stroke-linejoin="round" d={ICON_COPY} />
													</svg>
												</button>
											</td>
										</tr>
									</tbody>
								</table>
							</div>
						</div>
					{/each}

					<!-- Verification errors -->
					{#if lastResult?.errors?.length}
						<div class="border-t px-5 py-3" style="border-color: var(--color-border-secondary);">
							<p class="mb-1 text-xs font-medium" style="color: var(--color-danger, #ef4444);">
								{$i18nText('admin.routes.domains.page.svelte.3704ba2950')}
							</p>
							<ul class="space-y-0.5 text-xs" style="color: var(--color-text-tertiary);">
								{#each lastResult.errors as err}
									<li>{err}</li>
								{/each}
							</ul>
						</div>
					{/if}
				</div>
			{:else if domains.length === 0}
				<div
					class="flex flex-col items-center justify-center gap-3 py-16"
					style="color: var(--color-text-tertiary);"
				>
					<svg
						class="h-12 w-12 opacity-30"
						fill="none"
						stroke="currentColor"
						stroke-width="1"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_GLOBE} />
					</svg>
					<p class="text-sm">{$i18nText('admin.routes.domains.page.svelte.84846085ad')}</p>
					<p class="text-xs">{$i18nText('admin.routes.domains.page.svelte.1cbc83fc3a')}</p>
				</div>
			{/if}
		{/if}
	</div>
</div>

{#if pendingRemove}
	{@const target = pendingRemove}
	<ConfirmDialog
		title={$i18nText('context.5313e40981037e1e', { p0: String(target.domain) })}
		message={$i18nText('admin.routes.domains.page.svelte.960373ed7f')}
		confirmLabel={$i18nText('admin.routes.domains.page.svelte.2ae2cc84a3')}
		onconfirm={() => {
			// Read the target before clearing it: {@const} values follow the state they come from.
			const d = target;
			pendingRemove = null;
			void removeConfirmed(d);
		}}
		oncancel={() => (pendingRemove = null)}
	/>
{/if}

<style>
	.domain-add {
		max-width: 640px;
	}
	.domain-row {
		display: flex;
		align-items: center;
		border-bottom: 1px solid var(--color-border-primary);
		padding-right: 16px;
		background: var(--color-bg-primary);
	}
	.domain-row:last-child {
		border-bottom: 0;
	}
	.domain-selected {
		background: var(--color-accent-selection);
	}
	.domain-select {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: center;
		gap: 16px;
		padding: 16px 20px;
		text-align: left;
		cursor: pointer;
	}
	.domain-select:hover {
		background: var(--color-row-hover);
	}
	.domain-select::after {
		content: '›';
		font-size: 22px;
		color: var(--color-text-secondary);
	}
	.domain-remove {
		padding: 8px;
	}
</style>
