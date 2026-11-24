/**
 * Making and showing Drive links, on the owner's side (the Drive key tree in docs/architecture/README.md, phase 6;
 * the crypto is in link-crypto.ts). Everything a link holds is made here and sent wrapped: the
 * link row (the node key under link_kek), recipient_kek (link_kek under the key the URL and
 * passphrase derive), and manager_kek and manager_secret (link_kek and the URL secret under the
 * node key), plus SHA-256 of the auth value. The URL secret and the passphrase never leave the
 * owner's device except in the link they hand out.
 */

import * as driveApi from '$lib/api/drive.js';
import type { DriveLink, NewDriveLink } from '$lib/api/drive.js';
import { defaultKeyParams, generateLinkPassphrase, generateSalt } from '@faral/keys';
import {
	fromBase64,
	importNodeKey,
	nodeKeyAAD,
	toBase64,
	unwrapNodeKey,
	wrapNodeKey
} from './key-wrap.js';
import {
	isKeyConflict,
	nodeKey,
	rememberRows,
	withRawNodeKey,
	type KeyedNode
} from './drive-keys.js';
import {
	deriveLinkKeys,
	LINK_SECRET_LEN,
	linkAAD,
	linkIkm,
	passphraseHash,
	sha256,
	toBase64Url
} from './link-crypto.js';
import { prepareForSharing } from './drive-files.js';

export interface LinkOptions {
	expiresAt: Date;
	maxDownloads?: number | null;
	/** Protect the link with a generated six-word passphrase, sent separately. */
	passphrase: boolean;
}

export interface CreatedLink {
	url: string;
	/** The passphrase, shown once: it is never stored. */
	passphrase: string | null;
	link: DriveLink;
}

const ATTEMPTS = 3;

/** A link's URL: its id in the path, its secret in the fragment, which never reaches a server. */
export function linkUrl(linkId: string, secret: Uint8Array, origin = location.origin): string {
	return `${origin}/s/${linkId}#${toBase64Url(secret)}`;
}

/** Everything a new link to a node at its current key version holds, and its URL. */
export async function makeLink(
	node: KeyedNode & { key_version: number },
	opts: LinkOptions
): Promise<{ body: NewDriveLink; url: string; passphrase: string | null }> {
	const id = crypto.randomUUID();
	const version = node.key_version;
	const secret = crypto.getRandomValues(new Uint8Array(LINK_SECRET_LEN));
	const kek = crypto.getRandomValues(new Uint8Array(32));
	let hash: Uint8Array | null = null;
	try {
		const kekKey = await importNodeKey(kek);
		const nodeCK = await nodeKey(node);
		const wrapped_key = await withRawNodeKey(node, async (raw) =>
			toBase64(await wrapNodeKey(raw, kekKey, nodeKeyAAD('link', node.id, version, id, 0)))
		);

		let passphrase: string | null = null;
		const body: Partial<NewDriveLink> = {};
		if (opts.passphrase) {
			passphrase = generateLinkPassphrase();
			const salt = generateSalt();
			const params = defaultKeyParams();
			hash = await passphraseHash(passphrase, salt, params);
			body.kdf_salt = toBase64(salt);
			body.kdf_params = { ...params };
		}
		const ikm = linkIkm(secret, hash);
		try {
			const { recipientKey, auth } = await deriveLinkKeys(id, ikm);
			Object.assign(body, {
				id,
				key_version: version,
				wrapped_key,
				auth_hash: toBase64(await sha256(auth)),
				recipient_kek: toBase64(await wrapNodeKey(kek, recipientKey, linkAAD('recipient', id, 0))),
				manager_kek: toBase64(await wrapNodeKey(kek, nodeCK, linkAAD('managerKek', id, version))),
				manager_secret: toBase64(
					await wrapNodeKey(secret, nodeCK, linkAAD('managerSecret', id, version))
				),
				expires_at: opts.expiresAt.toISOString(),
				max_downloads: opts.maxDownloads ?? null
			});
			auth.fill(0);
		} finally {
			ikm.fill(0);
		}
		return { body: body as NewDriveLink, url: linkUrl(id, secret), passphrase };
	} finally {
		secret.fill(0);
		kek.fill(0);
		hash?.fill(0);
	}
}

/**
 * Create a link to one of the caller's files or folders. The subtree is made ready first (its
 * legacy files and documents moved to their own keys), so everything the link shows can be opened.
 */
export async function createDriveLink(nodeId: string, opts: LinkOptions): Promise<CreatedLink> {
	let node = await prepareForSharing(nodeId);
	for (let attempt = 1; ; attempt++) {
		const made = await makeLink(node as KeyedNode & { key_version: number }, opts);
		try {
			const link = await driveApi.createLink(nodeId, made.body);
			return { url: made.url, passphrase: made.passphrase, link };
		} catch (err) {
			// It rotated while the link was made: make it again for the new version.
			if (!isKeyConflict(err, 'key_version_changed') || attempt >= ATTEMPTS) throw err;
			node = await driveApi.getFile(nodeId);
			rememberRows([node]);
		}
	}
}

/** A link's URL again, from its secret wrapped under the node key. The passphrase isn't kept. */
export async function driveLinkUrl(nodeId: string, link: DriveLink): Promise<string> {
	const key = await nodeKey({ id: nodeId, key_version: link.manager_key_version });
	const secret = await unwrapNodeKey(
		fromBase64(link.manager_secret),
		key,
		linkAAD('managerSecret', link.id, link.manager_key_version)
	);
	try {
		return linkUrl(link.id, secret);
	} finally {
		secret.fill(0);
	}
}
