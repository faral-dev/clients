export const AVATAR_COLORS = [
	'#5E5ADB',
	'#10b981',
	'#f59e0b',
	'#3b82f6',
	'#ef4444',
	'#8b5cf6',
	'#06b6d4',
	'#f97316'
];

export function avatarColor(key: string): string {
	let hash = 0;
	for (let i = 0; i < key.length; i++) {
		hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
	}
	return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

export function avatarInitial(name: string, email: string): string {
	if (name && name !== email) {
		return name.charAt(0).toUpperCase();
	}
	return email.charAt(0).toUpperCase();
}
