/**
 * Tests for the intent classifier: parse validation and the offline
 * heuristic. The LLM path itself is exercised via the proxy in
 * tests/proxy.test.ts patterns; here we pin the contract that any
 * malformed output falls back cleanly.
 */
import { describe, expect, it } from 'vitest';
import { heuristicClassify, parseClassification } from '../src/llm/classify';

const PROJECTS = ['Biology', 'Work'];

describe('parseClassification', () => {
  it('parses a single task', () => {
    const raw = '{"intent":"single","task":"write abstract","project":null}';
    expect(parseClassification(raw, PROJECTS)).toEqual({
      intent: 'single',
      tasks: ['write abstract'],
      project: null,
    });
  });

  it('parses a task with a project, canonicalizing the name', () => {
    const raw = '{"intent":"single","task":"write abstract","project":"biology"}';
    expect(parseClassification(raw, PROJECTS)).toEqual({
      intent: 'single',
      tasks: ['write abstract'],
      project: 'Biology',
    });
  });

  it('rejects a project not in the known list (no invention)', () => {
    const raw = '{"intent":"single","task":"x","project":"Made Up"}';
    expect(parseClassification(raw, PROJECTS)?.project).toBeNull();
  });

  it('parses multiple tasks', () => {
    const raw = '{"intent":"multi","tasks":["write abstract","do laundry"],"project":null}';
    expect(parseClassification(raw, PROJECTS)).toEqual({
      intent: 'multi',
      tasks: ['write abstract', 'do laundry'],
      project: null,
    });
  });

  it('returns null on malformed JSON, prose, or fence-wrapped garbage', () => {
    expect(parseClassification('not json', PROJECTS)).toBeNull();
    expect(parseClassification('```json\n{"intent":"single"', PROJECTS)).toBeNull();
    expect(parseClassification('{"intent":"weird"}', PROJECTS)).toBeNull();
    expect(
      parseClassification('{"intent":"multi","tasks":["only one"]}', PROJECTS),
    ).toBeNull();
    expect(parseClassification('{"intent":"single","task":""}', PROJECTS)).toBeNull();
  });
});

describe('heuristicClassify', () => {
  it('detects a "Project: task" prefix', () => {
    expect(heuristicClassify('Biology: write abstract', PROJECTS)).toEqual({
      intent: 'single',
      tasks: ['write abstract'],
      project: 'Biology',
    });
  });

  it('detects an "add to Project: task" prefix case-insensitively', () => {
    expect(heuristicClassify('add to biology: write abstract', PROJECTS)).toEqual({
      intent: 'single',
      tasks: ['write abstract'],
      project: 'Biology',
    });
  });

  it('splits "a and b" into two tasks', () => {
    expect(heuristicClassify('write abstract and do laundry', PROJECTS)).toEqual({
      intent: 'multi',
      tasks: ['write abstract', 'do laundry'],
      project: null,
    });
  });

  it('keeps a plain message as a single task (the safe fallback)', () => {
    expect(heuristicClassify('write the abstract', PROJECTS)).toEqual({
      intent: 'single',
      tasks: ['write the abstract'],
      project: null,
    });
  });

  it('does not split when a project prefix already matched', () => {
    const r = heuristicClassify('Work: revise slides and email prof', PROJECTS);
    expect(r.intent).toBe('single');
    expect(r.project).toBe('Work');
  });
});
