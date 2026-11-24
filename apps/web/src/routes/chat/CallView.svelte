<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onDestroy, onMount, tick } from 'svelte';
	import {
		Room,
		RoomEvent,
		Track,
		ExternalE2EEKeyProvider,
		type RemoteTrack,
		type RemoteTrackPublication,
		type RemoteParticipant,
		type LocalTrackPublication,
		type TrackPublication,
		type Participant
	} from 'livekit-client';
	import { callStore, type ActiveCall } from '$lib/stores/call.svelte.js';
	import { chat } from '$lib/stores/chat.svelte.js';
	import { auth } from '$lib/stores/auth.svelte.js';
	import * as callApi from '$lib/api/calls.js';
	// Bundled from the installed livekit-client so the worker always matches the client version.
	import E2EEWorker from 'livekit-client/e2ee-worker?worker';
	import Avatar from '$lib/components/Avatar.svelte';
	import CallChatPanel from './CallChatPanel.svelte';

	interface ParticipantTile {
		identity: string;
		name: string;
		email: string; // stored in metadata
		hasVideo: boolean;
	}

	let room: Room | null = $state(null);
	let localVideoEl: HTMLVideoElement | undefined = $state();
	let audioMuted = $state(false);
	let videoMuted = $state(false);
	let elapsed = $state(0);
	let elapsedTimer: ReturnType<typeof setInterval> | undefined;
	let livekitParticipantCount = $state(1);
	let expanded = $state(false);
	let chatOpen = $state(false);

	// Reactive map of remote participants keyed by identity.
	let remoteTiles = $state<Map<string, ParticipantTile>>(new Map());
	let remoteTileList = $derived([...remoteTiles.values()]);
	let gridCols = $derived(remoteTileList.length <= 1 ? 1 : remoteTileList.length <= 4 ? 2 : 3);

	// Map to hold attached video elements per participant identity.
	let videoElements = new Map<string, HTMLElement>();

	let connectedCallId: string | null = null;
	let callError = $state('');
	let encryptionWorker: Worker | null = null;

	// Ringtone via Web Audio API.
	let ringCtx: AudioContext | null = null;
	let ringInterval: ReturnType<typeof setInterval> | undefined;
	let audioPrimed = false;

	async function ensureRingContext(): Promise<AudioContext | null> {
		if (typeof window === 'undefined') return null;
		if (!ringCtx) {
			ringCtx = new AudioContext();
		}
		if (ringCtx.state === 'suspended') {
			try {
				await ringCtx.resume();
			} catch {
				// Ignore resume failures until next user gesture.
			}
		}
		return ringCtx;
	}

	async function primeAudioFromGesture() {
		const ctx = await ensureRingContext();
		if (!ctx || audioPrimed || ctx.state !== 'running') return;
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.frequency.value = 440;
		gain.gain.value = 0.00001;
		osc.connect(gain);
		gain.connect(ctx.destination);
		const now = ctx.currentTime;
		osc.start(now);
		osc.stop(now + 0.02);
		audioPrimed = true;
	}

	function armAudioUnlockListeners() {
		if (typeof window === 'undefined') return () => {};
		const unlock = () => {
			void (async () => {
				await primeAudioFromGesture();
				if (call?.status === 'ringing' && call.direction === 'incoming' && !ringInterval) {
					startRingtone();
				}
				if (ringCtx?.state === 'running') {
					window.removeEventListener('pointerdown', unlock);
					window.removeEventListener('keydown', unlock);
					window.removeEventListener('touchstart', unlock);
				}
			})();
		};
		window.addEventListener('pointerdown', unlock, { passive: true });
		window.addEventListener('keydown', unlock, { passive: true });
		window.addEventListener('touchstart', unlock, { passive: true });
		return () => {
			window.removeEventListener('pointerdown', unlock);
			window.removeEventListener('keydown', unlock);
			window.removeEventListener('touchstart', unlock);
		};
	}

	function playBurst(ctx: AudioContext) {
		const now = ctx.currentTime;
		const osc1 = ctx.createOscillator();
		const osc2 = ctx.createOscillator();
		const gain = ctx.createGain();
		osc1.frequency.value = 440;
		osc2.frequency.value = 480;
		gain.gain.value = 0.15;
		osc1.connect(gain);
		osc2.connect(gain);
		gain.connect(ctx.destination);
		osc1.start(now);
		osc2.start(now);
		osc1.stop(now + 1);
		osc2.stop(now + 1);
	}

	function startRingtone() {
		stopRingtone();
		void (async () => {
			const ctx = await ensureRingContext();
			if (!ctx || ctx.state !== 'running') return;
			playBurst(ctx);
			ringInterval = setInterval(() => {
				if (!ringCtx || ringCtx.state !== 'running') return;
				playBurst(ringCtx);
			}, 3000);
		})();
	}

	function stopRingtone(closeContext = false) {
		if (ringInterval) {
			clearInterval(ringInterval);
			ringInterval = undefined;
		}
		if (closeContext && ringCtx) {
			void ringCtx.close();
			ringCtx = null;
			audioPrimed = false;
		}
	}

	let call: ActiveCall | null = $derived(callStore.activeCall);

	$effect(() => {
		if (call?.status === 'ringing' && call.direction === 'incoming') {
			startRingtone();
		} else {
			stopRingtone();
		}
		return () => stopRingtone();
	});

	let releaseAudioUnlock = () => {};
	onMount(() => {
		releaseAudioUnlock = armAudioUnlockListeners();
	});

	$effect(() => {
		if (call?.status === 'connected' && call.callId !== connectedCallId) {
			connectedCallId = call.callId;
			connectToRoom();
		}
		if (!call) {
			connectedCallId = null;
		}
	});

	$effect(() => {
		if (call?.status === 'connected' && call.startedAt) {
			elapsed = 0;
			elapsedTimer = setInterval(() => {
				if (call?.startedAt) {
					elapsed = Math.floor((Date.now() - call.startedAt.getTime()) / 1000);
				}
			}, 1000);
		}
		return () => {
			if (elapsedTimer) {
				clearInterval(elapsedTimer);
				elapsedTimer = undefined;
			}
		};
	});

	function upsertTile(participant: RemoteParticipant, hasVideo: boolean) {
		const next = new Map(remoteTiles);
		const existing = next.get(participant.identity);
		next.set(participant.identity, {
			identity: participant.identity,
			name: participant.name || existing?.name || '',
			email: participant.metadata || existing?.email || '',
			hasVideo
		});
		remoteTiles = next;
	}

	function removeTile(identity: string) {
		const el = videoElements.get(identity);
		if (el) el.remove();
		videoElements.delete(identity);
		const next = new Map(remoteTiles);
		next.delete(identity);
		remoteTiles = next;
	}

	/** Ensure a video element plays after DOM attachment (Firefox requires this). */
	function nudgePlay(el: HTMLElement) {
		if (el instanceof HTMLVideoElement) el.play().catch(() => {});
	}

	/** Svelte action: attaches/detaches a LiveKit video element to this DOM node. */
	function attachVideo(node: HTMLDivElement, identity: string) {
		const el = videoElements.get(identity);
		if (el) {
			node.appendChild(el);
			nudgePlay(el);
		}

		return {
			update(newIdentity: string) {
				// Clear previous children and attach new element.
				while (node.firstChild) node.removeChild(node.firstChild);
				const el = videoElements.get(newIdentity);
				if (el) {
					node.appendChild(el);
					nudgePlay(el);
				}
			},
			destroy() {
				// Just detach from this container; the element stays in videoElements map.
			}
		};
	}

	/** Create a video element from a track with Firefox-compatible attributes. */
	function createVideoElement(track: RemoteTrack): HTMLVideoElement {
		const el = track.attach() as HTMLVideoElement;
		el.style.width = '100%';
		el.style.height = '100%';
		el.style.objectFit = 'cover';
		el.style.borderRadius = '4px';
		// Ensure autoplay works in Firefox (video-only tracks need explicit muted).
		el.muted = true;
		el.playsInline = true;
		el.autoplay = true;
		return el;
	}

	async function connectToRoom() {
		if (!call) return;
		callError = '';
		let pendingRoom: Room | null = null;
		try {
			const { token, url } =
				call.roomType === 'channel'
					? await callApi.getChannelCallToken(call.channelId)
					: await callApi.getCallToken(call.dmId);
			// E2EE: derive room key from per-conversation AES key
			const convId = call.roomType === 'channel' ? call.channelId : call.dmId;
			const { getConversationKeyRaw } = await import('$lib/crypto/chat-crypto.js');
			const convKeyRaw = await getConversationKeyRaw(convId);
			const keyProvider = new ExternalE2EEKeyProvider();
			await keyProvider.setKey(convKeyRaw.slice().buffer as ArrayBuffer);
			const e2eeWorker = new E2EEWorker();
			encryptionWorker = e2eeWorker;
			const r = new Room({ e2ee: { keyProvider, worker: e2eeWorker } });
			pendingRoom = r;
			// Fail closed: enable encryption before connecting or publishing any media.
			await r.setE2EEEnabled(true);

			r.on(
				RoomEvent.TrackSubscribed,
				(track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant) => {
					if (track.kind === Track.Kind.Video) {
						const el = createVideoElement(track);
						videoElements.set(participant.identity, el);
						upsertTile(participant, true);
					} else if (track.kind === Track.Kind.Audio) {
						const el = track.attach();
						el.style.display = 'none';
						document.body.appendChild(el);
						// Firefox may block audio autoplay — nudge playback.
						(el as HTMLAudioElement).play().catch(() => {});
					}
				}
			);

			r.on(
				RoomEvent.TrackUnsubscribed,
				(track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant) => {
					if (track.kind === Track.Kind.Video) {
						// Only remove our tracked element — do NOT call track.detach() globally.
						const el = videoElements.get(participant.identity);
						if (el) {
							el.remove();
							videoElements.delete(participant.identity);
						}
						const hasVideo = Array.from(participant.videoTrackPublications.values()).some(
							(p) => p.isSubscribed && !p.isMuted
						);
						upsertTile(participant, hasVideo);
					} else if (track.kind === Track.Kind.Audio) {
						// Safe to detach audio elements.
						track.detach().forEach((el) => el.remove());
					}
				}
			);

			r.on(RoomEvent.TrackMuted, (pub: TrackPublication, participant: Participant) => {
				// Skip local participant — only track remote camera state.
				if (participant === r.localParticipant) return;
				if (pub.kind === Track.Kind.Video) {
					const rp = participant as RemoteParticipant;
					const el = videoElements.get(rp.identity);
					if (el) {
						el.remove();
						videoElements.delete(rp.identity);
					}
					upsertTile(rp, false);
				}
			});

			r.on(RoomEvent.TrackUnmuted, (pub: TrackPublication, participant: Participant) => {
				if (participant === r.localParticipant) return;
				if (pub.kind === Track.Kind.Video && pub.track) {
					const rp = participant as RemoteParticipant;
					const el = createVideoElement(pub.track as RemoteTrack);
					videoElements.set(rp.identity, el);
					upsertTile(rp, true);
				}
			});

			r.on(RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
				livekitParticipantCount = r.remoteParticipants.size + 1;
				// Add a tile immediately (camera-off state until video arrives).
				upsertTile(participant, false);
			});

			r.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
				livekitParticipantCount = r.remoteParticipants.size + 1;
				removeTile(participant.identity);
			});

			r.localParticipant.on('localTrackPublished', (pub: LocalTrackPublication) => {
				if (pub.track && pub.track.kind === Track.Kind.Video && localVideoEl) {
					pub.track.attach(localVideoEl);
					localVideoEl.play().catch(() => {});
				}
			});

			try {
				await r.connect(url, token);
			} catch (err) {
				// Firefox may throw during /rtc/v1 → /rtc fallback even though
				// the room actually connects. Only bail if truly disconnected.
				if (r.state !== 'connected') {
					throw err;
				}
				console.warn('LiveKit connect threw but room is connected:', err);
			}

			livekitParticipantCount = r.remoteParticipants.size + 1;

			// Initialize tiles for participants already in the room.
			for (const p of r.remoteParticipants.values()) {
				const hasVideo = Array.from(p.videoTrackPublications.values()).some(
					(pub) => pub.isSubscribed && !pub.isMuted
				);
				upsertTile(p, hasVideo);
			}

			await tick();
			room = r;

			try {
				// Batch camera + mic into one SDP negotiation to avoid
				// Firefox DOMException from concurrent track publishing.
				await r.localParticipant.enableCameraAndMicrophone();
			} catch (err) {
				console.warn('Failed to enable camera/mic, trying individually:', err);
				try {
					await r.localParticipant.setCameraEnabled(true);
				} catch {
					videoMuted = true;
				}
				try {
					await r.localParticipant.setMicrophoneEnabled(true);
				} catch {
					audioMuted = true;
				}
			}
		} catch (err) {
			callError = $i18nText('web.routes.chat.CallView.svelte.6146f8e3ab');
			await pendingRoom?.disconnect(true).catch(() => {});
			encryptionWorker?.terminate();
			encryptionWorker = null;
			console.error('Failed to connect to LiveKit room:', err);
		}
	}

	function toggleAudio() {
		if (!room) return;
		audioMuted = !audioMuted;
		room.localParticipant.setMicrophoneEnabled(!audioMuted).catch(() => {});
	}

	async function toggleVideo() {
		if (!room) return;
		videoMuted = !videoMuted;
		await room.localParticipant.setCameraEnabled(!videoMuted);
		if (!videoMuted) {
			await tick(); // wait for Svelte to render the new <video> element
			const camPub = room.localParticipant.getTrackPublication(Track.Source.Camera);
			if (camPub?.track && localVideoEl) {
				camPub.track.attach(localVideoEl);
				localVideoEl.play().catch(() => {});
			}
		}
	}

	function toggleExpand() {
		expanded = !expanded;
	}

	function disconnectRoom() {
		encryptionWorker?.terminate();
		encryptionWorker = null;
		if (!room) return;
		chat.clearCallChatThread();
		chatOpen = false;
		const r = room;
		room = null;
		// Clean up UI immediately — don't wait for network teardown.
		remoteTiles = new Map();
		videoElements.clear();
		localVideoEl = undefined;
		// Disconnect in background — no need to await.
		r.disconnect(true).catch(() => {});
	}

	async function handleHangUp() {
		disconnectRoom();
		expanded = false;
		await callStore.hangUp();
	}

	async function handleAccept() {
		if (!call) return;
		await callStore.acceptIncoming(call.dmId, call.callId);
	}

	async function handleReject() {
		if (!call) return;
		await callStore.rejectIncoming(call.dmId, call.callId);
	}

	async function handleCancel() {
		await handleHangUp();
	}

	function formatDuration(s: number): string {
		const m = Math.floor(s / 60);
		const sec = s % 60;
		return `${m}:${sec.toString().padStart(2, '0')}`;
	}

	onDestroy(() => {
		disconnectRoom();
		if (elapsedTimer) {
			clearInterval(elapsedTimer);
		}
		releaseAudioUnlock();
		stopRingtone(true);
	});
