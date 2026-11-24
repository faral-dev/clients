const BASE = '/api';

function getToken(): string | null {
	if (typeof sessionStorage === 'undefined') return null;
	return sessionStorage.getItem('faral_admin_session');
}

/**
 * Send the administrator back through sign-in, once.
 *
 * faral's own session outlives the downstream Hydra token — the cookie lasts days, the access
 * token about an hour — so when the token can no longer be refreshed the portal still looks
 * signed in and a reload does not redirect. Every key operation then fails against a UI that
 * offers no way out. Clearing the token is what makes the layout's own check send us to the
 * OIDC flow on the next load.
 */
let reauthenticating = false;
export function reauthenticate(fresh = false): void {
	if (reauthenticating || typeof window === 'undefined') return;
	reauthenticating = true;
	try {
		sessionStorage.removeItem('faral_admin_session');
	} catch {
		/* a blocked sessionStorage must not stop the redirect */
	}
	// fresh: the sign-in page asks for the password also when the browser is remembered,
	// because only a password sign-in makes the account's keys available again.
	window.location.href = `/api/auth/oidc/login?origin=${encodeURIComponent(window.location.origin)}${fresh ? '&fresh=1' : ''}`;
}

async function request<T>(path: string, opts?: RequestInit): Promise<T> {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		...(opts?.headers as Record<string, string>)
	};
	const token = getToken();
	if (token) {
		headers['Authorization'] = `Bearer ${token}`;
	}
	const res = await fetch(`${BASE}${path}`, {
		...opts,
		headers,
		credentials: 'include'
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		// No retry recovers an unusable session; only signing in again does. That includes a
		// session that wasn't issued to the admin portal, which the server refuses here.
		if (
			res.status === 401 ||
			body.code === 'reauth_required' ||
			body.code === 'admin_portal_required'
		) {
			reauthenticate();
		}
		// The status travels with the error: some callers must tell "does not exist" from a
		// failed request (key-trust.ts).
		// So does the server's code for it, when it names one (`rotation_required`).
		throw Object.assign(new Error(body.error || res.statusText), {
			status: res.status,
			code: typeof body.code === 'string' ? body.code : undefined
		});
	}
	// Some routes answer without a body (204). That is success, not a malformed answer.
	if (res.status === 204) return undefined as T;
	return res.json();
}

export const api = {
	get: <T>(path: string) => request<T>(path),
	post: <T>(path: string, body?: unknown) =>
		request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
	put: <T>(path: string, body?: unknown) =>
		request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
	patch: <T>(path: string, body?: unknown) =>
		request<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined }),
	delete: <T>(path: string) => request<T>(path, { method: 'DELETE' })
};

// Admin API
export const admin = {
	getTenant: () => api.get<TenantInfo>('/admin/tenant'),
	listMembers: () => api.get<Member[]>('/admin/members'),
	getMember: (id: string) => api.get<Member>(`/admin/members/${id}`),
	updateMember: (id: string, data: Partial<MemberUpdate>) =>
		api.patch<void>(`/admin/members/${id}`, data),
	suspendMember: (id: string) => api.post<void>(`/admin/members/${id}/suspend`),
	reactivateMember: (id: string) => api.post<void>(`/admin/members/${id}/reactivate`),
	deleteMember: (id: string, purge = false) =>
		api.delete<void>(`/admin/members/${id}${purge ? '?purge=true' : ''}`),
	listInvites: () => api.get<Invite[]>('/admin/invites'),
	createInvite: (role: string, email: string) =>
		api.post<InviteResponse>('/admin/invites', { role, email }),
	revokeInvite: (id: string) => api.delete<void>(`/admin/invites/${id}`),
	listDepartments: () => api.get<Department[]>('/admin/departments'),
	createDepartment: (name: string, description?: string) =>
		api.post<Department>('/admin/departments', { name, description }),
	updateDepartment: (id: string, data: { name?: string; description?: string }) =>
		api.patch<void>(`/admin/departments/${id}`, data),
	deleteDepartment: (id: string) => api.delete<void>(`/admin/departments/${id}`),
	// Domains
	listDomains: () => api.get<Domain[]>('/admin/domains'),
	createDomain: (domain: string) => api.post<DomainWithRecords>('/admin/domains', { domain }),
	getDomain: (id: string) => api.get<DomainWithRecords>(`/admin/domains/${id}`),
	verifyDomain: (id: string) => api.post<VerificationResult>(`/admin/domains/${id}/verify`),
	activateDomain: (id: string) => api.post<void>(`/admin/domains/${id}/activate`),
	deleteDomain: (id: string) => api.delete<void>(`/admin/domains/${id}`)
};

// Types
export interface TenantInfo {
	id: string;
	type: string;
	slug: string;
	display_name: string;
	plan: string;
	status: string;
	storage_pool_bytes: number;
	member_count: number;
	drive_used_bytes: number;
	created_at: string;
}

export interface Member {
	user_id: string;
	email: string;
	first_name: string;
	last_name: string;
	role: string;
	status: string;
	drive_quota_bytes: number;
	mail_quota_bytes: number;
	drive_used_bytes: number;
	department_id?: string;
	department_name?: string;
	last_login_at?: string;
	joined_at?: string;
}

export interface MemberUpdate {
	role: string;
	drive_quota_bytes: number;
	mail_quota_bytes: number;
	department_id: string;
}

export interface Invite {
	link: string;
	id: string;
	token: string;
	role: string;
	email: string;
	expires_at: string;
	created_at: string;
}

export interface InviteResponse {
	id: string;
	token: string;
	link: string;
	role: string;
	expires_at: string;
	created_at: string;
}

export interface Department {
	id: string;
	tenant_id: string;
	name: string;
	description?: string;
	created_at: string;
}

export interface Domain {
	id: string;
	tenant_id: string;
	domain: string;
	status: string;
	verification_token: string;
	txt_verified: boolean;
	mx_verified: boolean;
	spf_verified: boolean;
	dkim_verified: boolean;
	dmarc_verified: boolean;
	dkim_public_key: string;
	dkim_selector: string;
	stalwart_configured: boolean;
	last_checked_at?: string;
	verified_at?: string;
	created_at: string;
}

export interface DNSRecord {
	type: string;
	host: string;
	value: string;
	priority?: number;
	verified: boolean;
}

export interface DNSRecords {
	txt_verification: DNSRecord;
	mx: DNSRecord;
	spf: DNSRecord;
	dkim: DNSRecord;
	dmarc: DNSRecord;
}

export interface DomainWithRecords extends Domain {
	dns_records: DNSRecords;
}

export interface VerificationResult {
	txt_verified: boolean;
	mx_verified: boolean;
	spf_verified: boolean;
	dkim_verified: boolean;
	dmarc_verified: boolean;
	all_verified: boolean;
	errors?: string[];
}
