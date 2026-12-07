/**
 * Anchor — browser speech recognition wrapper for the chat input.
 *
 * Uses the Web Speech API (SpeechRecognition, webkitSpeechRecognition in
 * Chrome) with live interim results so the user sees transcription as
 * they speak. Transcription is browser-side only — no audio is recorded,
 * stored, or sent anywhere by this app.
 *
 * Unsupported browsers (e.g. Firefox) get `isSpeechSupported() === false`
 * and the mic button never renders.
 */

/** Type-only window augmentation for the prefixed vendor API. */
declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructorLike;
    webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
  }
}

interface SpeechRecognitionConstructorLike {
  new (): SpeechRecognitionLike;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

interface SpeechResultEventLike {
  resultIndex: number;
  results: ReadonlyArray<ReadonlyArray<{ transcript: string }> & { isFinal: boolean }>;
}

/**
 * True when the browser exposes a SpeechRecognition API.
 * Checked once at module load; the vendor prefix is the common case.
 */
export function isSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.SpeechRecognition !== undefined || window.webkitSpeechRecognition !== undefined)
  );
}

export interface SpeechListener {
  /** Live transcription: final segments + the current interim segment. */
  onTranscript: (text: string) => void;
  /** Recognition stopped (end, error, or manual stop). */
  onEnd: () => void;
  /** Fatal recognition error (network, permission, no speech detected). */
  onError: (message: string) => void;
}

/** Human-readable labels for the browser's error codes. */
export const ERROR_LABELS: Record<string, string> = {
  'not-allowed': 'Microphone permission was denied.',
  'service-not-allowed': 'Speech service is not allowed in this browser.',
  'no-speech': "Didn't catch that — try again.",
  network: 'Speech service is unreachable (network).',
  aborted: '',
};

/**
 * Fold one recognition result event into the running final text,
 * returning the finalized portion and the current interim segment.
 * Pure: the caller (SpeechInput) owns the accumulated state.
 */
export function foldResultEvent(
  finalText: string,
  event: SpeechResultEventLike,
): { finalText: string; interim: string } {
  let interim = '';
  let finals = finalText;
  for (let i = event.resultIndex; i < event.results.length; i++) {
    const result = event.results[i];
    if (result === undefined) continue;
    const segment = result[0]?.transcript ?? '';
    if (result.isFinal) {
      finals += segment;
    } else {
      interim += segment;
    }
  }
  return { finalText: finals, interim };
}

export class SpeechInput {
  private recognition: SpeechRecognitionLike | null = null;
  private listener: SpeechListener | null = null;
  /** Finalized segments from the current utterance. */
  private finalText = '';

  /** Start listening. No-op when already running or unsupported. */
  start(listener: SpeechListener): void {
    if (this.recognition !== null || !isSpeechSupported()) return;
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) return;
    const rec = new Ctor();
    this.listener = listener;
    this.finalText = '';
    // Match the app's UI language; interim results power the live preview.
    rec.lang = navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      const { finalText, interim } = foldResultEvent(this.finalText, event);
      this.finalText = finalText;
      const text = `${finalText} ${interim}`.trim();
      if (text.length > 0) this.listener?.onTranscript(text);
    };
    rec.onerror = (event) => {
      const message = ERROR_LABELS[event.error] ?? `Speech error: ${event.error}`;
      // 'aborted' fires on manual stop — not an error worth surfacing.
      if (message && this.listener) this.listener.onError(message);
    };
    rec.onend = () => {
      this.recognition = null;
      this.listener?.onEnd();
    };
    this.recognition = rec;
    try {
      rec.start();
    } catch {
      // start() throws when called mid-shutdown; treat as a clean stop.
      this.recognition = null;
      this.listener?.onEnd();
    }
  }

  /** Stop listening and let onEnd fire with the final text state. */
  stop(): void {
    this.recognition?.abort();
  }

  /** True while recognition is running. */
  get active(): boolean {
    return this.recognition !== null;
  }

  /** Final transcript collected during the last session. */
  get transcript(): string {
    return this.finalText.trim();
  }
}
