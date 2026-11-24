type ToastType = 'success' | 'error' | 'warning' | 'info';

interface Toast {
	id: number;
	type: ToastType;
	message: string;
}

let items = $state<Toast[]>([]);
let nextId = 0;

function add(type: ToastType, message: string, duration = 3000) {
	const id = nextId++;
	items = [...items, { id, type, message }];
	setTimeout(() => dismiss(id), duration);
}

function dismiss(id: number) {
	items = items.filter((t) => t.id !== id);
}

export const toast = {
	success: (msg: string) => add('success', msg),
	error: (msg: string) => add('error', msg, 5000),
	warning: (msg: string) => add('warning', msg, 4000),
	info: (msg: string) => add('info', msg),
	dismiss,
	get items() {
		return items;
	}
};
