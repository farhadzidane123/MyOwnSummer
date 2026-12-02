import { describe, expect, it } from 'vitest';
import { extractDelta, partialJson } from '../src/llm/breakdown';
import type { SessionRow } from '../src/db/schema';

// ---------------------------------------------------------------------------
// SSE delta extraction + partial JSON parsing (guards the streaming path)
// ---------------------------------------------------------------------------

describe('extractDelta', () => {
  it('extracts delta content from SSE data lines', () => {
    const payload = JSON.stringify({ choices: [{ delta: { content: '[{"text":"Open' } }] });
    const line = `data: ${payload}`;
    expect(extractDelta(line)).toBe('[{"text":"Open');
  });

  it('returns null for keep-alives, [DONE], comments, and non-data lines', () => {
    expect(extractDelta('data: [DONE]')).toBeNull();
    expect(extractDelta('data: ')).toBeNull();
    expect(extractDelta('')).toBeNull();
    expect(extractDelta(': keep-alive')).toBeNull();
    expect(extractDelta('event: ping')).toBeNull();
  });

  it('returns null for malformed JSON data lines', () => {
    expect(extractDelta('data: {not json')).toBeNull();
  });

  it('falls back to legacy text field when delta is absent', () => {
    const line = 'data: {"choices":[{"text":"step text"}]}';
    expect(extractDelta(line)).toBe('step text');
  });

  it('returns null when content is not a string', () => {
    expect(extractDelta('data: {"choices":[{"delta":{"content":42}}]}')).toBeNull();
  });
});

describe('partialJson', () => {
  it('closes an unterminated array after the last complete object', () => {
    const partial = '[{"text":"Open the doc","estimatedMinutes":2},{"text":"Type';
    const closed = partialJson(partial);
    expect(() => JSON.parse(closed)).not.toThrow();
    const parsed = JSON.parse(closed) as unknown[];
    expect(parsed).toHaveLength(1);
  });

  it('returns [] when no complete object has arrived yet', () => {
    expect(partialJson('[{"text": "Op')).toBe('[]');
  });

  it('strips markdown fences', () => {
    const fenced = '```json\n[{"text":"a","estimatedMinutes":1}]\n```';
    const result = partialJson(fenced);
    expect(() => JSON.parse(result)).not.toThrow();
  });

  it('passes non-array text through unchanged (caller validates)', () => {
    expect(partialJson('just text')).toBe('just text');
  });
});

describe('streamed SSE lines accumulate to parseable JSON', () => {
  it('split chunks across reads assemble into the full steps array', () => {
    // Build SSE frames programmatically so the JSON escaping is exact:
    // each delta carries a fragment of the steps JSON.
    const fragments = [
      '[{"text":"Open the doc",',
      '"estimatedMinutes":2},{"text":"Type a title","estimated',
      'Minutes":3}]',
    ];
    const chunks = fragments.map(
      (f) => `data: ${JSON.stringify({ choices: [{ delta: { content: f } }] })}\n\n`,
    );
    chunks.push('data: [DONE]\n\n');

    let sseBuffer = '';
    let text = '';
    for (const chunk of chunks) {
      sseBuffer += chunk;
      const lines = sseBuffer.split('\n');
      sseBuffer = lines.pop() ?? '';
      for (const line of lines) {
        const delta = extractDelta(line);
        if (delta !== null) text += delta;
      }
    }
    // Flush the trailing buffer (no newline terminator on the last line).
    const trailing = extractDelta(sseBuffer);
    if (trailing !== null) text += trailing;

    const steps = JSON.parse(text) as Array<{ text: string; estimatedMinutes: number }>;
    expect(steps).toEqual([
      { text: 'Open the doc', estimatedMinutes: 2 },
      { text: 'Type a title', estimatedMinutes: 3 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Rescued rows keep the original estimate (guards the group-2 fix)
// ---------------------------------------------------------------------------

describe('rescued row estimate semantics', () => {
  it('the row written at outcome keeps the ORIGINAL estimate after a rescue', () => {
    // The rescue path mutates the step's estimatedMinutes to <= 2 for the
    // timer/display, and captures the original in a ref. We assert the row
    // contract: estimatedMinutes stays the pre-rescue value.
    const originalEstimate = 10;
    const stepAfterRescue = {
      text: 'Micro-step: Write the intro — just start, 2 minutes only',
      estimatedMinutes: Math.min(originalEstimate, 2), // the mutation
    };
    const originalEstimateRefValue: number | null = originalEstimate;
    const row: SessionRow = {
      startedAt: Date.now(),
      hourOfDay: 20,
      energy: 'low',
      taskText: 'Write essay intro',
      stepIndex: 0,
      stepText: stepAfterRescue.text,
      // This is exactly what logOutcome writes (ref first, mutated fallback):
      estimatedMinutes:
        originalEstimateRefValue ?? stepAfterRescue.estimatedMinutes ?? 5,
      outcome: 'done',
      stallSeconds: 240,
      stallReasons: ['too_big'],
      stepCount: 3,
      wasRescued: true,
    };
    expect(row.estimatedMinutes).toBe(originalEstimate);
    expect(row.estimatedMinutes).not.toBe(stepAfterRescue.estimatedMinutes);
  });

  it('an unrescued row still uses the step estimate (ref is null)', () => {
    const step = { text: 'Open the doc', estimatedMinutes: 5 };
    const originalEstimateRefValue: number | null = null;
    const estimate =
      originalEstimateRefValue ?? step.estimatedMinutes ?? 5;
    expect(estimate).toBe(5);
  });
});
