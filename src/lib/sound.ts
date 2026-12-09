// Synthesizes distinct, browser-compatible notification sounds using Web Audio API:
// - 'queue': Two-strike resonant service bell chime (New Chat / Customer enters queue)
// - 'message': Crisp upward crystal "bling" ping (Incoming customer message)
// - 'handoff': Warm ascending triad (Chat transferred to this admin)

let sharedCtx: AudioContext | null = null;
let audioUnlocked = false;
let unlockListenersInstalled = false;
let lastChimeAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx) {
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx
      .resume()
      .then(() => {
        if (sharedCtx?.state === 'running') audioUnlocked = true;
      })
      .catch(() => {});
  } else if (sharedCtx.state === 'running') {
    audioUnlocked = true;
  }
  return sharedCtx;
}

export function unlockBrowserAudio(): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') audioUnlocked = true;
        })
        .catch(() => {});
    }
    // Play a 1-sample silent buffer to satisfy mobile Safari / Chrome autoplay policy
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
    if (ctx.state === 'running') {
      audioUnlocked = true;
    }
  } catch {
    // ignore browser audio restriction errors
  }
  return audioUnlocked;
}

export function installBrowserAudioUnlock(): () => void {
  if (typeof window === 'undefined' || unlockListenersInstalled) {
    return () => {};
  }
  unlockListenersInstalled = true;

  const handleGesture = () => {
    unlockBrowserAudio();
    // Always detach listeners after first real user gesture (even while ctx.resume() is resolving asynchronously)
    cleanup();
  };

  const cleanup = () => {
    window.removeEventListener('pointerdown', handleGesture, true);
    window.removeEventListener('touchstart', handleGesture, true);
    window.removeEventListener('click', handleGesture, true);
    window.removeEventListener('keydown', handleGesture, true);
    unlockListenersInstalled = false;
  };

  window.addEventListener('pointerdown', handleGesture, { capture: true, passive: true });
  window.addEventListener('touchstart', handleGesture, { capture: true, passive: true });
  window.addEventListener('click', handleGesture, { capture: true, passive: true });
  window.addEventListener('keydown', handleGesture, { capture: true, passive: true });

  return cleanup;
}

export function isAudioUnlocked(): boolean {
  return audioUnlocked || sharedCtx?.state === 'running';
}

function scheduleTone(
  ctx: AudioContext,
  opts: {
    freq: number;
    startTime: number;
    duration: number;
    peakGain: number;
    type?: OscillatorType;
    attack?: number;
  }
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(opts.freq, opts.startTime);

  const attack = opts.attack ?? 0.012;
  gain.gain.setValueAtTime(0.0001, opts.startTime);
  gain.gain.exponentialRampToValueAtTime(opts.peakGain, opts.startTime + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, opts.startTime + opts.duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(opts.startTime);
  osc.stop(opts.startTime + opts.duration + 0.02);
}

export function playQueueChime(variant: 'queue' | 'handoff' | 'message' = 'queue'): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const trigger = () => {
    const now = ctx.currentTime + 0.01;

    if (variant === 'queue') {
      // Resonant double service-bell chime (distinct "กริ่ง!" for new customer chat)
      const strikes = [
        { offset: 0, base: 783.99 }, // G5
        { offset: 0.17, base: 1046.5 }, // C6
      ];
      for (const s of strikes) {
        const t = now + s.offset;
        // Fundamental bell body
        scheduleTone(ctx, { freq: s.base, startTime: t, duration: 0.52, peakGain: 0.16, type: 'sine', attack: 0.006 });
        // Metallic bell harmonic (2x octave + subtle shimmer partial)
        scheduleTone(ctx, { freq: s.base * 2, startTime: t, duration: 0.34, peakGain: 0.055, type: 'triangle', attack: 0.005 });
        scheduleTone(ctx, { freq: s.base * 2.756, startTime: t, duration: 0.2, peakGain: 0.025, type: 'sine', attack: 0.004 });
      }
      return;
    }

    if (variant === 'message') {
      // Crisp bright upward crystal "บริ๊ง!" ping (distinct for incoming message)
      scheduleTone(ctx, { freq: 1318.51, startTime: now, duration: 0.16, peakGain: 0.12, type: 'sine', attack: 0.005 }); // E6
      scheduleTone(ctx, { freq: 1760.0, startTime: now + 0.055, duration: 0.24, peakGain: 0.13, type: 'sine', attack: 0.005 }); // A6
      scheduleTone(ctx, { freq: 2637.02, startTime: now + 0.055, duration: 0.14, peakGain: 0.035, type: 'triangle', attack: 0.004 }); // sparkle overtone
      return;
    }

    // 'handoff': warm 3-note ascending triad (D5 -> A5 -> D6)
    const triad = [587.33, 880.0, 1174.66];
    triad.forEach((freq, idx) => {
      scheduleTone(ctx, {
        freq,
        startTime: now + idx * 0.1,
        duration: 0.34,
        peakGain: 0.11,
        type: 'sine',
        attack: 0.01,
      });
    });
  };

  // Throttle rapid back-to-back chimes (minimum 250ms spacing)
  const nowMs = Date.now();
  if (nowMs - lastChimeAt < 250) return;
  lastChimeAt = nowMs;

  // If suspended (e.g. first click on "ทดสอบเสียง"), resume first and then play once running
  if (ctx.state === 'suspended') {
    ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running') {
          audioUnlocked = true;
          trigger();
        }
      })
      .catch(() => {});
    return;
  }

  trigger();
}
