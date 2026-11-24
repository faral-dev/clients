import { api } from './client.js';
import type { NotificationPreferences } from './types.js';

export function getNotificationPreferences(): Promise<NotificationPreferences> {
	return api.get<NotificationPreferences>('/notifications/preferences');
}

export function updateNotificationPreferences(
	req: Partial<NotificationPreferences>
): Promise<NotificationPreferences> {
	return api.put<NotificationPreferences>('/notifications/preferences', req);
}

export function ackNotification(notification_id: string, action: 'dismiss' | 'read' | 'click') {
	return api.post<{ status: string }>('/notifications/ack', { notification_id, action });
}
