<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import AccessManagement from '$lib/components/AccessManagement.svelte';
	import SafetyCode from '$lib/components/SafetyCode.svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { onMount } from 'svelte';
	import Select from '@faral/ui/Select.svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { admin, type Member } from '$lib/api.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_ARROW_LEFT, ICON_PAUSE, ICON_PLAY, ICON_TRASH } from '$lib/icons.js';
	import { session } from '$lib/stores/session.svelte.js';
	import { vault } from '$lib/crypto/vault.svelte.js';
	import UnlockKeys from '$lib/components/UnlockKeys.svelte';
	import { afterReplacingKeyWithout, needsKeyReplacement } from '$lib/crypto/org-replace.js';
	import { rekeyNote } from '$lib/crypto/access.js';

	// An administrator keeps the organization key they were given, so the server refuses to
	// demote, suspend or delete one until the key was replaced without them. The change that
	// was refused waits here while the person in front of the screen agrees to that.
	let keyChange = $state<{
		verb: string;
		run: () => Promise<void>;
		done: () => Promise<void> | void;
	} | null>(null);
	let keyStage = $state<'ask' | 'unlock' | 'working'>('ask');

	let showDelete = $state(false);
	let member = $state<Member | null>(null);
	let loading = $state(true);
	let saving = $state(false);

	let editRole = $state('');
	let editDriveQuota = $state('');
	let editMailQuota = $state('');

	const memberId = $derived(page.params.id as string);
	const drivePct = $derived(
		member && member.drive_quota_bytes > 0
			? Math.round((member.drive_used_bytes / member.drive_quota_bytes) * 100)
			: 0
	);

	function formatBytes(bytes: number): string {
		if (bytes === 0) return '0 B';
		const k = 1024;
		const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
		const i = Math.floor(Math.log(bytes) / Math.log(k));
		return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
	}

	function formatRole(role: string): string {
		return role.replace('org_', '').replace(/^\w/, (c) => c.toUpperCase());
	}

	function formatDate(date?: string): string {
		if (!date) return '\u2014';
		return new Date(date).toLocaleDateString('en-US', {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	function bytesToGB(bytes: number): string {
		return (bytes / (1024 * 1024 * 1024)).toFixed(1);
	}

	function gbToBytes(gb: string): number {
		return Math.round(parseFloat(gb) * 1024 * 1024 * 1024);
	}

	async function loadMember() {
		try {
			member = await admin.getMember(memberId);
			editRole = member.role;
			editDriveQuota = bytesToGB(member.drive_quota_bytes);
			editMailQuota = bytesToGB(member.mail_quota_bytes);
		} catch {
			toast.error($i18nText('admin.routes.members.id.page.svelte.a78b58967f'));
		} finally {
			loading = false;
		}
	}

	/** Make a change to this member; when the key must be replaced first, ask about that. */
	async function attempt(
		verb: string,
		failed: string,
		run: () => Promise<void>,
		done: () => Promise<void> | void
	) {
		try {
			await run();
			await done();
		} catch (err) {
			if (needsKeyReplacement(err)) {
				keyChange = { verb, run, done };
				keyStage = 'ask';
				return;
			}
			toast.error(err instanceof Error ? err.message : failed);
		}
	}

	/** The person agreed: replace the key without this administrator, then make the change. */
	async function replaceKeyAndContinue() {
		const change = keyChange;
		if (!change || !member) return;
		// The old key is opened with this administrator's own keys.
		if (!vault.unlocked) {
			keyStage = 'unlock';
			return;
		}
		keyStage = 'working';
		try {
			const { replaced } = await afterReplacingKeyWithout(
				memberId,
				session.user?.tenantSlug || 'Organization',
				change.run
			);
			toast.success(
				$i18nText('dynamic.d75a397c958cebe2', {
					p0: String(member.email),
					p1: String(rekeyNote(replaced.rekeyed))
				})
			);
			keyChange = null;
			await change.done();
		} catch (err) {
			keyChange = null;
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('admin.routes.members.id.page.svelte.fd4545379b')
			);
		}
	}

	async function saveChanges() {
		if (!member) return;
		saving = true;
		await attempt(
			'change the role of',
			$i18nText('admin.routes.members.id.page.svelte.7932ffdf0b'),
			() =>
				admin.updateMember(memberId, {
					role: editRole,
					drive_quota_bytes: gbToBytes(editDriveQuota),
					mail_quota_bytes: gbToBytes(editMailQuota)
				}),
			async () => {
				toast.success($i18nText('admin.routes.members.id.page.svelte.69338f72b7'));
				await loadMember();
			}
		);
		saving = false;
	}

	async function handleSuspend() {
		await attempt(
			'suspend',
			$i18nText('admin.routes.members.id.page.svelte.2236a6498d'),
			() => admin.suspendMember(memberId),
			async () => {
				toast.success($i18nText('admin.routes.members.id.page.svelte.64c823e6c0'));
				await loadMember();
			}
		);
	}

	async function handleReactivate() {
		try {
			await admin.reactivateMember(memberId);
			toast.success($i18nText('admin.routes.members.id.page.svelte.cc79ef2e08'));
			await loadMember();
		} catch {
			toast.error($i18nText('admin.routes.members.id.page.svelte.fbfc29f942'));
		}
	}

	async function handleDelete() {
		await attempt(
			'delete',
			$i18nText('admin.routes.members.id.page.svelte.a6c3f1c422'),
			() => admin.deleteMember(memberId, true),
			() => {
				toast.success($i18nText('admin.routes.members.id.page.svelte.dc8dd510c2'));
				void goto('/members');
			}
		);
	}

	onMount(loadMember);
</script>

{#if showDelete && member}
	<ConfirmDialog
		title={$i18nText('admin.routes.members.id.page.svelte.0e1d1fd447')}
		message={$i18nText('dynamic.39c0b0161f8b14ef', { p0: String(member.email) })}
		oncancel={() => (showDelete = false)}
		onconfirm={() => {
			showDelete = false;
			void handleDelete();
		}}
	/>
{/if}

{#if keyChange && member && keyStage === 'ask'}
	<ConfirmDialog
		title={$i18nText('admin.routes.members.id.page.svelte.d6dd62743d')}
		message={$i18nText('dynamic.fbb67760fa0e36db', {
			p0: String(member.email),
			p1: String(keyChange.verb)
		})}
		confirmLabel={$i18nText('admin.routes.members.id.page.svelte.13522b3019')}
		oncancel={() => (keyChange = null)}
		onconfirm={() => void replaceKeyAndContinue()}
	/>
{/if}

<div class="admin-page">
	{#if keyChange && member && keyStage !== 'ask'}
		<div
			role="status"
			aria-live="polite"
			class="mb-6 rounded-xl border p-5"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			{#if keyStage === 'unlock'}
				<div class="text-sm font-medium" style="color: var(--color-text-primary);">
					{$i18nText('admin.routes.members.id.page.svelte.94424c71d9')}
				</div>
				<div class="mt-3"><UnlockKeys onunlocked={() => void replaceKeyAndContinue()} /></div>
				<button
					class="mt-3 text-sm underline"
					style="color: var(--color-text-secondary);"
					onclick={() => (keyChange = null)}
					>{$i18nText('admin.routes.members.id.page.svelte.1fafe4ca1b')}</button
				>
			{:else}
				<div class="text-sm" style="color: var(--color-text-primary);">
					{$i18nText('dynamic.ef0ad1fb8d4520ab', { p0: String(member.email) })}
				</div>
			{/if}
		</div>
	{/if}
	<!-- Back -->
	<a
		href="/members"
		class="mb-6 inline-flex items-center gap-1.5 text-sm"
		style="color: var(--color-text-secondary);"
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_ARROW_LEFT} />
		</svg>
		{$i18nText('admin.routes.members.id.page.svelte.433aa98cfe')}
	</a>

	{#if loading}
		<div class="mt-6 text-sm" style="color: var(--color-text-tertiary);">
			{$i18nText('admin.routes.members.id.page.svelte.78527ea25b')}
		</div>
	{:else if member}
		<div class="flex items-start justify-between">
			<div>
				<h1 class="text-2xl font-semibold" style="color: var(--color-text-primary);">
					{member.first_name}
					{member.last_name}
				</h1>
				<div class="mt-1 text-sm" style="color: var(--color-text-secondary);">{member.email}</div>
				<!-- Out of the way: a small link, nothing shown or looked up until it is used. -->
				<div class="mt-1"><SafetyCode email={member.email} /></div>
			</div>
			<div class="flex items-center gap-2">
				<span
					class="flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
					style="
                        background-color: {member.status === 'active'
						? 'var(--color-success-subtle)'
						: 'var(--color-danger-subtle)'};
                        color: {member.status === 'active'
						? 'var(--color-success)'
						: 'var(--color-danger)'};
                    "
				>
					<span
						class="inline-block h-1.5 w-1.5 rounded-full"
						style="background-color: {member.status === 'active'
							? 'var(--color-success)'
							: 'var(--color-danger)'};"
					></span>
					{member.status}
				</span>
				<span
					class="rounded-full px-3 py-1 text-xs font-medium"
					style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
				>
					{formatRole(member.role)}
				</span>
			</div>
		</div>

		<div class="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
			<!-- Info -->
			<div
				class="rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<div class="text-sm font-medium" style="color: var(--color-text-primary);">
					{$i18nText('admin.routes.members.id.page.svelte.ba2bd95c8f')}
				</div>
				<dl class="mt-4 space-y-3 text-sm">
					<div class="flex justify-between">
						<dt style="color: var(--color-text-tertiary);">
							{$i18nText('admin.routes.members.id.page.svelte.a00708568d')}
						</dt>
						<dd style="color: var(--color-text-primary);">{formatDate(member.joined_at)}</dd>
					</div>
					<div class="flex justify-between">
						<dt style="color: var(--color-text-tertiary);">
							{$i18nText('admin.routes.members.id.page.svelte.dd4f0634af')}
						</dt>
						<dd style="color: var(--color-text-primary);">{formatDate(member.last_login_at)}</dd>
					</div>
					<div class="flex justify-between">
						<dt style="color: var(--color-text-tertiary);">
							{$i18nText('admin.routes.members.id.page.svelte.d9c7b0808a')}
						</dt>
						<dd style="color: var(--color-text-primary);">{member.department_name || '\u2014'}</dd>
					</div>
				</dl>
			</div>

			<!-- Storage -->
			<div
				class="rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<div class="text-sm font-medium" style="color: var(--color-text-primary);">
					{$i18nText('admin.routes.members.id.page.svelte.c1fd8bf5ab')}
				</div>
				<div class="mt-4">
					<div class="flex justify-between text-xs" style="color: var(--color-text-tertiary);">
						<span>{$i18nText('admin.routes.members.id.page.svelte.f89c473a2f')}</span>
						<span
							>{formatBytes(member.drive_used_bytes)} / {formatBytes(
								member.drive_quota_bytes
							)}</span
						>
					</div>
					<div
						class="mt-1.5 h-2 w-full overflow-hidden rounded-full"
						style="background-color: var(--color-border-primary);"
					>
						<div
							class="h-full rounded-full"
							style="width: {drivePct}%; background-color: {drivePct > 90
								? 'var(--color-danger)'
								: drivePct > 75
									? 'var(--color-warning)'
									: 'var(--color-accent)'};"
						></div>
					</div>
				</div>
			</div>
		</div>

		<!-- Edit -->
		{#if member.role !== 'org_owner'}
			<div
				class="mt-6 rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
			>
				<div class="text-sm font-medium" style="color: var(--color-text-primary);">
					{$i18nText('admin.routes.members.id.page.svelte.f6a53be644')}
				</div>
				<div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
					<div>
						<label
							for="member-role"
							class="text-xs font-medium"
							style="color: var(--color-text-tertiary);"
							>{$i18nText('admin.routes.members.id.page.svelte.94198d29f2')}</label
						>
						<Select
							id="member-role"
							bind:value={editRole}
							class="mt-1 w-full text-sm"
							options={[
								{
									value: 'org_member',
									label: $i18nText('admin.routes.members.id.page.svelte.45d27f1fde')
								},
								{
									value: 'org_admin',
									label: $i18nText('admin.routes.members.id.page.svelte.9f210409de')
								}
							]}
						/>
					</div>
					<div>
						<label
							for="member-drive-quota"
							class="text-xs font-medium"
							style="color: var(--color-text-tertiary);"
							>{$i18nText('admin.routes.members.id.page.svelte.0a63732993')}</label
						>
						<input
							id="member-drive-quota"
							type="number"
							bind:value={editDriveQuota}
							min="0"
							step="0.1"
							class="mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none"
							style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary); color: var(--color-text-primary);"
						/>
					</div>
					<div>
						<label
							for="member-mail-quota"
							class="text-xs font-medium"
							style="color: var(--color-text-tertiary);"
							>{$i18nText('admin.routes.members.id.page.svelte.93894efe0b')}</label
						>
						<input
							id="member-mail-quota"
							type="number"
							bind:value={editMailQuota}
							min="0"
							step="0.1"
							class="mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none"
							style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary); color: var(--color-text-primary);"
						/>
					</div>
				</div>
				<div class="mt-4">
					<button
						onclick={saveChanges}
						disabled={saving}
						class="rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
						style="background-color: var(--color-accent); color: var(--color-text-inverse);"
					>
						{saving
							? $i18nText('admin.routes.members.id.page.svelte.5db7a24f61')
							: $i18nText('admin.routes.members.id.page.svelte.4142fd3dec')}
					</button>
				</div>
			</div>

			<!-- Danger zone -->
			<div
				class="mt-6 rounded-xl border p-5"
				style="background-color: var(--color-bg-primary); border-color: var(--color-danger-subtle);"
			>
				<div class="text-sm font-medium" style="color: var(--color-danger);">
					{$i18nText('admin.routes.members.id.page.svelte.d175dc347d')}
				</div>
				<div class="mt-4 flex gap-3">
					{#if member.status === 'active'}
						<button
							onclick={handleSuspend}
							class="flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm font-medium"
							style="border-color: var(--color-warning); color: var(--color-warning);"
						>
							<svg
								class="h-4 w-4"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PAUSE} />
							</svg>
							{$i18nText('admin.routes.members.id.page.svelte.61385650a4')}
						</button>
					{:else if member.status === 'suspended'}
						<button
							onclick={handleReactivate}
							class="flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm font-medium"
							style="border-color: var(--color-success); color: var(--color-success);"
						>
							<svg
								class="h-4 w-4"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLAY} />
							</svg>
							{$i18nText('admin.routes.members.id.page.svelte.5a21934603')}
						</button>
					{/if}
					<button
						onclick={() => (showDelete = true)}
						class="flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm font-medium"
						style="border-color: var(--color-danger); color: var(--color-danger);"
					>
						<svg
							class="h-4 w-4"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
						</svg>
						{$i18nText('admin.routes.members.id.page.svelte.83768af302')}
					</button>
				</div>
			</div>
		{/if}
		<div class="card mt-6">
			<AccessManagement kind="member" id={memberId} onchange={loadMember} />
		</div>
	{:else}
		<div class="mt-6 text-sm" style="color: var(--color-danger);">
			{$i18nText('admin.routes.members.id.page.svelte.f65c8cb5db')}
		</div>
	{/if}
</div>
