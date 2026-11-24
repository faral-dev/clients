<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, tick } from 'svelte';
	import { session } from '$lib/stores/session.svelte.js';
	import {
		getAccessDirectory,
		previewAccess,
		retryAccess,
		groupSources,
		resourcePeople,
		type AccessDirectory,
		type AccessChange,
		type AccessPlan,
		type AccessOperation
	} from '$lib/api/access.js';
	import { allowOlderMessages } from '$lib/crypto/resource-crypto.js';
	import { applyAccessPlan, unconfirmedNote } from '$lib/crypto/access.js';
	import UnlockKeys from './UnlockKeys.svelte';
	import Select from '@faral/ui/Select.svelte';
	import { vault } from '$lib/crypto/vault.svelte.js';
	let {
		kind,
		id,
		onchange = () => {}
	}: {
		kind: 'member' | 'department' | 'group' | 'resource';
		id: string;
		onchange?: () => void | Promise<void>;
	} = $props();
	let directory = $state<AccessDirectory | null>(null);
	let operation = $state<AccessOperation | null>(null);
	let plan = $state<AccessPlan | null>(null);
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	let previewElement: HTMLDivElement | undefined = $state();
	let choice = $state('');
	let resourceChoice = $state('');
	let principalType = $state<'group' | 'user'>('group');
	let access = $state('read');
	let department = $state('');
	let historyUser = $state('');
	const selectedResource = $derived(
		directory?.resources.find((r) => r.id === (kind === 'resource' ? id : resourceChoice))
	);
	const accessOptions = $derived([
		{ value: 'read', label: $i18nText('admin.lib.components.AccessManagement.svelte.791dafe66f') },
		{
			value: 'edit',
			label:
				selectedResource?.type === 'mailbox'
					? $i18nText('admin.lib.components.AccessManagement.svelte.74be759760')
					: $i18nText('admin.lib.components.AccessManagement.svelte.4819b7b969')
		}
	]);
	const editable = $derived(!busy && !operation);
	const storageKey = $derived(`faral:access:${kind}:${id}`);
	function persist() {
		try {
			localStorage.setItem(
				storageKey,
				JSON.stringify({ choice, resourceChoice, principalType, access, department, historyUser })
			);
		} catch {
			/* Storage is optional. */
		}
	}
	async function load() {
		try {
			const data = await getAccessDirectory();
			// Empty SQL collections may be encoded as null by older store methods.
			directory = {
				...data.directory,
				members: data.directory.members ?? [],
				departments: data.directory.departments ?? [],
				groups: data.directory.groups ?? [],
				resources: data.directory.resources ?? []
			};
			operation = data.operation;
			department = directory.members.find((m) => m.user_id === id)?.department_id ?? '';
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.AccessManagement.svelte.616c77ccfe');
		}
	}
	onMount(async () => {
		await load();
		try {
			const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
			if (saved) {
				choice = saved.choice ?? '';
				resourceChoice = saved.resourceChoice ?? '';
				principalType = saved.principalType ?? 'group';
				access = saved.access ?? 'read';
				department = saved.department ?? department;
				historyUser = saved.historyUser ?? '';
			}
		} catch {
			/* A missing or corrupt saved view starts fresh. */
		}
	});
	async function preview(change: AccessChange) {
		busy = true;
		error = '';
		notice = '';
		persist();
		try {
			plan = await previewAccess(change);
			await tick();
			previewElement?.focus();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.AccessManagement.svelte.58910364dc');
			await load();
		} finally {
			busy = false;
		}
	}
	async function apply() {
		if (!plan) return;
		busy = true;
		error = '';
		try {
			const result = await applyAccessPlan(plan, session.user?.tenantId ?? '');
			plan = null;
			notice =
				(result.status === 'completed'
					? $i18nText('admin.lib.components.AccessManagement.svelte.35a6d0fd4f')
					: $i18nText('context.ccc6f274cc2f6500')) + unconfirmedNote(result.unconfirmed);
			await load();
			await onchange();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.AccessManagement.svelte.ae5481455e');
			await load();
		} finally {
			busy = false;
		}
	}
	async function retry() {
		if (!operation) return;
		busy = true;
		error = '';
		try {
			const result = await retryAccess(operation.id);
			notice =
				result.operation.status === 'completed'
					? $i18nText('admin.lib.components.AccessManagement.svelte.66e27a7705')
					: $i18nText('admin.lib.components.AccessManagement.svelte.7a73f61136');
			await load();
			await onchange();
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.AccessManagement.svelte.640acaf325');
		} finally {
			busy = false;
		}
	}
	async function grantHistory() {
		if (!historyUser) return;
		busy = true;
		error = '';
		notice = '';
		try {
			const count = await allowOlderMessages(id, historyUser, session.user?.tenantId ?? '');
			notice = count
				? $i18nText('dynamic.bd5d23684a8a3587', { p0: String(count) })
				: $i18nText('admin.lib.components.AccessManagement.svelte.e88695dbc9');
		} catch (e) {
			error =
				e instanceof Error
					? e.message
					: $i18nText('admin.lib.components.AccessManagement.svelte.07a3e070e8');
		} finally {
			busy = false;
		}
	}
	function permissionLabel(values: string[]) {
		return values
			.map(
				(value) =>
					({
						read: $i18nText('admin.lib.components.AccessManagement.svelte.0c1489a061'),
						send_as: $i18nText('admin.lib.components.AccessManagement.svelte.c02a189f90'),
						view: $i18nText('admin.lib.components.AccessManagement.svelte.f4befa0e1e'),
						edit: $i18nText('admin.lib.components.AccessManagement.svelte.b30614d4a3')
					})[value] ?? value
			)
			.join(' · ');
	}
	function permissions() {
		return selectedResource?.type === 'mailbox'
			? access === 'edit'
				? ['read', 'send_as']
				: ['read']
			: access === 'edit'
				? ['view', 'edit']
				: ['view'];
	}
	function grant() {
		preview({
			kind: 'grant',
			resource_id: kind === 'resource' ? id : resourceChoice,
			principal_type: kind === 'group' ? 'group' : principalType,
			principal_id: kind === 'group' ? id : choice,
			permissions: permissions()
		});
	}
	function principalLabel(type: string, principal: string) {
		return type === 'group'
			? directory?.groups.find((g) => g.id === principal)?.name
			: directory?.members.find((m) => m.user_id === principal)?.email;
	}
