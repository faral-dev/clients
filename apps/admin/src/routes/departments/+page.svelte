<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import AccessManagement from '$lib/components/AccessManagement.svelte';
	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { onMount } from 'svelte';
	import { admin, type Department } from '$lib/api.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ICON_PLUS, ICON_PENCIL, ICON_TRASH, ICON_CHECK, ICON_CLOSE } from '$lib/icons.js';

	let openDepartment = $state('');
	let deleteTarget = $state<Department | null>(null);
	let departments = $state<Department[]>([]);
	let loading = $state(true);
	let loadError = $state('');
	let creating = $state(false);

	let newName = $state('');
	let newDescription = $state('');

	let editingId = $state<string | null>(null);
	let editName = $state('');
	let editDescription = $state('');

	async function loadDepartments() {
		loading = true;
		loadError = '';
		try {
			departments = await admin.listDepartments();
		} catch {
			loadError = $i18nText('admin.routes.departments.page.svelte.f15d81b73a');
		} finally {
			loading = false;
		}
	}

	async function createDepartment() {
		if (!newName.trim()) return;
		creating = true;
		try {
			await admin.createDepartment(newName.trim(), newDescription.trim() || undefined);
			toast.success($i18nText('admin.routes.departments.page.svelte.edb89b1d27'));
			newName = '';
			newDescription = '';
			await loadDepartments();
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('admin.routes.departments.page.svelte.a2e2123bc6')
			);
		} finally {
			creating = false;
		}
	}

	function startEdit(dept: Department) {
		editingId = dept.id;
		editName = dept.name;
		editDescription = dept.description || '';
	}

	function cancelEdit() {
		editingId = null;
	}

	async function saveEdit() {
		if (!editingId || !editName.trim()) return;
		try {
			await admin.updateDepartment(editingId, {
				name: editName.trim(),
				description: editDescription.trim() || undefined
			});
			toast.success($i18nText('admin.routes.departments.page.svelte.e85c77daee'));
			editingId = null;
			await loadDepartments();
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('admin.routes.departments.page.svelte.84debc2cdf')
			);
		}
	}

	async function deleteDepartment(id: string) {
		try {
			await admin.deleteDepartment(id);
			toast.success($i18nText('admin.routes.departments.page.svelte.af63fa1cee'));
			await loadDepartments();
		} catch (err) {
			toast.error(
				err instanceof Error
					? err.message
					: $i18nText('admin.routes.departments.page.svelte.9a6d3cbc93')
			);
		}
	}

	function formatDate(date: string): string {
		return new Date(date).toLocaleDateString('en-US', {
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
	}

	onMount(() => {
		try {
			openDepartment = localStorage.getItem('faral:departmentOpen') ?? '';
		} catch {
			// Storage can be disabled; the page still works.
		}
		void loadDepartments();
	});

	function selectDepartment(id: string) {
		openDepartment = openDepartment === id ? '' : id;
		try {
			localStorage.setItem('faral:departmentOpen', openDepartment);
		} catch {
			// Persisting the open panel is best-effort.
		}
	}
</script>

{#if deleteTarget}
	<ConfirmDialog
		title={$i18nText('admin.routes.departments.page.svelte.9986938366')}
		message={$i18nText('dynamic.c38a2b7389395f75', { p0: String(deleteTarget.name) })}
		oncancel={() => (deleteTarget = null)}
		onconfirm={() => {
			const target = deleteTarget;
			deleteTarget = null;
			if (target) void deleteDepartment(target.id);
		}}
	/>
{/if}

<div class="admin-page">
	<PageHeader
		title={$i18nText('admin.routes.departments.page.svelte.bdecd22527')}
		description={$i18nText('admin.routes.departments.page.svelte.d7341b7fec')}
	/>

	<!-- Create -->
	<div
		class="mt-6 rounded-xl border p-5"
		style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
	>
		<div class="text-sm font-medium" style="color: var(--color-text-primary);">
			{$i18nText('admin.routes.departments.page.svelte.61af922a36')}
		</div>
		<div class="admin-form-row">
			<div class="flex-1">
				<label
					for="department-name"
					class="text-xs font-medium"
					style="color: var(--color-text-secondary);"
					>{$i18nText('admin.routes.departments.page.svelte.fd2a811ac8')}</label
				>
				<input
					type="text"
					id="department-name"
					bind:value={newName}
					placeholder={$i18nText('admin.routes.departments.page.svelte.0b4012e8a2')}
					class="mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none"
					style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary); color: var(--color-text-primary);"
				/>
			</div>
			<div class="flex-1">
				<label
					for="department-description"
					class="text-xs font-medium"
					style="color: var(--color-text-secondary);"
					>{$i18nText('admin.routes.departments.page.svelte.2e7aa2b5d8')}</label
				>
				<input
					type="text"
					id="department-description"
					bind:value={newDescription}
					placeholder={$i18nText('admin.routes.departments.page.svelte.df3fe187f1')}
					class="mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none"
					style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary); color: var(--color-text-primary);"
				/>
			</div>
			<button
				onclick={createDepartment}
				disabled={creating || !newName.trim()}
				class="flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
				style="background-color: var(--color-accent); color: var(--color-text-inverse);"
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
				</svg>
				{$i18nText('admin.routes.departments.page.svelte.297b051e91')}
			</button>
		</div>
	</div>

	<!-- List -->
	{#if loading}
		<div class="mt-6 text-sm" style="color: var(--color-text-tertiary);">
			{$i18nText('admin.routes.departments.page.svelte.6439735422')}
		</div>
	{:else if loadError}
		<div class="msg msg--error mt-6" role="alert">
			{loadError}
			<button class="btn btn--ghost" onclick={loadDepartments}
				>{$i18nText('admin.routes.departments.page.svelte.d8a9739543')}</button
			>
		</div>
	{:else if departments.length === 0}
		<div class="mt-6 text-sm" style="color: var(--color-text-tertiary);">
			{$i18nText('admin.routes.departments.page.svelte.7dd38c15b5')}
		</div>
	{:else}
		<div
			class="mt-6 overflow-x-auto rounded-xl border"
			style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary);"
		>
			<table class="w-full text-left text-sm">
				<thead>
					<tr
						style="background-color: var(--color-bg-secondary); color: var(--color-text-tertiary);"
					>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.departments.page.svelte.0c4ef83b81')}</th
						>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.departments.page.svelte.029fdb384e')}</th
						>
						<th class="px-4 py-3 font-medium"
							>{$i18nText('admin.routes.departments.page.svelte.7311d4ec45')}</th
						>
						<th class="px-4 py-3 font-medium w-24"></th>
					</tr>
				</thead>
				<tbody>
					{#each departments as dept}
						<tr class="border-t" style="border-color: var(--color-border-secondary);">
							{#if editingId === dept.id}
								<td class="px-4 py-2">
									<input
										type="text"
										aria-label={$i18nText('admin.routes.departments.page.svelte.681c3969fa')}
										bind:value={editName}
										class="w-full rounded border px-2 py-1 text-sm outline-none"
										style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary); color: var(--color-text-primary);"
									/>
								</td>
								<td class="px-4 py-2">
									<input
										type="text"
										aria-label={$i18nText('admin.routes.departments.page.svelte.f90489c544')}
										bind:value={editDescription}
										class="w-full rounded border px-2 py-1 text-sm outline-none"
										style="background-color: var(--color-bg-primary); border-color: var(--color-border-primary); color: var(--color-text-primary);"
									/>
								</td>
								<td class="px-4 py-3" style="color: var(--color-text-tertiary);"
									>{formatDate(dept.created_at)}</td
								>
								<td class="px-4 py-3">
									<div class="flex gap-1">
										<button
											onclick={saveEdit}
											class="rounded p-1 hover:opacity-70"
											style="color: var(--color-success);"
											title={$i18nText('admin.routes.departments.page.svelte.b6abc36754')}
										>
											<svg
												class="h-4 w-4"
												fill="none"
												stroke="currentColor"
												stroke-width="1.5"
												viewBox="0 0 24 24"
											>
												<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHECK} />
											</svg>
										</button>
										<button
											onclick={cancelEdit}
											class="rounded p-1 hover:opacity-70"
											style="color: var(--color-text-tertiary);"
											title={$i18nText('admin.routes.departments.page.svelte.b76b8c973d')}
										>
											<svg
												class="h-4 w-4"
												fill="none"
												stroke="currentColor"
												stroke-width="1.5"
												viewBox="0 0 24 24"
											>
												<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
											</svg>
										</button>
									</div>
								</td>
							{:else}
								<td class="px-4 py-3 font-medium" style="color: var(--color-text-primary);">
									<button
										class="inline-flex items-center gap-2 text-left font-medium"
										aria-expanded={openDepartment === dept.id}
										onclick={() => selectDepartment(dept.id)}
									>
										<svg
											class="h-3.5 w-3.5 shrink-0"
											style:transform={openDepartment === dept.id ? 'rotate(90deg)' : undefined}
											aria-hidden="true"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="1.5"><path d="m9 5 7 7-7 7" /></svg
										>
										{dept.name}
									</button>
								</td>
								<td class="px-4 py-3" style="color: var(--color-text-secondary);"
									>{dept.description || '\u2014'}</td
								>
								<td class="px-4 py-3" style="color: var(--color-text-tertiary);"
									>{formatDate(dept.created_at)}</td
								>
								<td class="px-4 py-3">
									<div class="flex gap-1">
										<button
											onclick={() => startEdit(dept)}
											class="rounded p-1 hover:opacity-70"
											style="color: var(--color-text-secondary);"
											title={$i18nText('admin.routes.departments.page.svelte.42707ca27c')}
										>
											<svg
												class="h-4 w-4"
												fill="none"
												stroke="currentColor"
												stroke-width="1.5"
												viewBox="0 0 24 24"
											>
												<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PENCIL} />
											</svg>
										</button>
										<button
											onclick={() => (deleteTarget = dept)}
											class="rounded p-1 hover:opacity-70"
											style="color: var(--color-danger);"
											title={$i18nText('admin.routes.departments.page.svelte.c0b6f2b1f2')}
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
										</button>
									</div>
								</td>
							{/if}
						</tr>
						{#if openDepartment === dept.id}
							<tr>
								<td colspan="4" class="border-t p-5"
									><AccessManagement kind="department" id={dept.id} /></td
								>
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>
