<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import Select from '@faral/ui/Select.svelte';
	import { admin, type Member } from '$lib/api.js';
	import { listGroups, type Group } from '$lib/api/groups.js';
	import {
		addAppAssignment,
		createAppRegistration,
		deleteAppRegistration,
		disableAppRegistration,
		enableAppRegistration,
		getAppRegistration,
		listAppMembers,
		listAppRegistrations,
		removeAppAssignment,
		revokeAppConsents,
		rotateAppSecret,
		type AppAudienceMode,
		type AppClientType,
		type AppEffectiveMember,
		type AppRegistration,
		type AppRegistrationDetail
	} from '$lib/api/app-registrations.js';

	const STORAGE_KEY = 'faral:applicationOpen';

	let apps = $state<AppRegistration[]>([]);
	let members = $state<Member[]>([]);
	let groups = $state<Group[]>([]);
	let loading = $state(true);
	let error = $state('');
	let notice = $state('');
	let busy = $state('');

	let openId = $state<string | null>(null);
	let detail = $state<AppRegistrationDetail | null>(null);
	let effective = $state<AppEffectiveMember[]>([]);

	let showCreate = $state(false);
	let newName = $state('');
	let newType = $state<AppClientType>('confidential');
	let newRedirects = $state('');
	// What the application may read. "openid" is always part of a sign-in and is not a choice.
	const SCOPE_CHOICES = $derived([
		{
			id: 'profile',
			label: $i18nText('context.ddc7f420f3a2910f'),
			hint: $i18nText('context.47057fe271ac6763')
		},
		{
			id: 'email',
			label: $i18nText('context.98936025a8a6357e'),
			hint: $i18nText('context.fa56ed4cb8fb5d26')
		},
		{
			id: 'groups',
			label: $i18nText('context.e7f435113734ec4d'),
			hint: $i18nText('context.7051532fe33d9d93')
		},
		{
			id: 'offline_access',
			label: $i18nText('context.1faeffd1241cd7f6'),
			hint: $i18nText('context.271c9662a25e5987')
		}
	] as const);
	let newScopes = $state<Record<string, boolean>>({
		profile: true,
		email: true,
		groups: true,
		offline_access: true
	});
	let newMode = $state<AppAudienceMode>('assigned');

	let secret = $state('');
	let assignType = $state<'user' | 'group'>('user');
	let assignId = $state('');
	let deleteTarget = $state<AppRegistration | null>(null);
	let revokeTarget = $state<AppRegistration | null>(null);

	onMount(async () => {
		try {
			openId = localStorage.getItem(STORAGE_KEY);
		} catch {
			// Blocked storage only means no restored panel.
		}
		await load();
		if (openId) await openApp(openId, false);
	});

	function message(e: unknown): string {
		if (
			typeof e === 'object' &&
			e !== null &&
			'status' in e &&
			(e as { status: number }).status === 404
		) {
			return $i18nText('admin.lib.components.Applications.svelte.56782c8bd9');
		}
		return e instanceof Error
			? e.message
			: $i18nText('admin.lib.components.Applications.svelte.25de3fc1b3');
	}

	async function load(): Promise<void> {
		loading = true;
		error = '';
		try {
			apps = await listAppRegistrations();
			members = await admin.listMembers();
			groups = await listGroups();
		} catch (e) {
			error = message(e);
		} finally {
			loading = false;
		}
	}

	async function openApp(id: string, persist = true): Promise<void> {
		busy = id;
		try {
			detail = await getAppRegistration(id);
			effective = await listAppMembers(id);
			openId = id;
			if (persist) {
				try {
					localStorage.setItem(STORAGE_KEY, id);
				} catch {
					// Non-fatal.
				}
			}
		} catch (e) {
			error = message(e);
			close();
		} finally {
			busy = '';
		}
	}

	function close(): void {
		openId = null;
		detail = null;
		effective = [];
		assignId = '';
		try {
			localStorage.removeItem(STORAGE_KEY);
		} catch {
			// Non-fatal.
		}
	}

	function splitLines(value: string): string[] {
		return value
			.split(/\s+/)
			.map((v) => v.trim())
			.filter(Boolean);
	}

	function resetCreate(): void {
		newName = '';
		newType = 'confidential';
		newRedirects = '';
		newScopes = { profile: true, email: true, groups: true, offline_access: true };
		newMode = 'assigned';
	}

	async function create(): Promise<void> {
		error = '';
		notice = '';
		busy = 'create';
		try {
			const created = await createAppRegistration({
				name: newName.trim(),
				client_type: newType,
				redirect_uris: splitLines(newRedirects),
				scopes: ['openid', ...SCOPE_CHOICES.filter((c) => newScopes[c.id]).map((c) => c.id)],
				audience_mode: newMode
			});
			secret = created.client_secret;
			notice = $i18nText('admin.lib.components.Applications.svelte.c376522354');
			showCreate = false;
			resetCreate();
			await load();
			await openApp(created.app.id);
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function rotate(): Promise<void> {
		if (!detail) return;
		error = '';
		busy = 'rotate';
		try {
			const out = await rotateAppSecret(detail.app.id);
			secret = out.client_secret;
			notice = $i18nText('admin.lib.components.Applications.svelte.381f150364');
			await openApp(detail.app.id, false);
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function addAssignment(): Promise<void> {
		if (!detail || !assignId) return;
		error = '';
		busy = 'assign';
		try {
			await addAppAssignment(detail.app.id, assignType, assignId);
			assignId = '';
			notice = $i18nText('admin.lib.components.Applications.svelte.7c48ed8ea8');
			await openApp(detail.app.id, false);
			await load();
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function removeAssignment(type: 'user' | 'group', id: string): Promise<void> {
		if (!detail) return;
		error = '';
		busy = 'assign';
		try {
			const out = await removeAppAssignment(detail.app.id, type, id);
			notice = $i18nText('admin.app.signedOut.7', { count: out.revoked });
			await openApp(detail.app.id, false);
			await load();
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function disable(): Promise<void> {
		if (!detail) return;
		error = '';
		busy = 'disable';
		try {
			const out = await disableAppRegistration(detail.app.id);
			notice = $i18nText('admin.app.signedOut.8', { count: out.revoked });
			await openApp(detail.app.id, false);
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function enable(): Promise<void> {
		if (!detail) return;
		error = '';
		busy = 'enable';
		try {
			await enableAppRegistration(detail.app.id);
			notice = $i18nText('admin.lib.components.Applications.svelte.61b306330f');
			await openApp(detail.app.id, false);
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function revokeAll(): Promise<void> {
		const target = revokeTarget;
		revokeTarget = null;
		if (!target) return;
		error = '';
		busy = 'revoke';
		try {
			const out = await revokeAppConsents(target.id);
			notice = $i18nText('admin.app.signedOut.10', { count: out.revoked });
			await openApp(target.id, false);
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function confirmDelete(): Promise<void> {
		const target = deleteTarget;
		deleteTarget = null;
		if (!target) return;
		error = '';
		busy = 'delete';
		try {
			await deleteAppRegistration(target.id);
			if (openId === target.id) close();
			notice = $i18nText('admin.lib.components.Applications.svelte.39d6357ed8');
			await load();
		} catch (e) {
			error = message(e);
		} finally {
			busy = '';
		}
	}

	async function copy(value: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(value);
			notice = $i18nText('admin.lib.components.Applications.svelte.f077c011f1');
		} catch {
			notice = $i18nText('admin.lib.components.Applications.svelte.12744d845a');
		}
	}

	function memberName(id: string): string {
		return members.find((m) => m.user_id === id)?.email ?? id;
	}

	function groupName(id: string): string {
		return groups.find((g) => g.id === id)?.name ?? id;
	}

	function count(n: number, one: string, many: string): string {
		return `${n} ${n === 1 ? one : many}`;
	}

	function scopeLabel(scope: string): string {
		return SCOPE_CHOICES.find((c) => c.id === scope)?.label ?? scope;
	}

	function audienceLabel(mode: string): string {
		if (mode === 'all_members')
			return $i18nText('admin.lib.components.Applications.svelte.0879c1b2c6');
		if (mode === 'assigned')
			return $i18nText('admin.lib.components.Applications.svelte.1c2321e968');
		return $i18nText('admin.lib.components.Applications.svelte.c492774cfa');
	}
</script>

<div class="card apps">
	<div class="apps-toolbar">
		<p class="apps-intro">
			{$i18nText('admin.app.intro')}
		</p>
		<div class="card-actions apps-toolbar-actions">
			<button class="btn btn--ghost" onclick={load} disabled={loading}
				>{$i18nText('admin.lib.components.Applications.svelte.f8dd616081')}</button
			>
			{#if !showCreate}
				<button class="btn btn--primary" onclick={() => (showCreate = true)}
					>{$i18nText('admin.lib.components.Applications.svelte.8fb02c2450')}</button
				>
			{/if}
		</div>
	</div>

	{#if error}<div class="msg--error" role="alert">{error}</div>{/if}
	{#if notice}<div class="msg--success" role="status">{notice}</div>{/if}

	{#if secret}
		<div class="apps-secret" role="status">
			<div class="apps-section-title">
				{$i18nText('admin.lib.components.Applications.svelte.d5ed40c1e9')}
			</div>
			<p class="admin-help">{$i18nText('admin.lib.components.Applications.svelte.bc4bae7e5d')}</p>
			<code class="apps-code apps-code--block">{secret}</code>
			<div class="card-actions">
				<button class="btn btn--primary btn--sm" onclick={() => copy(secret)}
					>{$i18nText('admin.lib.components.Applications.svelte.6b07eb3892')}</button
				>
				<button class="btn btn--ghost btn--sm" onclick={() => (secret = '')}
					>{$i18nText('admin.lib.components.Applications.svelte.fdf17b5665')}</button
				>
			</div>
		</div>
	{/if}

	{#if showCreate}
		<div class="apps-form">
			<div class="apps-section-title">
				{$i18nText('admin.lib.components.Applications.svelte.a14d47d06e')}
			</div>
			<div class="field">
				<label for="app-name"
					>{$i18nText('admin.lib.components.Applications.svelte.d960d0190f')}</label
				>
				<input
					id="app-name"
					bind:value={newName}
					placeholder={$i18nText('admin.lib.components.Applications.svelte.f241af4ed8')}
				/>
				<p class="apps-hint">{$i18nText('admin.lib.components.Applications.svelte.52db7f9018')}</p>
			</div>
			<div class="field">
				<label for="app-redirects"
					>{$i18nText('admin.lib.components.Applications.svelte.76e5e0403e')}</label
				>
				<textarea
					id="app-redirects"
					bind:value={newRedirects}
					rows="2"
					placeholder="https://grafana.example.com/login/generic_oauth"
				></textarea>
				<p class="apps-hint">{$i18nText('admin.lib.components.Applications.svelte.cfdfc53e5d')}</p>
			</div>
			<div class="field">
				<label for="app-type"
					>{$i18nText('admin.lib.components.Applications.svelte.43273046bf')}</label
				>
				<Select
					id="app-type"
					bind:value={newType}
					options={[
						{
							value: 'confidential' as const,
							label: $i18nText('admin.lib.components.Applications.svelte.8f99b7ea4a')
						},
						{
							value: 'public' as const,
							label: $i18nText('admin.lib.components.Applications.svelte.184b43dc06')
						}
					]}
				/>
			</div>
			<fieldset class="apps-choices">
				<legend>{$i18nText('admin.lib.components.Applications.svelte.5c52193d8c')}</legend>
				{#each SCOPE_CHOICES as choice (choice.id)}
					<label class="apps-choice">
						<input type="checkbox" bind:checked={newScopes[choice.id]} />
						<span><strong>{choice.label}</strong> <span class="apps-hint">{choice.hint}</span></span
						>
					</label>
				{/each}
			</fieldset>
			<div class="field">
				<label for="app-mode"
					>{$i18nText('admin.lib.components.Applications.svelte.661ea2f16b')}</label
				>
				<Select
					id="app-mode"
					bind:value={newMode}
					options={[
						{
							value: 'assigned' as const,
							label: $i18nText('admin.lib.components.Applications.svelte.fbc1cdb840')
						},
						{
							value: 'all_members' as const,
							label: $i18nText('admin.lib.components.Applications.svelte.6186ccead6')
						},
						{
							value: 'disabled' as const,
							label: $i18nText('admin.lib.components.Applications.svelte.e1d98f5507')
						}
					]}
				/>
			</div>
			<div class="card-actions">
				<button
					class="btn btn--primary"
					onclick={create}
					disabled={busy === 'create' || !newName.trim()}
				>
					{busy === 'create'
						? $i18nText('admin.lib.components.Applications.svelte.f2a2d5ca03')
						: $i18nText('admin.lib.components.Applications.svelte.88bb096bdc')}
				</button>
				<button
					class="btn btn--ghost"
					onclick={() => {
						showCreate = false;
						resetCreate();
					}}
					disabled={busy === 'create'}
					>{$i18nText('admin.lib.components.Applications.svelte.73fcb278d5')}</button
				>
			</div>
		</div>
	{/if}

	{#if loading}
		<div class="admin-empty">
			{$i18nText('admin.lib.components.Applications.svelte.b9c2a7b288')}
		</div>
	{:else if apps.length === 0}
		{#if !showCreate}
			<div class="apps-empty">
				<div class="apps-empty-title">
					{$i18nText('admin.lib.components.Applications.svelte.c7a1132a72')}
				</div>
				<p class="admin-help">{$i18nText('admin.lib.components.Applications.svelte.b1b132be62')}</p>
			</div>
		{/if}
	{:else}
		<ul class="apps-list">
			{#each apps as app (app.id)}
				<li class="apps-item" class:apps-item--open={openId === app.id}>
					<button
						class="shared-row apps-row"
						onclick={() => (openId === app.id ? close() : openApp(app.id))}
						aria-expanded={openId === app.id}
					>
						<span class="apps-name">{app.name}</span>
						<span class="apps-badge" class:apps-badge--on={app.status === 'active'}
							>{app.status === 'active'
								? $i18nText('admin.lib.components.Applications.svelte.d3d343a795')
								: app.status === 'disabled'
									? $i18nText('admin.lib.components.Applications.svelte.42952faaaf')
									: app.status}</span
						>
						<span class="apps-meta"
							>{app.audience_mode === 'all_members'
								? $i18nText('admin.lib.components.Applications.svelte.ef7cb190b8')
								: app.audience_mode === 'disabled'
									? $i18nText('admin.lib.components.Applications.svelte.8758dd2c81')
									: count(
											app.assignment_count,
											$i18nText('context.573d4929d8358702'),
											$i18nText('context.48486bbb474d2eb7')
										)}</span
						>
						<span class="apps-chevron" aria-hidden="true">{openId === app.id ? '▾' : '▸'}</span>
					</button>

					{#if openId === app.id && detail}
						<div class="apps-detail">
							<div class="apps-section">
								<div class="apps-section-title">
									{$i18nText('admin.lib.components.Applications.svelte.95febc323f')}
								</div>
								<p class="admin-help">
									{$i18nText('dynamic.90496aac7ff9cacb', { p0: String(detail.app.name) })}
								</p>
								<dl class="apps-dl">
									<dt>{$i18nText('admin.lib.components.Applications.svelte.31aa681b95')}</dt>
									<dd>
										<code class="apps-code">{detail.app.client_id}</code>
										<button
											class="btn btn--ghost btn--sm"
											onclick={() => copy(detail!.app.client_id)}
											>{$i18nText('admin.lib.components.Applications.svelte.917a581afa')}</button
										>
									</dd>
									<dt>{$i18nText('admin.lib.components.Applications.svelte.db70f36fc5')}</dt>
									<dd>
										{#if detail.issuer}
											<code class="apps-code">{detail.issuer}</code>
											<button class="btn btn--ghost btn--sm" onclick={() => copy(detail!.issuer!)}
												>{$i18nText('admin.lib.components.Applications.svelte.4ccf74c2f2')}</button
											>
										{:else}
											{$i18nText('admin.lib.components.Applications.svelte.1f902790df')}
										{/if}
									</dd>
									<dt>{$i18nText('admin.lib.components.Applications.svelte.85219ad51e')}</dt>
									<dd>
										{#each detail.app.redirect_uris as uri (uri)}<code
												class="apps-code apps-code--line">{uri}</code
											>{/each}
									</dd>
									<dt>{$i18nText('admin.lib.components.Applications.svelte.fb8030d355')}</dt>
									<dd>
										{detail.app.scopes
											.filter((sc) => sc !== 'openid')
											.map(scopeLabel)
											.join(', ') ||
											$i18nText('admin.lib.components.Applications.svelte.66adb95b68')}
									</dd>
									{#if detail.app.client_type === 'confidential'}
										<dt>{$i18nText('admin.lib.components.Applications.svelte.09a0e78b03')}</dt>
										<dd>
											{$i18nText('label.a861712855b1ed20ad14.41')}
											{$i18nText('label.a861712855b1ed20ad14.42')} (<code class="apps-code"
												>client_secret_post</code
											>). {$i18nText('label.a861712855b1ed20ad14.43')}
											<code class="apps-code">auth_style = InParams</code>.
										</dd>
									{/if}
								</dl>
							</div>

							<div class="apps-section">
								<div class="apps-section-title">
									{$i18nText('admin.lib.components.Applications.svelte.16eab4920f')}
								</div>
								<p class="admin-help">{audienceLabel(detail.app.audience_mode)}.</p>
								{#if detail.assignments.length === 0}
									<p class="admin-help">
										{$i18nText('admin.lib.components.Applications.svelte.72c67bd6cb')}
									</p>
								{:else}
									<ul class="apps-people">
										{#each detail.assignments as a (a.principal_type + a.principal_id)}
											<li>
												<span
													>{a.principal_type === 'user'
														? a.email || a.name || memberName(a.principal_id)
														: a.name || groupName(a.principal_id)}</span
												>
												<span class="apps-meta"
													>{a.principal_type === 'user'
														? $i18nText('admin.lib.components.Applications.svelte.f3c2d36a6e')
														: $i18nText(
																'admin.lib.components.Applications.svelte.f28a1b1da1'
															)}</span
												>
												<button
													class="btn btn--ghost btn--sm"
													onclick={() => removeAssignment(a.principal_type, a.principal_id)}
													disabled={!!busy}
												>
													{$i18nText('admin.lib.components.Applications.svelte.a5b9dc53ee')}
												</button>
											</li>
										{/each}
									</ul>
								{/if}

								<div class="apps-assign">
									<Select
										bind:value={assignType}
										ariaLabel={$i18nText('admin.lib.components.Applications.svelte.9bbfa2971f')}
										options={[
											{
												value: 'user' as const,
												label: $i18nText('admin.lib.components.Applications.svelte.fafd2b2aec')
											},
											{
												value: 'group' as const,
												label: $i18nText('admin.lib.components.Applications.svelte.fb73546551')
											}
										]}
									/>
									<Select
										bind:value={assignId}
										ariaLabel={$i18nText('admin.lib.components.Applications.svelte.553fb6eaf4')}
										options={[
											{
												value: '',
												label: $i18nText('admin.lib.components.Applications.svelte.5a820dd93e')
											},
											...(assignType === 'user'
												? members.map((m) => ({ value: m.user_id, label: m.email }))
												: groups
														.filter((g) => g.type === 'security')
														.map((g) => ({ value: g.id, label: g.name })))
										]}
									/>
									<button
										class="btn btn--primary btn--sm"
										onclick={addAssignment}
										disabled={!!busy || !assignId}
										>{$i18nText('admin.lib.components.Applications.svelte.0056b4ed94')}</button
									>
								</div>
							</div>

							<div class="apps-section">
								<div class="apps-section-title">
									{$i18nText('admin.lib.components.Applications.svelte.a4ce82944d')}
								</div>
								{#if effective.length === 0}
									<p class="admin-help">
										{$i18nText('admin.lib.components.Applications.svelte.65078f0dac')}
									</p>
								{:else}
									<ul class="apps-people">
										{#each effective as m (m.user_id)}<li><span>{m.email}</span></li>{/each}
									</ul>
								{/if}
							</div>

							<div class="apps-actions">
								{#if detail.app.client_type === 'confidential'}
									<button class="btn btn--ghost btn--sm" onclick={rotate} disabled={!!busy}
										>{$i18nText('admin.lib.components.Applications.svelte.79ff5f9db3')}</button
									>
								{/if}
								{#if detail.app.status === 'active'}
									<button class="btn btn--ghost btn--sm" onclick={disable} disabled={!!busy}
										>{$i18nText('admin.lib.components.Applications.svelte.ae737e1d50')}</button
									>
								{:else}
									<button class="btn btn--ghost btn--sm" onclick={enable} disabled={!!busy}
										>{$i18nText('admin.lib.components.Applications.svelte.bb7188ddb9')}</button
									>
								{/if}
								<button
									class="btn btn--ghost btn--sm"
									onclick={() => (revokeTarget = app)}
									disabled={!!busy}
									>{$i18nText('admin.lib.components.Applications.svelte.1fd229f78f')}</button
								>
								<span class="apps-actions-spacer"></span>
								<button
									class="btn btn--danger-ghost btn--sm"
									onclick={() => (deleteTarget = app)}
									disabled={!!busy}
									>{$i18nText('admin.lib.components.Applications.svelte.e590db5902')}</button
								>
							</div>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>

{#if deleteTarget}
	<ConfirmDialog
		title={$i18nText('admin.lib.components.Applications.svelte.23c723abe6')}
		message={$i18nText('dynamic.cf088049f6b6b1cc', { p0: String(deleteTarget.name) })}
		confirmLabel={$i18nText('admin.lib.components.Applications.svelte.09af94e7d5')}
		onconfirm={confirmDelete}
		oncancel={() => (deleteTarget = null)}
	/>
{/if}
{#if revokeTarget}
	<ConfirmDialog
		title={$i18nText('admin.lib.components.Applications.svelte.9a558cd4ad')}
		message={$i18nText('dynamic.ed484c3ca74fc80f', { p0: String(revokeTarget.name) })}
		confirmLabel={$i18nText('admin.lib.components.Applications.svelte.018e1f88c0')}
		onconfirm={revokeAll}
		oncancel={() => (revokeTarget = null)}
	/>
{/if}

<style>
	.apps-toolbar {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
		flex-wrap: wrap;
	}
	.apps-intro {
		max-width: 62ch;
		font-size: 13px;
		line-height: 1.5;
		color: var(--color-text-secondary);
		margin: 0;
	}
	.apps-toolbar-actions {
		margin-top: 0;
	}

	.apps-section-title {
		font-size: 13px;
		font-weight: 600;
		color: var(--color-text-primary);
	}
	.apps-hint {
		font-size: 12px;
		line-height: 1.45;
		font-weight: 400;
		color: var(--color-text-tertiary);
		margin: 0;
	}

	/* The form reads as one column of a comfortable width, not the width of the page. */
	.apps-form {
		margin-top: 16px;
		padding: 20px;
		max-width: 560px;
		display: flex;
		flex-direction: column;
		gap: 16px;
		border: 1px solid var(--color-border-primary);
		border-radius: var(--radius-sm);
		background-color: var(--color-bg-primary);
	}
	.apps-form .card-actions {
		margin-top: 4px;
	}
	.apps-form textarea {
		padding: 7px 10px;
		font: inherit;
		font-size: 13px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-secondary);
		color: var(--color-text-primary);
		outline: none;
	}
	.apps-form textarea {
		resize: vertical;
		line-height: 1.5;
	}
	.apps-form textarea:focus {
		border-color: var(--color-accent);
		box-shadow: 0 0 0 2px var(--color-accent-subtle);
	}
	.apps-choices {
		border: 0;
		padding: 0;
		margin: 0;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.apps-choices legend {
		font-size: 12px;
		font-weight: 500;
		color: var(--color-text-secondary);
		padding: 0;
		margin-bottom: 6px;
	}
	.apps-choice {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		font-size: 13px;
		color: var(--color-text-primary);
		cursor: pointer;
	}
	.apps-choice input {
		margin-top: 3px;
		accent-color: var(--color-accent);
	}
	.apps-choice strong {
		font-weight: 500;
	}

	.apps-secret {
		margin-top: 16px;
		padding: 16px;
		max-width: 560px;
		border-radius: var(--radius-sm);
		border: 1px solid var(--color-accent-selection-border);
		background-color: var(--color-accent-subtle);
	}
	.apps-code {
		font-family: var(--font-mono);
		font-size: 12px;
		padding: 2px 6px;
		border-radius: var(--radius-sm);
		background-color: var(--color-bg-tertiary);
		color: var(--color-text-primary);
		overflow-wrap: anywhere;
	}
	.apps-code--block {
		display: block;
		margin-top: 8px;
		padding: 8px 10px;
		background-color: var(--color-bg-primary);
	}
	.apps-code--line {
		display: block;
		width: fit-content;
		max-width: 100%;
		margin-bottom: 4px;
	}

	.apps-empty {
		margin-top: 16px;
		padding: 28px 20px;
		text-align: center;
		border: 1px dashed var(--color-border-primary);
		border-radius: var(--radius-sm);
	}
	.apps-empty-title {
		font-size: 14px;
		font-weight: 600;
		color: var(--color-text-primary);
	}
	.apps-empty .admin-help {
		margin: 6px auto 0;
		max-width: 52ch;
	}

	.apps-list {
		list-style: none;
		margin: 16px 0 0;
		padding: 0;
		border: 1px solid var(--color-border-primary);
		border-radius: var(--radius-sm);
	}
	.apps-item + .apps-item {
		border-top: 1px solid var(--color-border-primary);
	}
	.apps-row {
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		padding: 12px 16px;
		border: 0;
		background: none;
		font: inherit;
		font-size: 13px;
		text-align: left;
		color: var(--color-text-primary);
		cursor: pointer;
	}
	.apps-row:hover {
		background-color: var(--color-row-hover);
	}
	.apps-item--open > .apps-row {
		background-color: var(--color-accent-selection);
	}
	.apps-name {
		font-weight: 600;
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.apps-meta {
		font-size: 12px;
		color: var(--color-text-secondary);
	}
	.apps-chevron {
		width: 12px;
		color: var(--color-text-tertiary);
	}
	.apps-badge {
		font-size: 11px;
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		color: var(--color-text-secondary);
		background-color: var(--color-bg-tertiary);
	}
	.apps-badge--on {
		color: var(--color-accent);
		background-color: var(--color-accent-subtle);
	}

	.apps-detail {
		padding: 4px 16px 16px;
		display: flex;
		flex-direction: column;
		gap: 20px;
		border-top: 1px solid var(--color-border-primary);
	}
	.apps-section {
		padding-top: 16px;
	}
	.apps-section .admin-help {
		margin-top: 4px;
	}
	.apps-dl {
		display: grid;
		grid-template-columns: minmax(140px, max-content) 1fr;
		gap: 10px 16px;
		margin: 12px 0 0;
		font-size: 13px;
		align-items: baseline;
	}
	.apps-dl dt {
		color: var(--color-text-secondary);
	}
	.apps-dl dd {
		margin: 0;
		color: var(--color-text-primary);
		line-height: 1.6;
	}
	.apps-people {
		list-style: none;
		margin: 10px 0 0;
		padding: 0;
		max-width: 560px;
		border: 1px solid var(--color-border-primary);
		border-radius: var(--radius-sm);
	}
	.apps-people li {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 8px 12px;
		font-size: 13px;
	}
	.apps-people li + li {
		border-top: 1px solid var(--color-border-primary);
	}
	.apps-people li > span:first-child {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.apps-assign {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		margin-top: 12px;
	}
	.apps-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		flex-wrap: wrap;
		padding-top: 16px;
		border-top: 1px solid var(--color-border-primary);
	}
	.apps-actions-spacer {
		flex: 1;
	}

	@media (max-width: 640px) {
		.apps-dl {
			grid-template-columns: 1fr;
			gap: 2px 0;
		}
		.apps-dl dd {
			margin-bottom: 10px;
		}
	}
</style>
