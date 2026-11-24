import { translate as faralTranslate } from '@faral/i18n';
import { api } from '$lib/api.js';
import {
	getAccessDirectory,
	previewAccess,
	type AccessPlan,
	type AccessOperation
} from '$lib/api/access.js';
import { createResourceKeyMaterial, wrapForMember } from './resource-crypto.js';
import { loadOrgPrivateKey } from './org-rotation.js';
import { certifyMailboxKey } from './org-certify.js';
import { checkResourceKey } from './key-trust.js';
import { vault } from './vault.svelte.js';

// Prepare every encrypted packet before submitting any change. Never serialize the
// privateKeyArmor returned by createResourceKeyMaterial into the operation payload.
/** A mailbox whose key was replaced but could not be confirmed, and why. */
export interface UnconfirmedMailbox {
	address: string;
	reason: string;
}
export type AppliedAccess = AccessOperation & { unconfirmed: UnconfirmedMailbox[] };

export async function applyAccessPlan(plan: AccessPlan, tenantId: string): Promise<AppliedAccess> {
	// Before anything is made: a new key of a mailbox or a calendar must be signed by the
	// organization, which needs this administrator's unlocked keys. Members' apps refuse a key
	// that is not signed, so replacing a key without them would lock every member out.
	for (const rp of plan.resources) {
		if (rp.rotate && (rp.resource.address || rp.resource.type === 'calendar') && !vault.unlocked) {
			throw new Error(
				`Unlock your keys first. The new key of ${rp.resource.address || rp.resource.name} must be signed by your organization, and that needs your keys.`
			);
		}
	}
	const material = [];
	const needsHistory = plan.resources.some((r) => r.added.length > 0);
	const orgKey = needsHistory ? await loadOrgPrivateKey(tenantId) : null;
	for (const rp of plan.resources) {
		let rotation: {
			public_key: string;
			org_encrypted_private_key: string;
			members: { user_id: string; encrypted_private_key: string }[];
		} = { public_key: '', org_encrypted_private_key: '', members: [] };
		if (rp.rotate) {
			const generated = await createResourceKeyMaterial(
				rp.resource.name,
				plan.org_public_key,
				rp.targets,
				{},
				rp.resource.address ?? undefined,
				tenantId
			);
			rotation = {
				public_key: generated.public_key,
				org_encrypted_private_key: generated.org_encrypted_private_key,
				members: generated.members
			};
		}
		const history = [];
		if (rp.added.length) {
			if (!orgKey) throw new Error('Unlock organization recovery keys to grant historical access');
			const { readMessage, decrypt, readPrivateKey } = await import('openpgp');
			// The newest copy is the key the new member will encrypt to, unless this change replaces
			// it. Anyone can encrypt a key to the organization key, so that copy must be the key the
			// organization signed for (resource-key-check.md). Older copies only read what was
			// stored under them.
			const current = rp.rotate ? 0 : Math.max(...rp.history.map((v) => v.version));
			for (const version of rp.history) {
				const bytes = Uint8Array.from(atob(version.org_encrypted_private_key), (c) =>
					c.charCodeAt(0)
				);
				const result = await decrypt({
					message: await readMessage({ binaryMessage: bytes }),
					decryptionKeys: orgKey,
					format: 'utf8'
				});
				const armor = String(result.data);
				const opened = await readPrivateKey({ armoredKey: armor });
				if (version.version === current) {
					const ref = rp.resource.address
						? { kind: 'mailbox' as const, address: rp.resource.address }
						: rp.resource.type === 'calendar'
							? { kind: 'calendar' as const, resourceId: rp.resource.id }
							: null;
					if (!ref)
						throw new Error(
							`The key of ${rp.resource.name} cannot be checked, so it was not given to anyone.`
						);
					await checkResourceKey(ref, opened.toPublic().armor(), {
						org_id: tenantId,
						org_public_key: orgKey.toPublic().armor(),
						certification: version.certification
					});
				}
				for (const person of rp.added) {
					const target = rp.targets.find((t) => t.user_id === person.user_id);
					if (!target) throw new Error(`No encryption key for ${person.email}`);
					history.push({
						user_id: person.user_id,
						version: version.version,
						encrypted_private_key: await wrapForMember(armor, target)
					});
				}
			}
		}
		material.push({ resource_id: rp.resource.id, ...rotation, history });
	}
	const result = await api.post<{ operation: AccessOperation }>('/admin/access/apply', {
		change: plan.change,
		revision: plan.revision,
		material
	});
	// A mailbox whose key was just replaced: the organization vouches for the new key, so senders
	// who knew the old one as confirmed are not told the mailbox cannot be confirmed any more.
	// Best-effort and without asking for a password; it needs the administrator's unlocked keys.
	// A mailbox that could not be confirmed is reported, so the administrator is not left
	// believing it was.
	const unconfirmed: UnconfirmedMailbox[] = [];
	for (const [i, rp] of plan.resources.entries()) {
		const publicKey = material[i].public_key;
		if (!rp.rotate || !publicKey) continue;
		// A mailbox by its address; a calendar, which has none, by its id. Members' apps refuse a
		// key the organization did not sign, so a key that is not signed is always reported.
		if (!rp.resource.address && rp.resource.type !== 'calendar') continue;
		const outcome = await certifyMailboxKey({
			orgId: tenantId,
			resourceId: rp.resource.id,
			address: rp.resource.address || undefined,
			publicKeyArmor: publicKey,
			orgPrivateKey: orgKey ?? undefined
		});
		if (outcome.status !== 'certified')
			unconfirmed.push({
				address: rp.resource.address || rp.resource.name,
				reason: outcome.reason
			});
	}
	return { ...result.operation, unconfirmed };
}