</script>

<section
	class="access-panel"
	aria-label={$i18nText('admin.lib.components.AccessManagement.svelte.ce06e62728')}
>
	{#if error}<div class="msg msg--error" role="alert">
			{error}
			<button class="btn btn--ghost" onclick={load}
				>{$i18nText('admin.lib.components.AccessManagement.svelte.63d7f68b6f')}</button
			>
		</div>{/if}
	{#if notice}<p class="msg msg--success" role="status">{notice}</p>{/if}
	{#if operation}<div class="msg msg--error" role="status">
			{$i18nText('admin.lib.components.AccessManagement.svelte.a36db59933')}
			<button class="btn btn--primary" disabled={busy} onclick={retry}
				>{$i18nText('admin.lib.components.AccessManagement.svelte.db7eed7d70')}</button
			>
		</div>{/if}
	{#if !directory}<p>
			{$i18nText('admin.lib.components.AccessManagement.svelte.e980ccd911')}
		</p>{:else if kind === 'member'}
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.486b94a102')}</h3>
		<div class="access-form">
			<div class="field">
				<label for="department-{id}"
					>{$i18nText('admin.lib.components.AccessManagement.svelte.9778f095ba')}</label
				><Select
					id="department-{id}"
					bind:value={department}
					onchange={persist}
					disabled={!editable}
					options={[
						{
							value: '',
							label: $i18nText('admin.lib.components.AccessManagement.svelte.0dfa8c4819')
						},
						...directory.departments.map((d) => ({ value: d.id, label: d.name }))
					]}
				/>
			</div>
			<button
				class="btn btn--primary"
				disabled={!editable}
				onclick={() =>
					preview({ kind: 'department', user_id: id, department_id: department || null })}
				>{$i18nText('admin.lib.components.AccessManagement.svelte.ae28e29252')}</button
			>
		</div>
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.dc17e321f4')}</h3>
		<ul>
			{#each directory.groups.filter((g) => groupSources(directory!, g.id, id).length) as g}<li>
					<span>{g.name} <small>{groupSources(directory, g.id, id).join(' · ')}</small></span
					>{#if directory.manual.some((m) => m.group_id === g.id && m.user_id === id)}<button
							class="btn btn--ghost"
							disabled={!editable}
							onclick={() =>
								preview({ kind: 'group_member', user_id: id, group_id: g.id, remove: true })}
							>{$i18nText('admin.lib.components.AccessManagement.svelte.a468256e8f')}</button
						>{/if}
				</li>{/each}
		</ul>
		<div class="access-form">
			<div class="field">
				<label for="member-group-{id}"
					>{$i18nText('admin.lib.components.AccessManagement.svelte.db6d8bc0f6')}</label
				><Select
					id="member-group-{id}"
					bind:value={choice}
					onchange={persist}
					disabled={!editable}
					options={[
						{
							value: '',
							label: $i18nText('admin.lib.components.AccessManagement.svelte.6b7f41c272')
						},
						...directory.groups
							.filter(
								(g) => !directory!.manual.some((m) => m.group_id === g.id && m.user_id === id)
							)
							.map((g) => ({ value: g.id, label: g.name }))
					]}
				/>
			</div>
			<button
				class="btn btn--primary"
				disabled={!choice || !editable}
				onclick={() => preview({ kind: 'group_member', group_id: choice, user_id: id })}
				>{$i18nText('admin.lib.components.AccessManagement.svelte.0861830150')}</button
			>
		</div>
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.a90e88909e')}</h3>
		<ul>
			{#each directory.resources as r}{@const person = resourcePeople(directory, r.id).find(
					(m) => m.user_id === id
				)}{#if person}<li>
						<span
							>{r.name}<small
								>{permissionLabel(person.permissions)} · {person.sources.join(', ')}</small
							></span
						>
					</li>{/if}{/each}
		</ul>
	{:else if kind === 'department'}
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.406956466c')}</h3>
		<ul>
			{#each directory.members.filter((m) => m.department_id === id) as m}<li>
					<a href="/members/{m.user_id}">{m.email}</a>
				</li>{/each}
		</ul>
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.e1a528af7c')}</h3>
		<p>{$i18nText('admin.lib.components.AccessManagement.svelte.e98dcc7cd3')}</p>
		<ul>
			{#each directory.department_groups.filter((l) => l.department_id === id) as link}<li>
					<span>{directory.groups.find((g) => g.id === link.group_id)?.name}</span><button
						class="btn btn--ghost"
						disabled={!editable}
						onclick={() =>
							preview({
								kind: 'department_group',
								department_id: id,
								group_id: link.group_id,
								remove: true
							})}>{$i18nText('admin.lib.components.AccessManagement.svelte.d8a5f1fb1c')}</button
					>
				</li>{/each}
		</ul>
		<div class="access-form">
			<div class="field">
				<label for="department-group-{id}"
					>{$i18nText('admin.lib.components.AccessManagement.svelte.70c14c90d5')}</label
				><Select
					id="department-group-{id}"
					bind:value={choice}
					onchange={persist}
					disabled={!editable}
					options={[
						{
							value: '',
							label: $i18nText('admin.lib.components.AccessManagement.svelte.80a19091d6')
						},
						...directory.groups
							.filter(
								(g) =>
									g.type === 'security' &&
									!directory!.department_groups.some(
										(l) => l.group_id === g.id && l.department_id === id
									)
							)
							.map((g) => ({ value: g.id, label: g.name }))
					]}
				/>
			</div>
			<button
				class="btn btn--primary"
				disabled={!choice || !editable}
				onclick={() => preview({ kind: 'department_group', department_id: id, group_id: choice })}
				>{$i18nText('admin.lib.components.AccessManagement.svelte.0cbd153f04')}</button
			>
		</div>
	{:else if kind === 'group'}
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.cc18dae21b')}</h3>
		<ul>
			{#each directory.members.filter((m) => groupSources(directory!, id, m.user_id).length) as m}<li
				>
					<span>{m.email}<small>{groupSources(directory, id, m.user_id).join(' · ')}</small></span
					>{#if directory.manual.some((l) => l.group_id === id && l.user_id === m.user_id)}<button
							class="btn btn--ghost"
							disabled={!editable}
							onclick={() =>
								preview({ kind: 'group_member', group_id: id, user_id: m.user_id, remove: true })}
							>{$i18nText('admin.lib.components.AccessManagement.svelte.a49df9366f')}</button
						>{/if}
				</li>{/each}
		</ul>
		<div class="access-form">
			<div class="field">
				<label for="group-member-{id}"
					>{$i18nText('admin.lib.components.AccessManagement.svelte.03fec67879')}</label
				><Select
					id="group-member-{id}"
					bind:value={choice}
					onchange={persist}
					disabled={!editable}
					options={[
						{
							value: '',
							label: $i18nText('admin.lib.components.AccessManagement.svelte.fdfc93c42d')
						},
						...directory.members
							.filter(
								(m) => !directory!.manual.some((l) => l.group_id === id && l.user_id === m.user_id)
							)
							.map((m) => ({ value: m.user_id, label: m.email }))
					]}
				/>
			</div>
			<button
				class="btn btn--primary"
				disabled={!choice || !editable}
				onclick={() => preview({ kind: 'group_member', group_id: id, user_id: choice })}
				>{$i18nText('admin.lib.components.AccessManagement.svelte.23a421ee97')}</button
			>
		</div>
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.6f46ce0028')}</h3>
		<ul>
			{#each directory.department_groups.filter((l) => l.group_id === id) as l}<li>
					<span>{directory.departments.find((d) => d.id === l.department_id)?.name}</span><button
						class="btn btn--ghost"
						disabled={!editable}
						onclick={() =>
							preview({
								kind: 'department_group',
								department_id: l.department_id,
								group_id: id,
								remove: true
							})}>{$i18nText('admin.lib.components.AccessManagement.svelte.915ce1369f')}</button
					>
				</li>{/each}
		</ul>
		{#if directory.groups.find((g) => g.id === id)?.type === 'security'}
			<div class="access-form">
				<div class="field">
					<label for="group-department-{id}"
						>{$i18nText('admin.lib.components.AccessManagement.svelte.81f9dffe32')}</label
					><Select
						id="group-department-{id}"
						bind:value={department}
						onchange={persist}
						disabled={!editable}
						options={[
							{
								value: '',
								label: $i18nText('admin.lib.components.AccessManagement.svelte.3f8e98244f')
							},
							...directory.departments
								.filter(
									(d) =>
										!directory!.department_groups.some(
											(l) => l.department_id === d.id && l.group_id === id
										)
								)
								.map((d) => ({ value: d.id, label: d.name }))
						]}
					/>
				</div>
				<button
					class="btn btn--primary"
					disabled={!department || !editable}
					onclick={() =>
						preview({ kind: 'department_group', group_id: id, department_id: department })}
					>{$i18nText('admin.lib.components.AccessManagement.svelte.8ce1a65a88')}</button
				>
			</div>
			<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.bc3fae978a')}</h3>
			<ul>
				{#each directory.grants.filter((g) => g.principal_type === 'group' && g.principal_id === id) as g}<li
					>
						<span
							>{directory.resources.find((r) => r.id === g.resource_id)?.name}<small
								>{permissionLabel(g.permissions)}</small
							></span
						><button
							class="btn btn--ghost"
							disabled={!editable}
							onclick={() =>
								preview({
									kind: 'grant',
									resource_id: g.resource_id,
									principal_type: 'group',
									principal_id: id,
									remove: true
								})}>{$i18nText('admin.lib.components.AccessManagement.svelte.f95d89d547')}</button
						>
					</li>{/each}
			</ul>
			<div class="access-form">
				<div class="field">
					<label for="group-resource-{id}"
						>{$i18nText('admin.lib.components.AccessManagement.svelte.c05f926d42')}</label
					><Select
						id="group-resource-{id}"
						bind:value={resourceChoice}
						onchange={persist}
						disabled={!editable}
						options={[
							{
								value: '',
								label: $i18nText('admin.lib.components.AccessManagement.svelte.3b98655ea6')
							},
							...directory.resources
								.filter((r) => r.type !== 'drive')
								.map((r) => ({ value: r.id, label: r.name }))
						]}
					/>
				</div>
				<label class="field"
					><span class="access-label"
						>{$i18nText('admin.lib.components.AccessManagement.svelte.23e6eb90fa')}</span
					><Select
						ariaLabel={$i18nText('admin.lib.components.AccessManagement.svelte.23e6eb90fa')}
						bind:value={access}
						onchange={persist}
						options={accessOptions}
					/></label
				><button class="btn btn--primary" disabled={!resourceChoice || !editable} onclick={grant}
					>{$i18nText('admin.lib.components.AccessManagement.svelte.cef85beb1b')}</button
				>
			</div>
		{/if}
	{:else}
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.6238f4c6f2')}</h3>
		<ul>
			{#each directory.grants.filter((g) => g.resource_id === id) as g}<li>
					<span
						>{principalLabel(g.principal_type, g.principal_id)}
						<small>{g.principal_type} · {permissionLabel(g.permissions)}</small></span
					><button
						class="btn btn--ghost"
						disabled={!editable}
						onclick={() =>
							preview({
								kind: 'grant',
								resource_id: id,
								principal_type: g.principal_type,
								principal_id: g.principal_id,
								remove: true
							})}>{$i18nText('admin.lib.components.AccessManagement.svelte.f1961831e9')}</button
					>
				</li>{/each}
		</ul>
		<div class="access-form">
			<div class="field">
				<label for="resource-principal-type-{id}"
					>{$i18nText('admin.lib.components.AccessManagement.svelte.2fc69440bc')}</label
				><Select
					id="resource-principal-type-{id}"
					bind:value={principalType}
					onchange={() => {
						choice = '';
						persist();
					}}
					options={[
						{
							value: 'group' as const,
							label: $i18nText('admin.lib.components.AccessManagement.svelte.1c7dc92cb7')
						},
						{
							value: 'user' as const,
							label: $i18nText('admin.lib.components.AccessManagement.svelte.93a8cb33fd')
						}
					]}
				/>
			</div>
			<label class="field"
				><span class="access-label"
					>{$i18nText('admin.lib.components.AccessManagement.svelte.5189bd1ea9')}</span
				><Select
					ariaLabel={$i18nText('admin.lib.components.AccessManagement.svelte.5189bd1ea9')}
					bind:value={choice}
					onchange={persist}
					options={[
						{
							value: '',
							label: $i18nText('dynamic.b73dee8abcf9a6af', { p0: String(principalType) })
						},
						...(principalType === 'group'
							? directory.groups
									.filter((g) => g.type === 'security')
									.map((g) => ({ value: g.id, label: g.name }))
							: directory.members.map((m) => ({ value: m.user_id, label: m.email })))
					]}
				/></label
			><label class="field"
				><span class="access-label"
					>{$i18nText('admin.lib.components.AccessManagement.svelte.460ddf3553')}</span
				><Select
					ariaLabel={$i18nText('admin.lib.components.AccessManagement.svelte.460ddf3553')}
					bind:value={access}
					onchange={persist}
					options={accessOptions}
				/></label
			><button class="btn btn--primary" disabled={!choice || !editable} onclick={grant}
				>{$i18nText('admin.lib.components.AccessManagement.svelte.d9ab077a42')}</button
			>
		</div>
		<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.ac443c3b3d')}</h3>
		<ul>
			{#each resourcePeople(directory, id) as m}<li>
					<span
						>{m.email}<small>{permissionLabel(m.permissions)} · {m.sources.join(', ')}</small></span
					>
				</li>{/each}
		</ul>
		{#if selectedResource?.type === 'mailbox'}
			<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.7ea648bfb2')}</h3>
			<p>{$i18nText('admin.lib.components.AccessManagement.svelte.b3514b38bb')}</p>
			<div class="access-form">
				<div class="field">
					<label for="history-member-{id}"
						>{$i18nText('admin.lib.components.AccessManagement.svelte.d071e64b17')}</label
					>
					<Select
						id="history-member-{id}"
						bind:value={historyUser}
						onchange={persist}
						disabled={!editable}
						options={[
							{
								value: '',
								label: $i18nText('admin.lib.components.AccessManagement.svelte.fabc8a0a4f')
							},
							...resourcePeople(directory, id).map((person) => ({
								value: person.user_id,
								label: person.email
							}))
						]}
					/>
				</div>
				<button
					class="btn btn--primary"
					disabled={!historyUser || !editable || !vault.unlocked}
					onclick={grantHistory}
					>{$i18nText('admin.lib.components.AccessManagement.svelte.954e56f0be')}</button
				>
			</div>
			{#if historyUser && !vault.unlocked && !plan}<UnlockKeys />{/if}
		{/if}
	{/if}
	{#if plan}
		<div
			bind:this={previewElement}
			class="access-preview"
			role="region"
			aria-label={$i18nText('admin.lib.components.AccessManagement.svelte.1594821fa3')}
			tabindex="-1"
		>
			<h3>{$i18nText('admin.lib.components.AccessManagement.svelte.1be59b827e')}</h3>
			{#if !plan.resources.length}<p>
					{$i18nText('admin.lib.components.AccessManagement.svelte.f433cb2343')}
				</p>{/if}
			{#each plan.resources as rp}<div>
					<strong>{rp.resource.name}</strong>
					<p>
						{$i18nText('bound.651542bb6ae1f5f6574e.6', { p0: String(rp.added.length) })} · {$i18nText(
							'bound.651542bb6ae1f5f6574e.7',
							{ p0: String(rp.removed.length) }
						)} · {rp.rotate
							? $i18nText('admin.lib.components.AccessManagement.svelte.e26a477ae6')
							: $i18nText('admin.lib.components.AccessManagement.svelte.fe09d22077')}
					</p>
					{#if rp.added.length}<p>
							{$i18nText('context.bab6d5cfaa4775fe', {
								p0: String(rp.added.map((m) => m.email).join(', '))
							})}
						</p>{/if}{#if rp.removed.length}<p>
							{$i18nText('context.04c1df0d5aafe7f9', {
								p0: String(rp.removed.map((m) => m.email).join(', '))
							})}
						</p>{/if}
					<p>
						{$i18nText('admin.lib.components.AccessManagement.svelte.bdef6770e4')}
						{rp.after.map((m) => `${m.email} (${permissionLabel(m.permissions)})`).join('; ') ||
							$i18nText('admin.lib.components.AccessManagement.svelte.c28e8cf6ac')}
					</p>
				</div>{/each}
			{#if plan.resources.some((r) => r.added.length) && !vault.unlocked}<UnlockKeys />{/if}
			<div class="card-actions preview-actions">
				<button class="btn btn--primary" disabled={busy || !!operation} onclick={apply}
					>{busy
						? $i18nText('admin.lib.components.AccessManagement.svelte.1ea2fe4354')
						: $i18nText('admin.lib.components.AccessManagement.svelte.2ede75a787')}</button
				><button class="btn btn--ghost" disabled={busy} onclick={() => (plan = null)}
					>{$i18nText('admin.lib.components.AccessManagement.svelte.81f9d3b868')}</button
				>
			</div>
		</div>
	{/if}
</section>

<style>
	.access-panel {
		min-width: 0;
		padding: 0;
		color: var(--color-text-primary);
		font-size: 13px;
		line-height: 1.5;
	}
	h3 {
		font-size: 14px;
		font-weight: 600;
		margin: 24px 0 8px;
	}
	h3:first-child {
		margin-top: 0;
	}
	p,
	small {
		color: var(--color-text-secondary);
		font-size: 13px;
		line-height: 1.5;
	}
	small {
		display: block;
		margin-top: 2px;
		font-size: 12px;
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	li {
		display: flex;
		justify-content: space-between;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px 16px;
		min-height: var(--density-row-height);
		padding: 8px 0;
		border-bottom: 1px solid var(--color-border-secondary);
	}
	li > span {
		min-width: 0;
		overflow-wrap: anywhere;
		font-weight: 500;
	}
	li small {
		font-weight: 400;
	}
	li a {
		color: var(--color-accent);
		overflow-wrap: anywhere;
	}
	.access-form {
		display: flex;
		align-items: flex-end;
		flex-wrap: wrap;
		gap: 12px;
		margin: 12px 0 20px;
	}
	.access-form .field {
		flex: 1 1 180px;
		min-width: 0;
		max-width: 320px;
	}
	.access-label {
		color: var(--color-text-secondary);
		font-size: 12px;
		font-weight: 500;
	}
	.access-panel :global(.faral-select-trigger) {
		min-height: 34px;
	}
	.access-panel :global(.faral-select) {
		width: 100%;
		font-size: 13px;
	}
	.access-form > button {
		min-height: 34px;
	}
	.access-preview {
		padding: 20px;
		border: 1px solid var(--color-accent-selection-border);
		border-radius: var(--radius-md);
		margin-top: 24px;
		background: var(--color-accent-selection);
	}
	.access-preview p {
		margin-top: 8px;
		overflow-wrap: anywhere;
	}
	.access-preview > div:not(.preview-actions) {
		padding: 12px 0;
		border-bottom: 1px solid var(--color-border-secondary);
	}
	.preview-actions {
		margin-top: 16px;
	}
	@media (max-width: 768px) {
		.access-form .field {
			flex-basis: 100%;
			max-width: none;
		}
		.access-form > button {
			width: 100%;
		}
		.access-panel :global(.faral-select-trigger),
		.access-panel :global(.btn) {
			min-height: 44px;
		}
		.access-preview {
			padding: 16px;
		}
	}
</style>
