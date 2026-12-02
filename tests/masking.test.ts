import { describe, expect, it } from 'vitest';
import {
  buildOutboundPayload,
  maskText,
  restoreMasked,
  type MaskEntry,
} from '../src/privacy/masking';

describe('maskText', () => {
  it('masks medication names with stable placeholders', () => {
    const result = maskText('Take my Adderall then finish the slides');
    expect(result.maskedText).not.toContain('Adderall');
    expect(result.maskedText).toContain('[MED1]');
    expect(result.entries[0]?.category).toBe('medication');
    expect(result.entries[0]?.original).toBe('Adderall');
  });

  it('masks the same medication consistently and counts occurrences', () => {
    const result = maskText('adderall in the morning, then Adderall again later');
    const med = result.entries.find((e) => e.category === 'medication');
    expect(med).toBeDefined();
    expect(med?.occurrences).toBe(2);
    expect((result.maskedText.match(/\[MED1\]/g) ?? []).length).toBe(2);
  });

  it('masks place names after location prepositions', () => {
    const result = maskText('Return books to Fisher Library before noon');
    expect(result.maskedText).not.toContain('Fisher');
    expect(result.maskedText).toContain('[LOC1]');
    expect(result.entries.find((e) => e.category === 'place')?.original).toBe(
      'Fisher Library',
    );
  });

  it('does not mask sentence-initial capitalized words that are not names', () => {
    const result = maskText('Monday I will email the draft');
    expect(result.maskedText).toContain('Monday');
    expect(result.maskedText).toContain('I will');
  });

  it('does not mask sentence-initial imperative verbs (3.3)', () => {
    // "Read/Write/Ask" at sentence start must survive un-masked.
    expect(maskText('Read about the results and note them').maskedText).toContain('Read');
    expect(maskText('Write to the tutor before Friday').maskedText).toContain('Write');
    expect(maskText('Ask if the deadline can move').maskedText).toContain('Ask');
    expect(maskText('Email Sarah about the draft. Write to her again Friday').maskedText).toContain(
      'Write to her',
    );
  });

  it('still masks real person names mid-sentence', () => {
    const result = maskText('Email Sarah about the draft before noon');
    expect(result.maskedText).not.toContain('Sarah');
    const person = result.entries.find((e) => e.category === 'person');
    expect(person?.original).toBe('Sarah');
  });

  it('keeps brand/app names like Zoom and Notion unmasked', () => {
    const result = maskText('Join the Zoom call and update the Notion page');
    expect(result.maskedText).toContain('Zoom');
    expect(result.maskedText).toContain('Notion');
  });

  it('exercises the allowlist on person-pattern matches (Zoom follows the person regex shape)', () => {
    // "tell Zoom about" matches the person pattern (capitalized token +
    // "about"), so only the NON_NAME_CAPITALIZED allowlist keeps Zoom alive.
    const result = maskText('tell Zoom about the meeting and tell Sarah about it');
    expect(result.maskedText).toContain('Zoom');
    expect(result.maskedText).not.toContain('Sarah');
    const people = result.entries.filter((e) => e.category === 'person');
    expect(people.map((p) => p.original)).toEqual(['Sarah']);
  });
});

describe('restoreMasked', () => {
  it('restores placeholders in LLM output back to the original text', () => {
    const { maskedText, entries } = maskText(
      'Email Sarah about the Adderall refill before going to Maple Clinic',
    );
    // Simulate: model echoes placeholders from the masked input.
    const echoed = maskedText.replace('Email', 'First step: open your email app and draft a message about');
    const restored = restoreMasked(echoed, entries);
    expect(restored).toContain('Sarah');
    expect(restored).toContain('Adderall');
    expect(restored).not.toMatch(/\[(?:P|MED|LOC)\d+\]/);
  });

  it('restores multi-digit ids before single-digit ids ([MED10] before [MED1])', () => {
    const entries: MaskEntry[] = [
      { id: 'MED1', category: 'medication', original: 'Ritalin', occurrences: 1 },
      { id: 'MED10', category: 'medication', original: 'Vyvanse', occurrences: 1 },
    ];
    expect(restoreMasked('Take [MED10] and [MED1]', entries)).toBe(
      'Take Vyvanse and Ritalin',
    );
  });
});

describe('buildOutboundPayload', () => {
  it('shows the exact masked payload with a masking report', () => {
    const payload = buildOutboundPayload({
      taskText: 'Ask Dr Patel to refill my Concerta before class',
      energyLevel: 'low',
      profile: {
        timeEstimationMultiplier: 1.45,
        stallThreshold: 2,
        topLowEnergyBlocker: 'too_big',
        bestTimeOfDay: 20,
      },
    });
    expect(payload.route).toBe('/api/breakdown');
    expect(payload.body.taskText).not.toContain('Patel');
    expect(payload.body.taskText).not.toContain('Concerta');
    expect(payload.body.energyLevel).toBe('low');
    expect(payload.body.profile.timeEstimationMultiplier).toBe(1.45);
    expect(payload.masking.applied).toBe(true);
    const medCount = payload.masking.categories.find((c) => c.category === 'medication')?.count;
    expect(medCount).toBeGreaterThan(0);
    expect(payload.masking.note).toContain('Best-effort');
  });

  it('includes no account or session identifiers', () => {
    const payload = buildOutboundPayload({
      taskText: 'Clean desk',
      energyLevel: 'medium',
      profile: {
        timeEstimationMultiplier: 1,
        stallThreshold: 3,
        topLowEnergyBlocker: null,
        bestTimeOfDay: null,
      },
    });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toMatch(/user[_-]?id|account|session[_-]?id|token/i);
  });
});
