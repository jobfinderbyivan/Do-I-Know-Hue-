/**
 * Tiny synthesized tones with the Web Audio API (docs/DECISIONS.md section 10): no audio files, off by default.
 * The audio context is created on the first tone, which is always inside a tap or key press (a user gesture),
 * so browsers allow it to start.
 */

type Ctx = AudioContext;

let ctx: Ctx | null = null;

function context(): Ctx | null {
  if (ctx) return ctx;
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    ctx = null;
  }
  return ctx;
}

function tone(c: Ctx, freq: number, start: number, length: number, type: OscillatorType, peak: number): void {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  // A short attack and an exponential release avoid clicks.
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(c.destination);
  osc.start(start);
  osc.stop(start + length + 0.02);
}

/** Correct: two rising soft notes. Wrong: one low, short note. Quiet on purpose (peak gain 0.05). */
export function playFeedbackTone(correct: boolean): void {
  const c = context();
  if (!c) return;
  if (c.state === 'suspended') void c.resume().catch(() => undefined);
  const t = c.currentTime;
  if (correct) {
    tone(c, 659.25, t, 0.11, 'sine', 0.05);
    tone(c, 880, t + 0.08, 0.16, 'sine', 0.05);
  } else {
    tone(c, 196, t, 0.22, 'triangle', 0.05);
  }
}
