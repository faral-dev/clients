import type {
	SuggestionOptions,
	SuggestionProps,
	SuggestionKeyDownProps
} from '@tiptap/suggestion';
import { getChannelMembers } from '$lib/api/chat.js';
import type { MemberWithDetails } from '$lib/api/chat.js';
import MentionList from '$lib/components/MentionList.svelte';
import { mount, unmount } from 'svelte';

export interface MentionItem {
	id: string;
	label: string;
	name: string;
	email: string;
}

export interface MentionContext {
	selectedId: string | null;
	selectedType: 'channel' | 'dm' | null;
	dmOtherName?: string;
	dmOtherEmail?: string;
	currentUserEmail?: string;
}

// Tracks whether a mention suggestion popup is currently open.
// Exported so the editor's handleKeyDown can defer to the suggestion plugin.
export let mentionSuggestionActive = false;

// Simple cache for channel members to avoid re-fetching on every keystroke.
const memberCache = new Map<string, { members: MemberWithDetails[]; ts: number }>();
const CACHE_TTL = 30_000;

async function getCachedMembers(channelId: string): Promise<MemberWithDetails[]> {
	const cached = memberCache.get(channelId);
	if (cached && Date.now() - cached.ts < CACHE_TTL) {
		return cached.members;
	}
	const members = await getChannelMembers(channelId);
	memberCache.set(channelId, { members, ts: Date.now() });
	return members;
}

export function createMentionSuggestion(
	getContext: () => MentionContext
): Omit<SuggestionOptions<MentionItem>, 'editor'> {
	return {
		items: async ({ query }: { query: string }): Promise<MentionItem[]> => {
			const ctx = getContext();
			const q = query.toLowerCase();

			if (ctx.selectedType === 'channel' && ctx.selectedId) {
				try {
					const members = await getCachedMembers(ctx.selectedId);
					return members
						.filter(
							(m) =>
								m.email !== ctx.currentUserEmail &&
								(m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
						)
						.slice(0, 5)
						.map((m) => ({
							id: m.user_id,
							label: m.name || m.email,
							name: m.name,
							email: m.email
						}));
				} catch {
					return [];
				}
			} else if (ctx.selectedType === 'dm') {
				if (!ctx.dmOtherEmail) return [];
				const displayName = ctx.dmOtherName || ctx.dmOtherEmail;
				const other: MentionItem = {
					id: ctx.dmOtherEmail,
					label: displayName,
					name: displayName,
					email: ctx.dmOtherEmail
				};
				if (!q || other.name.toLowerCase().includes(q) || other.email.toLowerCase().includes(q)) {
					return [other];
				}
				return [];
			}
			return [];
		},

		render: () => {
			let component: ReturnType<typeof mount> | null = null;
			let popup: HTMLDivElement | null = null;
			let selectedIndex = 0;
			let currentItems: MentionItem[] = [];
			let currentCommand: ((item: MentionItem) => void) | null = null;

			function renderList() {
				if (!popup) return;
				// Unmount previous if exists
				if (component) {
					try {
						unmount(component);
					} catch {
						/* ok */
					}
				}
				component = mount(MentionList, {
					target: popup,
					props: {
						items: currentItems,
						selectedIndex,
						command: (item: MentionItem) => currentCommand?.(item)
					}
				});
			}

			return {
				onStart: (props: SuggestionProps<MentionItem>) => {
					mentionSuggestionActive = true;
					selectedIndex = 0;
					currentItems = props.items ?? [];
					currentCommand = props.command;

					popup = document.createElement('div');
					popup.style.position = 'absolute';
					popup.style.zIndex = '50';
					document.body.appendChild(popup);

					renderList();
					updatePosition(popup, props);
				},

				onUpdate: (props: SuggestionProps<MentionItem>) => {
					selectedIndex = 0;
					currentItems = props.items ?? [];
					currentCommand = props.command;

					if (popup) {
						renderList();
						updatePosition(popup, props);
					}
				},

				onKeyDown: (props: SuggestionKeyDownProps) => {
					if (props.event.key === 'Escape') {
						return true;
					}

					if (currentItems.length === 0) return false;

					if (props.event.key === 'ArrowUp') {
						selectedIndex = (selectedIndex + currentItems.length - 1) % currentItems.length;
						renderList();
						return true;
					}
					if (props.event.key === 'ArrowDown') {
						selectedIndex = (selectedIndex + 1) % currentItems.length;
						renderList();
						return true;
					}
					if (props.event.key === 'Enter') {
						const item = currentItems[selectedIndex];
						if (item && currentCommand) {
							currentCommand(item);
						}
						return true;
					}
					return false;
				},

				onExit: () => {
					mentionSuggestionActive = false;
					if (component) {
						try {
							unmount(component);
						} catch {
							/* ok */
						}
						component = null;
					}
					if (popup) {
						popup.remove();
						popup = null;
					}
					currentItems = [];
					currentCommand = null;
				}
			};

			function updatePosition(el: HTMLDivElement, props: SuggestionProps<MentionItem>) {
				const rect = props.clientRect?.();
				if (!rect) return;
				el.style.left = `${rect.left}px`;
				el.style.top = `${rect.top - 4}px`;
				el.style.transform = 'translateY(-100%)';
			}
		}
	};
}
