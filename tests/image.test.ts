/**
 * Tests for the photo-to-tasks helpers: JSON-array parsing (the vision
 * model's contract) — anything malformed yields [] so the UI can say
 * "no tasks found" instead of crashing. compressImage/extractTasks
 * need browser APIs (canvas/fetch), exercised via the browser.
 */
import { describe, expect, it } from 'vitest';
import { parseTaskList } from '../src/llm/image';

describe('parseTaskList', () => {
  it('parses a plain JSON array of strings', () => {
    expect(parseTaskList('["water the plants", "fix the bike"]')).toEqual([
      'water the plants',
      'fix the bike',
    ]);
  });

  it('parses an array embedded in prose or fences', () => {
    expect(parseTaskList('Here are the tasks: ["a","b"] hope that helps')).toEqual([
      'a',
      'b',
    ]);
    expect(parseTaskList('```json\n["a"]\n```')).toEqual(['a']);
  });

  it('trims entries, drops empties, caps at 10', () => {
    const eleven = JSON.stringify(Array.from({ length: 11 }, (_, i) => `task ${i} `));
    expect(parseTaskList(eleven)).toHaveLength(10);
    expect(parseTaskList('["", "  ", "real"]')).toEqual(['real']);
  });

  it('returns [] for malformed output', () => {
    expect(parseTaskList('no tasks here')).toEqual([]);
    expect(parseTaskList('{"tasks":["a"]}')).toEqual([]);
    expect(parseTaskList('["a", 42, null]')).toEqual(['a']);
  });
});
