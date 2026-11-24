type ToastType = 'info' | 'success' | 'warning' | 'error';

export type ToastIntent =
	'success' | 'error' | 'warning' | 'info' | 'undo' | 'notification' | 'incoming_call';

export interface ToastAction {
	label: string;
	handler: () => void;
}

export interface Toast {
	id: number;
	message: string;
	type: ToastType;
	action?: ToastAction;
}

const INTENT_CONFIG: Record<
	ToastIntent,
	{ type: ToastType; duration: number; actionLabel?: string }
> = {
	success: { type: 'success', duration: 3000 },
	error: { type: 'error', duration: 5000 },
	warning: { type: 'warning', duration: 4000 },
	info: { type: 'info', duration: 3000 },
	undo: { type: 'info', duration: 7000, actionLabel: 'Undo' },
	notification: { type: 'info', duration: 8000, actionLabel: 'Open' },
	incoming_call: { type: 'warning', duration: 15000, actionLabel: 'Answer' }
};

let toasts = $state<Toast[]>([]);
let nextId = 0;

function addToast(
	message: string,
	type: ToastType,
	duration: number,
	action?: ToastAction
): number {
	const id = nextId++;
	toasts = [...toasts, { id, message, type, action }];
	if (toasts.length > 3) {
		toasts = toasts.slice(-3);
	}
	setTimeout(() => {
		toasts = toasts.filter((t) => t.id !== id);
	}, duration);
	return id;
}

export const toast = {
	get items() {
		return toasts;
	},

	success(message: string) {
		return addToast(message, INTENT_CONFIG.success.type, INTENT_CONFIG.success.duration);
	},

	error(message: string) {
		return addToast(message, INTENT_CONFIG.error.type, INTENT_CONFIG.error.duration);
	},

	warning(message: string) {
		return addToast(message, INTENT_CONFIG.warning.type, INTENT_CONFIG.warning.duration);
	},

	info(message: string) {
		return addToast(message, INTENT_CONFIG.info.type, INTENT_CONFIG.info.duration);
	},

	undo(message: string, handler: () => void) {
		const cfg = INTENT_CONFIG.undo;
		return addToast(message, cfg.type, cfg.duration, { label: cfg.actionLabel!, handler });
	},

	notification(message: string, handler: () => void) {
		const cfg = INTENT_CONFIG.notification;
		return addToast(message, cfg.type, cfg.duration, { label: cfg.actionLabel!, handler });
	},

	incomingCall(message: string, handler: () => void) {
		const cfg = INTENT_CONFIG.incoming_call;
		return addToast(message, cfg.type, cfg.duration, { label: cfg.actionLabel!, handler });
	},

	dismiss(id: number) {
		toasts = toasts.filter((t) => t.id !== id);
	}
};