</script>

{#if call}
	<div
		class="fixed z-50 overflow-hidden shadow-2xl transition-all duration-200 {expanded
			? 'inset-0 rounded-none'
			: 'right-4 bottom-4 w-[360px] rounded-xl'}"
		style="background-color: #1a1a2e;"
	>
		{#if call.status === 'ringing' && call.direction === 'outgoing'}
			<div class="flex flex-col items-center gap-3 px-6 py-5">
				<Avatar email={call.otherEmail} name={call.otherName} size={56} />
				<p class="text-sm font-medium text-white">
					{$i18nText('dynamic.cabe516c1f25eb60', { p0: String(call.otherName || call.otherEmail) })}
				</p>
				<button
					type="button"
					class="flex h-10 w-10 items-center justify-center rounded-full bg-red-600 text-white transition-colors hover:bg-red-700"
					title={$i18nText('web.routes.chat.CallView.svelte.bdb15c8c2f')}
					onclick={handleCancel}
				>
					<svg
						class="h-5 w-5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
					</svg>
				</button>
			</div>
		{:else if call.status === 'ringing' && call.direction === 'incoming'}
			<div class="flex flex-col items-center gap-3 px-6 py-5">
				<Avatar email={call.otherEmail} name={call.otherName} size={56} />
				<p class="text-sm font-medium text-white">
					{$i18nText('dynamic.ea913d57647bfc3e', { p0: String(call.otherName || call.otherEmail) })}
				</p>
				<div class="flex gap-4">
					<button
						type="button"
						class="flex h-10 w-10 items-center justify-center rounded-full bg-green-600 text-white transition-colors hover:bg-green-700"
						title={$i18nText('web.routes.chat.CallView.svelte.4828a6ab2b')}
						onclick={handleAccept}
					>
						<svg class="h-5 w-5" fill="currentColor" viewBox="0 0 24 24">
							<path
								d="M20.01 15.38c-1.23 0-2.42-.2-3.53-.56a.977.977 0 00-1.01.24l-1.57 1.97c-2.83-1.35-5.48-3.9-6.89-6.83l1.95-1.66c.27-.28.35-.67.24-1.02-.37-1.11-.56-2.3-.56-3.53 0-.54-.45-.99-.99-.99H4.19C3.65 3 3 3.24 3 3.99 3 13.28 10.73 21 20.01 21c.71 0 .99-.63.99-1.18v-3.45c0-.54-.45-.99-.99-.99z"
							/>
						</svg>
					</button>
					<button
						type="button"
						class="flex h-10 w-10 items-center justify-center rounded-full bg-red-600 text-white transition-colors hover:bg-red-700"
						title={$i18nText('web.routes.chat.CallView.svelte.ea68f86959')}
						onclick={handleReject}
					>
						<svg
							class="h-5 w-5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
						</svg>
					</button>
				</div>
			</div>
		{:else if call.status === 'connected'}
			{#if callError}
				<p role="alert" class="px-4 py-2 text-sm text-white">{callError}</p>
			{/if}
			<div class="relative flex h-full w-full flex-row" style={expanded ? '' : 'height: 250px;'}>
				<div class="relative flex min-w-0 flex-1 flex-col">
					<!-- Remote participant grid -->
					<div
						class="min-h-0 flex-1"
						style="background-color: #1a1a2e; display: grid; grid-template-columns: repeat({gridCols}, 1fr); gap: 2px;"
					>
						{#each remoteTileList as tile (tile.identity)}
							{#if tile.hasVideo}
								<!-- Video tile — LiveKit element gets attached here -->
								<div
									use:attachVideo={tile.identity}
									class="relative min-h-0 overflow-hidden"
									style="background-color: #0d0d1a; border-radius: 4px;"
								></div>
							{:else}
								<!-- Camera-off avatar tile -->
								<div
									class="flex flex-col items-center justify-center gap-2"
									style="background-color: #0d0d1a; border-radius: 4px;"
								>
									<Avatar
										email={tile.email || tile.identity}
										name={tile.name}
										size={expanded ? 80 : 48}
									/>
									{#if tile.name}
										<span class="max-w-[120px] truncate text-xs text-white/70">{tile.name}</span>
									{/if}
								</div>
							{/if}
						{/each}
					</div>

					<!-- Local PIP -->
					<div
						class="absolute right-2 overflow-hidden rounded-lg border border-white/20 shadow-lg {expanded
							? 'bottom-16 h-[120px] w-[160px]'
							: 'bottom-14 h-[75px] w-[100px]'}"
						style="background-color: #0d0d1a;"
					>
						{#if videoMuted}
							<div class="flex h-full w-full items-center justify-center">
								<Avatar
									email={auth.user?.email || 'me'}
									name={auth.user?.name || $i18nText('web.routes.chat.CallView.svelte.6f93e9a928')}
									size={expanded ? 40 : 28}
								/>
							</div>
						{:else}
							<video
								bind:this={localVideoEl}
								autoplay
								playsinline
								muted
								class="h-full w-full object-cover"
							></video>
						{/if}
					</div>

					<!-- Duration badge -->
					<div
						class="absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-0.5 text-xs font-medium text-white"
					>
						{formatDuration(elapsed)}
					</div>

					<!-- Participant count for channel calls -->
					{#if call.roomType === 'channel'}
						<div
							class="absolute top-2 right-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white"
						>
							<svg class="h-3 w-3" fill="currentColor" viewBox="0 0 24 24">
								<path
									d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"
								/>
							</svg>
							{livekitParticipantCount}
						</div>
					{/if}

					<!-- Call label -->
					<div
						class="absolute top-2 left-2 max-w-[140px] truncate rounded-full bg-black/60 px-2 py-0.5 text-xs text-white/80"
					>
						{call.otherName || $i18nText('web.routes.chat.CallView.svelte.9be175a92c')}
					</div>

					<!-- Controls bar -->
					<div
						class="absolute bottom-0 left-0 flex w-full items-center justify-center gap-3 bg-gradient-to-t from-black/80 to-transparent px-4 py-3"
					>
						<button
							type="button"
							class="flex h-9 w-9 items-center justify-center rounded-full text-white transition-colors {audioMuted
								? 'bg-white/30'
								: 'bg-white/10 hover:bg-white/20'}"
							title={audioMuted
								? $i18nText('context.90620d9b8624c5dc')
								: $i18nText('context.ba8d270d685a66b1')}
							onclick={toggleAudio}
						>
							{#if audioMuted}
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z"
									/>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2"
									/>
								</svg>
							{:else}
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"
									/>
								</svg>
							{/if}
						</button>

						<button
							type="button"
							class="flex h-9 w-9 items-center justify-center rounded-full text-white transition-colors {videoMuted
								? 'bg-white/30'
								: 'bg-white/10 hover:bg-white/20'}"
							title={videoMuted
								? $i18nText('context.cffdf61d7771760e')
								: $i18nText('context.b20bf347702d3efe')}
							onclick={toggleVideo}
						>
							{#if videoMuted}
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M12 12l-6-6m6 6l6-6m-6 6l-6 6m6-6l6 6"
									/>
								</svg>
							{:else}
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"
									/>
								</svg>
							{/if}
						</button>

						<button
							type="button"
							class="flex h-9 w-9 items-center justify-center rounded-full text-white transition-colors bg-white/10 hover:bg-white/20"
							title={expanded
								? $i18nText('context.7baa3549f7e68a76')
								: $i18nText('context.a5094336d923fc9d')}
							onclick={toggleExpand}
						>
							{#if expanded}
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M9 9L4 4m0 0v4m0-4h4m6 6l5 5m0 0v-4m0 4h-4M9 15l-5 5m0 0v-4m0 4h4m6-6l5-5m0 0v4m0-4h-4"
									/>
								</svg>
							{:else}
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5"
									/>
								</svg>
							{/if}
						</button>

						{#if call.roomType === 'channel' && call.threadMessageId && expanded}
							<button
								type="button"
								class="flex h-9 w-9 items-center justify-center rounded-full text-white transition-colors {chatOpen
									? 'bg-white/30'
									: 'bg-white/10 hover:bg-white/20'}"
								title={chatOpen
									? $i18nText('context.97dd838cb2db0d2a')
									: $i18nText('context.1fb8fce82ffe4bc3')}
								onclick={() => {
									chatOpen = !chatOpen;
								}}
							>
								<svg
									class="h-4 w-4"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
									/>
								</svg>
							</button>
						{/if}

						<button
							type="button"
							class="flex h-9 w-9 items-center justify-center rounded-full bg-red-600 text-white transition-colors hover:bg-red-700"
							title={$i18nText('web.routes.chat.CallView.svelte.495171a3ec')}
							onclick={handleHangUp}
						>
							<svg class="h-4 w-4" fill="currentColor" viewBox="0 0 24 24">
								<path
									d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08a.956.956 0 01-.29-.7c0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28-.79-.74-1.69-1.36-2.67-1.85-.33-.16-.56-.5-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z"
								/>
							</svg>
						</button>
					</div>
				</div>

				{#if chatOpen && expanded && call.roomType === 'channel' && call.threadMessageId}
					<CallChatPanel threadMessageId={call.threadMessageId} channelId={call.channelId} />
				{/if}
			</div>
		{/if}
	</div>
{/if}