export interface RekeyOutcome {
	/** Ids of the shared resources that now have a new key, confirmed where they are mailboxes. */
	replaced: string[];
	/** Shared resources whose key was not replaced, or was replaced but not confirmed, and why. */
	failed: { id: string; name: string; reason: string }[];
}

/**
 * Give every shared mailbox and calendar a new key, without changing who has access.
 *
 * It runs after the organization key was replaced. Whoever held the old organization key
 * could open the shared keys it protected, so the same keys must not stay in use. Each
 * resource is one access change of kind `rekey`, applied like a member change: a new key
 * version for the people who have access, the mail server switched for a mailbox, and the
 * new organization key's statement for it. One failure does not stop the rest. Never throws.
 */
export async function rekeySharedResources(tenantId: string): Promise<RekeyOutcome> {
	const outcome: RekeyOutcome = { replaced: [], failed: [] };
	let resources: { id: string; name: string; type: string; owner_user_id?: string }[] = [];
	try {
		resources = (await getAccessDirectory()).directory.resources;
	} catch (e) {
		outcome.failed.push({
			id: '',
			name: faralTranslate('helper.429cbdeeda3f7abf'),
			reason: e instanceof Error ? e.message : faralTranslate('helper.427d8848a2f6badc')
		});
		return outcome;
	}
	// A member's own extra mailbox is theirs; a shared drive has no key in use yet.
	for (const r of resources.filter(
		(r) => !r.owner_user_id && (r.type === 'mailbox' || r.type === 'calendar')
	)) {
		const failure = await replaceResourceKey(tenantId, r.id);
		if (failure) outcome.failed.push({ id: r.id, name: r.name, reason: failure });
		else outcome.replaced.push(r.id);
	}
	return outcome;
}

/**
 * Give one shared mailbox or calendar a new key, signed by the organization, without changing
 * who has access. Members keep reading what was stored under the earlier keys. This is how a
 * resource whose key the organization never signed gets one that members' apps accept.
 *
 * Returns null when the new key is in use and signed, or the reason it is not. Never throws.
 */
export async function replaceResourceKey(
	tenantId: string,
	resourceId: string
): Promise<string | null> {
	try {
		const plan = await previewAccess({ kind: 'rekey', resource_id: resourceId });
		const applied = await applyAccessPlan(plan, tenantId);
		if (applied.status !== 'completed')
			return 'the change is not complete; use Retry on the access page';
		if (applied.unconfirmed.length)
			return `its new key is not signed (${applied.unconfirmed[0].reason})`;
		return null;
	} catch (e) {
		return e instanceof Error ? e.message : 'its key could not be replaced';
	}
}

/** One sentence for the rotation message about the shared keys; empty when there are none. */
export function rekeyNote(outcome: RekeyOutcome): string {
	const n = outcome.replaced.length;
	const done =
		n === 0
			? ''
			: n === 1
				? ' 1 shared mailbox or calendar got a new key.'
				: ` ${n} shared mailboxes and calendars got new keys.`;
	const failed = outcome.failed
		.map((f) => ` ${f.name} still has its old key: ${f.reason}.`)
		.join('');
	return done + failed;
}

/**
 * What to tell the administrator about mailboxes whose new key could not be confirmed. Empty
 * when there are none.
 */
export function unconfirmedNote(list: UnconfirmedMailbox[] | undefined): string {
	if (!list?.length) return '';
	return list
		.map(
			(m) =>
				` The new key of ${m.address} is not signed by your organization (${m.reason}), so its members cannot open it. Use "Replace key" on the shared resources page to sign a new one.`
		)
		.join('');
}
