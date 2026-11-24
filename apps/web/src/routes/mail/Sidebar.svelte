<script lang="ts">
	import { mailboxLabel } from '@faral/i18n';
	import { t as i18nText } from '@faral/i18n';

	import { mail } from '$lib/stores/mail.svelte.js';
	import { compose } from '$lib/stores/compose.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { ui } from '$lib/stores/ui.svelte.js';
	import { getRoleIcon, ICON_COMPOSE, ICON_FOLDER } from '$lib/icons.js';
	import { accountsStore, type MailAccount } from '$lib/stores/accounts.svelte.js';

	let { collapsed = false }: { collapsed?: boolean } = $props();

	function switchMailbox(id: string) {
		if (compose.isOpen) {
			if (compose.dirty) window.dispatchEvent(new CustomEvent('compose-autosave'));
			compose.close();
		}
		mail.selectMailbox(id);
	}

	// --- Account switcher (Outlook-style) ---
	//
	// Switching accounts is not switching folders: the folder list, the message list and the
	// keys that open the mail all belong to the account. So the store is pointed at the new
	// account first, then the mail store reloads from scratch.
	let accountMenuOpen = $state(false);

	async function switchAccount(id: string | null) {
		accountMenuOpen = false;
		if (id === accountsStore.selectedId) return;
		if (!accountsStore.select(id)) {
			toast.error($i18nText('web.routes.mail.Sidebar.svelte.4bfa990ce8'));
			return;
		}
		if (compose.isOpen) {
			if (compose.dirty) window.dispatchEvent(new CustomEvent('compose-autosave'));
			compose.close();
		}
		try {
			await mail.switchAccount();
		} catch (err) {
			// Keep the selection. A failed load here is usually transient — the mail server
			// being slow — and dropping the user back into their own inbox would also discard
			// which mailbox they chose, so a refresh would not return them to it either. Show
			// the error and let them retry; an account that is genuinely gone is removed from
			// the list by the next accountsStore.load().
			toast.error(
				err instanceof Error ? err.message : $i18nText('web.routes.mail.Sidebar.svelte.a825d977f1')
			);
		}
	}

	function accountLabel(account: MailAccount): string {
		return account.address || account.name;
	}

	const ROLE_ORDER: Record<string, number> = {
		inbox: 0,
		drafts: 1,
		sent: 2,
		junk: 3,
		trash: 4,
		archive: 5
	};

	const SPECIAL_NAMES: Record<string, number> = { invitations: 6 };

	// Folder management state
	let creatingFolder = $state(false);
	let newFolderName = $state('');
	let renamingMailboxId = $state<string | null>(null);
	let renameValue = $state('');
	let deleteConfirm = $state<{ id: string; name: string; totalEmails: number } | null>(null);
	let hoveredMailboxId = $state<string | null>(null);
	let newFolderInput = $state<HTMLInputElement | null>(null);
	let renameInput = $state<HTMLInputElement | null>(null);
	let dropTargetId = $state<string | null>(null);
	let draggingFolderId = $state<string | null>(null);

	const ROOT_PARENT_ID = '__root__';
	const ROOT_DROP_TARGET_ID = '__root_drop__';
	const DND_EMAIL_IDS = 'application/x-faral-email-ids';
	const DND_FOLDER_ID = 'application/x-faral-folder-id';

	function systemMailboxes() {
		const order = (m: { role: string | null; name: string }) =>
			(m.role ? ROLE_ORDER[m.role] : undefined) ?? SPECIAL_NAMES[m.name.toLowerCase()] ?? 50;
		return [...mail.mailboxes]
			.filter(
				(m) =>
					(m.role && ROLE_ORDER[m.role] !== undefined) ||
					SPECIAL_NAMES[m.name.toLowerCase()] !== undefined
			)
			.sort((a, b) => order(a) - order(b));
	}

	function customMailboxes() {
		return [...mail.mailboxes]
			.filter(
				(m) =>
					(!m.role || ROLE_ORDER[m.role] === undefined) &&
					SPECIAL_NAMES[m.name.toLowerCase()] === undefined
			)
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	type CustomMailbox = ReturnType<typeof customMailboxes>[number];
	type CustomMailboxRow = { mailbox: CustomMailbox; depth: number };

	function customMailboxRows(): CustomMailboxRow[] {
		const custom = customMailboxes();
		const children = new Map<string, CustomMailbox[]>();
		for (const mailbox of custom) {
			const parentKey = mailbox.parentId ?? ROOT_PARENT_ID;
			const existing = children.get(parentKey) ?? [];
			existing.push(mailbox);
			children.set(parentKey, existing);
		}
		for (const list of children.values()) {
			list.sort((a, b) => a.name.localeCompare(b.name));
		}

		const rows: CustomMailboxRow[] = [];
		const visited = new Set<string>();

		const walk = (parentID: string | null, depth: number) => {
			const parentKey = parentID ?? ROOT_PARENT_ID;
			const next = children.get(parentKey) ?? [];
			for (const mailbox of next) {
				if (visited.has(mailbox.id)) continue;
				visited.add(mailbox.id);
				rows.push({ mailbox, depth });
				walk(mailbox.id, depth + 1);
			}
		};

		walk(null, 0);

		// Fallback for orphaned/cyclic structures: render at root depth.
		for (const mailbox of custom) {
			if (visited.has(mailbox.id)) continue;
			visited.add(mailbox.id);
			rows.push({ mailbox, depth: 0 });
			walk(mailbox.id, 1);
		}

		return rows;
	}

	function descendantIDs(rootID: string): Set<string> {
		const descendants = new Set<string>();
		const queue = [rootID];
		const custom = customMailboxes();

		while (queue.length > 0) {
			const current = queue.shift()!;
			for (const mailbox of custom) {
				if (mailbox.parentId !== current) continue;
				if (descendants.has(mailbox.id)) continue;
				descendants.add(mailbox.id);
				queue.push(mailbox.id);
			}
		}

		return descendants;
	}

	function handleCompose() {
		compose.openNew();
	}

	function badgeCount(mailbox: {
		role: string | null;
		name: string;
		unreadEmails: number;
		totalEmails: number;
	}): number {
		const role = mailbox.role?.trim().toLowerCase();
		if (role === 'trash' || role === 'sent') return 0;
		if (role === 'drafts') return mailbox.totalEmails;
		// Vault mailboxes have no role — match by name
		const name = mailbox.name;
		if (name === 'Deleted' || name === 'Sent') return 0;
		if (name === 'Drafts' && !role) return mailbox.totalEmails;
		return mailbox.unreadEmails;
	}

	function startCreateFolder() {
		creatingFolder = true;
		newFolderName = '';
		// Focus the input after render
		requestAnimationFrame(() => newFolderInput?.focus());
	}

	async function submitCreateFolder() {
		const name = newFolderName.trim();
		if (!name) {
			creatingFolder = false;
			return;
		}
		try {
			await mail.createFolder(name);
			toast.success($i18nText('dynamic.7e364e1e82ef8ade', { p0: String(name) }));
		} catch {
			toast.error($i18nText('web.routes.mail.Sidebar.svelte.333b159319'));
		}
		creatingFolder = false;
		newFolderName = '';
	}

	function cancelCreateFolder() {
		creatingFolder = false;
		newFolderName = '';
	}

	function startRename(mailbox: { id: string; name: string }) {
		renamingMailboxId = mailbox.id;
		renameValue = mailbox.name;
		requestAnimationFrame(() => {
			renameInput?.focus();
			renameInput?.select();
		});
	}

	async function submitRename() {
		if (!renamingMailboxId) return;
		const name = renameValue.trim();
		if (!name) {
			renamingMailboxId = null;
			return;
		}
		try {
			await mail.renameFolder(renamingMailboxId, name);
			toast.success($i18nText('web.routes.mail.Sidebar.svelte.b1108b4a2c'));
		} catch {
			toast.error($i18nText('web.routes.mail.Sidebar.svelte.2b3ec87599'));
		}
		renamingMailboxId = null;
		renameValue = '';
	}

	function cancelRename() {
		renamingMailboxId = null;
		renameValue = '';
	}

	function confirmDelete(mailbox: { id: string; name: string; totalEmails: number }) {
		if (mailbox.totalEmails > 0) {
			deleteConfirm = { id: mailbox.id, name: mailbox.name, totalEmails: mailbox.totalEmails };
		} else {
			performDelete(mailbox.id, mailbox.name);
		}
	}

	async function performDelete(id: string, name: string) {
		deleteConfirm = null;
		try {
			await mail.deleteFolder(id);
			toast.success($i18nText('dynamic.db738373f3a034b6', { p0: String(name) }));
		} catch {
			toast.error($i18nText('web.routes.mail.Sidebar.svelte.bc3f1a6a6d'));
		}
	}

	const NO_DROP_ROLES = new Set(['sent', 'drafts']);

	function canDropEmailsTo(mailboxId: string | null): boolean {
		if (!mailboxId) return false;
		if (mailboxId === mail.selectedMailboxId) return false;
		const mb = mail.mailboxes.find((m) => m.id === mailboxId);
		if (mb?.role && NO_DROP_ROLES.has(mb.role)) return false;
		return true;
	}

	function canDropFolderToParent(folderID: string, parentID: string | null): boolean {
		if (!folderID) return false;
		if (folderID === parentID) return false;
		if (parentID && !customMailboxes().some((mailbox) => mailbox.id === parentID)) return false;
		const blocked = descendantIDs(folderID);
		if (parentID && blocked.has(parentID)) return false;
		return true;
	}

	function handleFolderDragStart(e: DragEvent, mailboxID: string) {
		if (!e.dataTransfer) return;
		e.stopPropagation();
		draggingFolderId = mailboxID;
		e.dataTransfer.effectAllowed = 'move';
		e.dataTransfer.setData(DND_FOLDER_ID, mailboxID);
		e.dataTransfer.setData('text/plain', 'Move folder');
	}

	function handleFolderDragEnd() {
		draggingFolderId = null;
		dropTargetId = null;
	}

	function handleDragOver(e: DragEvent, mailboxId: string | null) {
		if (!e.dataTransfer) return;

		const acceptsEmails =
			e.dataTransfer.types.includes(DND_EMAIL_IDS) && canDropEmailsTo(mailboxId);
		const candidateFolderID = e.dataTransfer.getData(DND_FOLDER_ID) || draggingFolderId;
		const acceptsFolder =
			(candidateFolderID?.length ?? 0) > 0 && canDropFolderToParent(candidateFolderID!, mailboxId);

		if (!acceptsEmails && !acceptsFolder) return;

		e.preventDefault();
		e.dataTransfer.dropEffect = 'move';
		dropTargetId = mailboxId ?? ROOT_DROP_TARGET_ID;
	}

	function handleDragLeave(e: DragEvent) {
		// Only clear if leaving the button entirely (not entering a child)
		const related = e.relatedTarget as Node | null;
		const current = e.currentTarget as Node;
		if (related && current.contains(related)) return;
		dropTargetId = null;
	}

	async function handleDrop(e: DragEvent, mailboxId: string | null) {
		e.preventDefault();
		dropTargetId = null;
		const rawEmailIDs = e.dataTransfer?.getData(DND_EMAIL_IDS);
		if (rawEmailIDs && canDropEmailsTo(mailboxId)) {
			let emailIds: string[];
			try {
				emailIds = JSON.parse(rawEmailIDs);
			} catch {
				return;
			}
			if (!Array.isArray(emailIds) || emailIds.length === 0 || !mailboxId) return;

			try {
				await mail.bulkMove(emailIds, mailboxId);
				ui.clearThreadSelection();
			} catch {
				toast.error($i18nText('web.routes.mail.Sidebar.svelte.168415514d'));
			}
			return;
		}

		const folderID = e.dataTransfer?.getData(DND_FOLDER_ID) || draggingFolderId;
		if (!folderID || !canDropFolderToParent(folderID, mailboxId)) return;

		try {
			await mail.moveFolder(folderID, mailboxId);
			toast.success($i18nText('web.routes.mail.Sidebar.svelte.c4d21eee1f'));
		} catch {
			toast.error($i18nText('web.routes.mail.Sidebar.svelte.05fa773619'));
		} finally {
			draggingFolderId = null;
		}
	}

	function handleInputKeydown(e: KeyboardEvent, onSubmit: () => void, onCancel: () => void) {
		if (e.key === 'Enter') {
			e.preventDefault();
			onSubmit();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			onCancel();
		}
	}

	function handleFolderActivate(e: KeyboardEvent, mailboxId: string) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			switchMailbox(mailboxId);
		}
	}
