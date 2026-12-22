// "Share a tab": sends a tab or window straight from one browser to the others
// (WebRTC). The video never passes through the server, and it is encrypted.

const CONFIG = (ice) => ({ iceServers: ice.servers, iceTransportPolicy: ice.relayOnly ? 'relay' : 'all' });

export const canShare = () => !!navigator.mediaDevices?.getDisplayMedia;

/** The side that shares. `signal(to, data)` delivers a private message. */
export class Sharer {
  constructor(stream, ice, signal, onEnd) {
    Object.assign(this, { stream, ice, signal, peers: new Map() });
    stream.getVideoTracks()[0]?.addEventListener('ended', onEnd);
    for (const t of stream.getVideoTracks()) t.contentHint = 'motion';
  }

  static ask() {
    return navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 60 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      selfBrowserSurface: 'exclude', systemAudio: 'include', surfaceSwitching: 'include',
    });
  }

  async add(id) {
    this.remove(id);
    const pc = new RTCPeerConnection(CONFIG(this.ice));
    const peer = { pc, queue: [] };
    this.peers.set(id, peer);
    for (const t of this.stream.getTracks()) {
      const s = pc.addTrack(t, this.stream);
      if (t.kind === 'video') {
        const p = s.getParameters();
        if (p.encodings?.[0]) { p.encodings[0].maxBitrate = 5_000_000; s.setParameters(p).catch(() => {}); }
      }
    }
    pc.onicecandidate = (e) => { if (e.candidate) this.signal(id, { ice: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' && this.peers.get(id) === peer) this.add(id); };
    await pc.setLocalDescription();
    this.signal(id, { sdp: pc.localDescription.toJSON() });
  }

  async hear(id, m) {
    const peer = this.peers.get(id);
    if (m.want) return this.add(id);
    if (!peer) return undefined;
    if (m.sdp?.type === 'answer' && peer.pc.signalingState === 'have-local-offer') {
      await peer.pc.setRemoteDescription(m.sdp);
      for (const c of peer.queue.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {});
    } else if (m.ice) {
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(m.ice).catch(() => {});
      else peer.queue.push(m.ice);
    }
    return undefined;
  }

  remove(id) { this.peers.get(id)?.pc.close(); this.peers.delete(id); }

  stop() {
    for (const id of [...this.peers.keys()]) this.remove(id);
    for (const t of this.stream.getTracks()) t.stop();
  }
}

/** The side that watches. Looks like any other player to the rest of the app. */
export class Viewer {
  constructor(mount, { from, ice, signal, local, on }) {
    Object.assign(this, { from, ice, signal, on, queue: [], src: { live: 'share' }, ready: true, paused: false });
    const v = (this.el = document.createElement('video'));
    v.playsInline = true;
    v.autoplay = true;
    mount.append(v);
    if (local) { v.srcObject = local; v.muted = true; this.local = true; v.play().catch(() => {}); } else signal(from, { want: true });
  }
  async hear(m) {
    if (this.local) return;
    if (m.sdp?.type === 'offer') {
      this.pc?.close();
      this.queue = [];
      const pc = (this.pc = new RTCPeerConnection(CONFIG(this.ice)));
      pc.ontrack = (e) => {
        if (this.el.srcObject !== e.streams[0]) this.el.srcObject = e.streams[0];
        this.play();
        this.on.live?.();
      };
      pc.onicecandidate = (e) => { if (e.candidate) this.signal(this.from, { ice: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => { if (pc === this.pc && pc.connectionState === 'failed') this.on.trouble?.(); };
      await pc.setRemoteDescription(m.sdp);
      await pc.setLocalDescription();
      this.signal(this.from, { sdp: pc.localDescription.toJSON() });
      for (const c of this.early?.splice(0) || []) await pc.addIceCandidate(c).catch(() => {});
    } else if (m.ice) {
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(m.ice).catch(() => {});
      else (this.early ||= []).push(m.ice);
    }
  }
  play() { return this.el.play().catch(() => this.on.blocked?.()); }
  pause() {} seek() {}
  volume(v, muted) { if (!this.local) { this.el.volume = v; this.el.muted = muted; } }
  state() { return { paused: false, time: 0, duration: 0, buffering: false, ended: false }; }
  destroy() { this.pc?.close(); this.el.srcObject = null; this.el.remove(); }
}
