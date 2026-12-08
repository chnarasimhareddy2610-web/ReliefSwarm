import { useSyncExternalStore } from 'react';

/**
 * Field radio: spoken dispatch alerts with the browser's own speech engine
 * (Web Speech API, no key, nothing leaves the device). Off until the operator
 * switches it on, since audio must never surprise anyone.
 */
let enabled = false;
const listeners = new Set<() => void>();

export const radioSupported = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';

export const radio = {
  get: () => enabled,
  set(on: boolean) {
    enabled = on && radioSupported();
    if (!enabled && radioSupported()) window.speechSynthesis.cancel();
    listeners.forEach((l) => l());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useRadioEnabled(): boolean {
  return useSyncExternalStore(radio.subscribe, radio.get, radio.get);
}

let audio: AudioContext | null = null;

/** Two short squelch tones, like a handset keying up. */
function beep() {
  try {
    audio ??= new AudioContext();
    const t0 = audio.currentTime;
    [880, 1320].forEach((freq, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = 'square';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.06, t0 + i * 0.12 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.12 + 0.1);
      osc.connect(gain).connect(audio!.destination);
      osc.start(t0 + i * 0.12);
      osc.stop(t0 + i * 0.12 + 0.11);
    });
  } catch {
    /* no audio device: speech alone is fine */
  }
}

/** Speaks one dispatch line. Urgent lines interrupt whatever is being said. */
export function say(text: string, urgent = false) {
  if (!enabled || !radioSupported()) return;
  if (urgent) window.speechSynthesis.cancel();
  beep();
  const line = new SpeechSynthesisUtterance(text);
  line.rate = 1.05;
  line.pitch = 0.9;
  window.setTimeout(() => window.speechSynthesis.speak(line), 260);
}