</script>

<nav class="flex flex-col gap-0.5 px-2">
	<!-- Account switcher: only shown when there is somewhere else to go -->
	{#if accountsStore.hasOthers}
		<div class="account-switcher mb-2" class:collapsed>
			<button
				onclick={() => (accountMenuOpen = !accountMenuOpen)}
				class="account-trigger flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left"
				aria-haspopup="listbox"
				aria-expanded={accountMenuOpen}
				title={accountLabel(accountsStore.selected)}
			>
				<span class="account-avatar" aria-hidden="true">
					{(accountsStore.selected.name || '?').charAt(0).toUpperCase()}
				</span>
				{#if !collapsed}
					<span class="min-w-0 flex-1">
						<span class="account-name">{accountsStore.selected.name}</span>
						{#if accountsStore.selected.address}
							<span class="account-address">{accountsStore.selected.address}</span>
						{/if}
					</span>
					<svg
						class="h-3.5 w-3.5 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
					</svg>
				{/if}
			</button>

			{#if accountMenuOpen}
				<ul
					class="account-menu"
					role="listbox"
					aria-label={$i18nText('web.routes.mail.Sidebar.svelte.77aa427524')}
				>
					{#each accountsStore.list as account (account.id ?? 'primary')}
						<li>
							<button
								role="option"
								aria-selected={account.id === accountsStore.selectedId}
								onclick={() => switchAccount(account.id)}
								disabled={!account.ready}
								class="account-option flex w-full cursor-pointer items-center gap-2 px-2.5 py-2 text-left"
								class:is-selected={account.id === accountsStore.selectedId}
							>
								<span class="account-avatar" aria-hidden="true">
									{(account.name || '?').charAt(0).toUpperCase()}
								</span>
								<span class="min-w-0 flex-1">
									<span class="account-name">{account.name}</span>
									<span class="account-address">
										{#if !account.ready}
											{$i18nText('web.routes.mail.Sidebar.svelte.7fa79313fb')}
										{:else}
											{accountLabel(account)}
										{/if}
									</span>
								</span>
								{#if account.kind === 'shared'}
									<span class="account-tag"
										>{$i18nText('web.routes.mail.Sidebar.svelte.4f7d1f5671')}</span
									>
								{/if}
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}

	<!-- Compose button -->
	<button
		onclick={handleCompose}
		class="mb-3 flex cursor-pointer items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium"
		style="
			background-color: var(--color-accent);
			color: var(--color-text-inverse);
			transition: background-color 80ms ease;
		"
		title={$i18nText('web.routes.mail.Sidebar.svelte.35ea44d5d3')}
	>
		<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
			<path stroke-linecap="round" stroke-linejoin="round" d={ICON_COMPOSE} />
		</svg>
		{#if !collapsed}
			<span>{$i18nText('web.routes.mail.Sidebar.svelte.9cfc2354fb')}</span>
		{/if}
	</button>

	<!-- System folders -->
	{#each systemMailboxes() as mailbox}
		{@const isSelected = mail.selectedMailboxId === mailbox.id}
		{@const isDropTarget = dropTargetId === mailbox.id}
		<button
			onclick={() => switchMailbox(mailbox.id)}
			ondragover={(e) => handleDragOver(e, mailbox.id)}
			ondragleave={handleDragLeave}
			ondrop={(e) => handleDrop(e, mailbox.id)}
			class="folder-item flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm"
			style="
				height: 36px;
				color: {isDropTarget
				? 'var(--color-accent)'
				: isSelected
					? 'var(--color-accent)'
					: 'var(--color-text-secondary)'};
				font-weight: {isSelected ? '500' : '400'};
				background-color: {isDropTarget
				? 'var(--color-accent-muted)'
				: isSelected
					? 'var(--color-accent-subtle)'
					: 'transparent'};
				outline: {isDropTarget ? '2px solid var(--color-accent)' : 'none'};
				outline-offset: -2px;
				border-radius: var(--radius-md);
				transition: background-color 80ms ease, color 80ms ease, outline 80ms ease;
			"
			title={$mailboxLabel(mailbox)}
		>
			<svg
				class="h-4 w-4 shrink-0"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d={getRoleIcon(mailbox.role, mailbox.name)}
				/>
			</svg>
			{#if !collapsed}
				<span class="flex-1 truncate text-left">{$mailboxLabel(mailbox)}</span>
				{@const count = badgeCount(mailbox)}
				{#if count > 0}
					<span
						class="ml-auto flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold"
						style="
							background-color: {mailbox.role === 'drafts' ? 'var(--color-bg-tertiary)' : 'var(--color-accent)'};
							color: {mailbox.role === 'drafts' ? 'var(--color-text-secondary)' : 'var(--color-text-inverse)'};
						"
					>
						{count}
					</span>
				{/if}
			{/if}
		</button>
	{/each}

	<!-- Custom folders section -->
	{#if !collapsed}
		{@const isRootDropTarget = dropTargetId === ROOT_DROP_TARGET_ID}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="mt-4 mb-1 flex items-center justify-between rounded-md px-2.5 py-1"
			ondragover={(e) => handleDragOver(e, null)}
			ondragleave={handleDragLeave}
			ondrop={(e) => handleDrop(e, null)}
			style="
				background-color: {draggingFolderId && isRootDropTarget
				? 'var(--color-accent-muted)'
				: 'transparent'};
				outline: {draggingFolderId
				? `1px dashed ${isRootDropTarget ? 'var(--color-accent)' : 'var(--color-border-primary)'}`
				: 'none'};
				outline-offset: -1px;
				transition: background-color 80ms ease, outline-color 80ms ease;
			"
			title={draggingFolderId
				? $i18nText('context.612414f3f9e08f0c')
				: $i18nText('context.1800625ab5f54867')}
		>
			<span
				class="text-[11px] font-medium uppercase tracking-wider"
				style="color: {draggingFolderId && isRootDropTarget
					? 'var(--color-accent)'
					: 'var(--color-text-tertiary)'}; letter-spacing: 0.05em;"
			>
				{$i18nText('web.routes.mail.Sidebar.svelte.3f864a2c00')}
			</span>
			<button
				onclick={startCreateFolder}
				class="folder-add-btn flex h-5 w-5 cursor-pointer items-center justify-center rounded"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.mail.Sidebar.svelte.254bb39576')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M5 12h14" />
				</svg>
			</button>
		</div>

		<!-- New folder inline input -->
		{#if creatingFolder}
			<div class="flex items-center gap-1.5 px-2.5" style="height: 36px;">
				<svg
					class="h-4 w-4 shrink-0"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
					style="color: var(--color-text-tertiary);"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
				</svg>
				<input
					bind:this={newFolderInput}
					bind:value={newFolderName}
					onkeydown={(e) => handleInputKeydown(e, submitCreateFolder, cancelCreateFolder)}
					onblur={submitCreateFolder}
					class="h-7 flex-1 rounded border bg-transparent px-1.5 text-sm outline-none"
					style="
						border-color: var(--color-border-focus);
						color: var(--color-text-primary);
					"
					placeholder={$i18nText('web.routes.mail.Sidebar.svelte.f61a273890')}
				/>
			</div>
		{/if}

		{#each customMailboxRows() as row}
			{@const mailbox = row.mailbox}
			{@const depth = row.depth}
			{@const isSelected = mail.selectedMailboxId === mailbox.id}
			{@const isRenaming = renamingMailboxId === mailbox.id}
			{@const isHovered = hoveredMailboxId === mailbox.id}

			{#if isRenaming}
				<!-- Rename inline input -->
				<div
					class="flex items-center gap-1.5 px-2.5"
					style="height: 36px; padding-left: {10 + depth * 16}px;"
				>
					<svg
						class="h-4 w-4 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
						style="color: var(--color-text-tertiary);"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
					</svg>
					<input
						bind:this={renameInput}
						bind:value={renameValue}
						onkeydown={(e) => handleInputKeydown(e, submitRename, cancelRename)}
						onblur={submitRename}
						class="h-7 flex-1 rounded border bg-transparent px-1.5 text-sm outline-none"
						style="
							border-color: var(--color-border-focus);
							color: var(--color-text-primary);
						"
					/>
				</div>
			{:else}
				<!-- Regular custom folder row -->
				{@const isDropTarget = dropTargetId === mailbox.id}
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div
					class="group relative flex items-center"
					ondragover={(e) => handleDragOver(e, mailbox.id)}
					ondragleave={handleDragLeave}
					ondrop={(e) => handleDrop(e, mailbox.id)}
					onmouseenter={() => (hoveredMailboxId = mailbox.id)}
					onmouseleave={() => (hoveredMailboxId = null)}
				>
					<div
						onclick={() => switchMailbox(mailbox.id)}
						role="button"
						tabindex="0"
						draggable={true}
						ondragstart={(e) => handleFolderDragStart(e, mailbox.id)}
						ondragend={handleFolderDragEnd}
						onkeydown={(e) => handleFolderActivate(e, mailbox.id)}
						class="folder-item flex w-full cursor-pointer items-center gap-2.5 rounded-md pr-2.5 text-sm"
						style="
							height: 36px;
							padding-left: {10 + depth * 16}px;
							color: {isDropTarget
							? 'var(--color-accent)'
							: isSelected
								? 'var(--color-accent)'
								: 'var(--color-text-secondary)'};
							font-weight: {isSelected ? '500' : '400'};
							background-color: {isDropTarget
							? 'var(--color-accent-muted)'
							: isSelected
								? 'var(--color-accent-subtle)'
								: 'transparent'};
								outline: {isDropTarget ? '2px solid var(--color-accent)' : 'none'};
								outline-offset: -2px;
								border-radius: var(--radius-md);
								-webkit-user-drag: element;
								user-select: none;
								transition: background-color 80ms ease, color 80ms ease, outline 80ms ease;
							"
						title={$mailboxLabel(mailbox)}
					>
						<svg
							class="h-4 w-4 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
						</svg>
						<span class="flex-1 truncate text-left">{$mailboxLabel(mailbox)}</span>
						{#if badgeCount(mailbox) > 0 && !isHovered}
							<span
								class="ml-auto flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[11px] font-semibold"
								style="background-color: var(--color-bg-tertiary); color: var(--color-text-secondary);"
							>
								{badgeCount(mailbox)}
							</span>
						{/if}
					</div>

					<!-- Hover action buttons -->
					{#if isHovered}
						<div class="absolute right-1.5 flex items-center gap-0.5">
							<button
								onclick={(e) => {
									e.stopPropagation();
									startRename(mailbox);
								}}
								class="folder-action-btn flex h-6 w-6 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.mail.Sidebar.svelte.f4bc9d84d4')}
							>
								<svg
									class="h-3 w-3"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"
									/>
								</svg>
							</button>
							<button
								onclick={(e) => {
									e.stopPropagation();
									confirmDelete(mailbox);
								}}
								class="folder-action-btn flex h-6 w-6 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={$i18nText('web.routes.mail.Sidebar.svelte.e490e3f819')}
							>
								<svg
									class="h-3 w-3"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
									/>
								</svg>
							</button>
						</div>
					{/if}
				</div>
			{/if}
		{/each}
	{:else}
		<!-- Collapsed: just show icons for custom folders -->
		{#each customMailboxes() as mailbox}
			{@const isSelected = mail.selectedMailboxId === mailbox.id}
			{@const isDropTarget = dropTargetId === mailbox.id}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				ondragover={(e) => handleDragOver(e, mailbox.id)}
				ondragleave={handleDragLeave}
				ondrop={(e) => handleDrop(e, mailbox.id)}
			>
				<div
					onclick={() => switchMailbox(mailbox.id)}
					role="button"
					tabindex="0"
					draggable={true}
					ondragstart={(e) => handleFolderDragStart(e, mailbox.id)}
					ondragend={handleFolderDragEnd}
					onkeydown={(e) => handleFolderActivate(e, mailbox.id)}
					class="folder-item flex w-full cursor-pointer items-center justify-center rounded-md text-sm"
					style="
						height: 36px;
						color: {isDropTarget
						? 'var(--color-accent)'
						: isSelected
							? 'var(--color-accent)'
							: 'var(--color-text-secondary)'};
							background-color: {isDropTarget
						? 'var(--color-accent-muted)'
						: isSelected
							? 'var(--color-accent-subtle)'
							: 'transparent'};
							outline: {isDropTarget ? '2px solid var(--color-accent)' : 'none'};
							outline-offset: -2px;
							-webkit-user-drag: element;
							user-select: none;
						"
					title={$mailboxLabel(mailbox)}
				>
					<svg
						class="h-4 w-4 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
					</svg>
				</div>
			</div>
		{/each}
	{/if}
</nav>

<!-- Delete confirmation modal -->
{#if deleteConfirm}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center"
		style="background-color: var(--color-bg-overlay);"
		onkeydown={(e) => {
			if (e.key === 'Escape') deleteConfirm = null;
		}}
	>
		<div
			class="w-80 rounded-lg p-5"
			style="background-color: var(--color-bg-elevated); box-shadow: var(--shadow-lg);"
		>
			<h3 class="mb-2 text-sm font-semibold" style="color: var(--color-text-primary);">
				{$i18nText('dynamic.75bc7f4f5f0d3445', { p0: String(deleteConfirm.name) })}
			</h3>
			<p class="mb-4 text-sm" style="color: var(--color-text-secondary);">
				{$i18nText('mail.folderDeleteWarning', { count: deleteConfirm.totalEmails })}
			</p>
			<div class="flex justify-end gap-2">
				<button
					onclick={() => (deleteConfirm = null)}
					class="cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium"
					style="color: var(--color-text-secondary); background-color: var(--color-bg-tertiary);"
				>
					{$i18nText('web.routes.mail.Sidebar.svelte.6654a2f9e0')}
				</button>
				<button
					onclick={() => deleteConfirm && performDelete(deleteConfirm.id, deleteConfirm.name)}
					class="cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium"
					style="color: var(--color-text-inverse); background-color: var(--color-danger);"
				>
					{$i18nText('web.routes.mail.Sidebar.svelte.3615ce871e')}
				</button>
			</div>
		</div>
	</div>
{/if}

<style>
	/* --- Account switcher --- */
	.account-switcher {
		position: relative;
	}

	.account-trigger {
		background-color: var(--color-bg-tertiary);
		color: var(--color-text-primary);
		border: 1px solid var(--color-border-primary);
		transition: background-color 80ms ease;
	}

	.account-trigger:hover {
		background-color: var(--color-bg-hover);
	}

	.account-trigger:focus-visible,
	.account-option:focus-visible {
		outline: 2px solid var(--color-border-focus);
		outline-offset: -2px;
	}

	.account-avatar {
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 24px;
		height: 24px;
		border-radius: 50%;
		background-color: var(--color-accent);
		color: var(--color-text-inverse);
		font-size: 11px;
		font-weight: 600;
	}

	.account-name {
		display: block;
		font-size: 13px;
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.account-address {
		display: block;
		font-size: 11px;
		color: var(--color-text-tertiary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.account-menu {
		position: absolute;
		z-index: 30;
		top: calc(100% + 4px);
		left: 0;
		right: 0;
		margin: 0;
		padding: 4px;
		list-style: none;
		border-radius: 8px;
		background-color: var(--color-bg-elevated, var(--color-bg-secondary));
		border: 1px solid var(--color-border-primary);
		box-shadow: 0 8px 24px rgb(0 0 0 / 0.18);
	}

	/* Collapsed rail: the menu has no width to borrow, so give it its own. */
	.account-switcher.collapsed .account-menu {
		left: 0;
		right: auto;
		width: 220px;
	}

	.account-option {
		border-radius: 6px;
		background: transparent;
		color: var(--color-text-primary);
		transition: background-color 80ms ease;
	}

	.account-option:hover:not(:disabled) {
		background-color: var(--color-bg-hover);
	}

	.account-option.is-selected {
		background-color: var(--color-accent-muted);
	}

	.account-option:disabled {
		cursor: default;
		opacity: 0.55;
	}

	.account-tag {
		flex-shrink: 0;
		padding: 1px 6px;
		border-radius: 4px;
		font-size: 10px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		background-color: var(--color-bg-tertiary);
		color: var(--color-text-tertiary);
	}

	.folder-add-btn {
		transition:
			color 80ms ease,
			background-color 80ms ease;
	}
	.folder-add-btn:hover {
		background-color: var(--color-bg-tertiary);
		color: var(--color-text-primary);
	}
	.folder-action-btn {
		transition:
			color 80ms ease,
			background-color 80ms ease;
	}
	.folder-action-btn:hover {
		background-color: var(--color-bg-tertiary);
		color: var(--color-text-primary);
	}
</style>
