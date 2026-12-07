/**
 * Tests for the speech wrapper's pure parts: recognition-event folding
 * (final + interim transcript assembly), error labels, and the
 * unsupported-browser guard. The Web Speech API itself is only exercised
 * in a real browser.
 */
import { describe, expect, it } from 'vitest';
import {
  ERROR_LABELS,
  foldResultEvent,
  isSpeechSupported,
} from '../src/voice/speech';

/** Build a recognition result event from final/interim segments. */
function event(segments: Array<{ text: string; isFinal: boolean }>) {
  const results = segments.map((s) => ({
    0: { transcript: s.text },
    length: 1,
    isFinal: s.isFinal,
  }));
  return {
    resultIndex: 0,
    results: results as unknown as ReadonlyArray<
      ReadonlyArray<{ transcript: string }> & { isFinal: boolean }
    >,
  };
}

describe('foldResultEvent', () => {
  it('accumulates final segments and reports interim separately', () => {
    let state = foldResultEvent('', event([{ text: 'write the ', isFinal: true }]));
    expect(state.finalText).toBe('write the ');
    expect(state.interim).toBe('');

    state = foldResultEvent(state.finalText, event([{ text: 'abstract', isFinal: false }]));
    expect(state.finalText).toBe('write the ');
    expect(state.interim).toBe('abstract');
  });

  it('mixes final and interim segments in one event', () => {
    const state = foldResultEvent(
      '',
      event([
        { text: 'email ', isFinal: true },
        { text: 'the prof', isFinal: false },
      ]),
    );
    expect(state.finalText).toBe('email ');
    expect(state.interim).toBe('the prof');
  });

  it('later final segments append to earlier ones', () => {
    let state = foldResultEvent('', event([{ text: 'clean ', isFinal: true }]));
    state = foldResultEvent(state.finalText, event([{ text: 'the kitchen', isFinal: true }]));
    expect(state.finalText).toBe('clean the kitchen');
    expect(state.interim).toBe('');
  });

  it('handles empty transcript segments without noise', () => {
    const state = foldResultEvent('', event([{ text: '', isFinal: false }]));
    expect(state.finalText).toBe('');
    expect(state.interim).toBe('');
  });
});

describe('speech error labels', () => {
  it('maps browser error codes to human-readable labels', () => {
    expect(ERROR_LABELS['not-allowed']).toContain('permission');
    expect(ERROR_LABELS['no-speech']).toContain("Didn't catch");
    expect(ERROR_LABELS['network']).toContain('network');
  });

  it('treats manual stop (aborted) as a non-error', () => {
    expect(ERROR_LABELS['aborted']).toBe('');
  });

  it('labels unknown codes generically at the call site', () => {
    // The wrapper falls back to `Speech error: <code>`; the label map
    // itself must not contain a catch-all that would mask it.
    expect(ERROR_LABELS['something-new']).toBeUndefined();
  });
});

describe('isSpeechSupported', () => {
  it('reports a boolean; jsdom exposes no vendor prefix so false', () => {
    expect(isSpeechSupported()).toBe(false);
  });
});

describe('attachment file helpers', () => {
  it('isImageFile accepts MIME images and extension fallbacks', async () => {
    const { isImageFile } = await import('../src/llm/image');
    expect(isImageFile(new File(['x'], 'a.png', { type: 'image/png' }))).toBe(true);
    expect(isImageFile(new File(['x'], 'b.jpg', { type: 'application/octet-stream' }))).toBe(true);
    expect(isImageFile(new File(['x'], 'c.pdf', { type: 'application/pdf' }))).toBe(false);
  });

  it('taskFromFile turns a filename into a clean one-line task', async () => {
    const { taskFromFile } = await import('../src/llm/image');
    const t = taskFromFile(new File(['x'], 'bio-assignment_ FINAL.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
    expect(t).toContain('bio assignment final');
    expect(t).toContain('.docx');
    expect(t).toMatch(/\d+ KB/);
  });
});
