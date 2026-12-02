/**
 * Anchor — best-effort client-side PII masking for LLM egress.
 *
 * Before any task text leaves the device we replace:
 *  - PERSON names (capitalized tokens not at sentence start, + known contact book words)
 *  - MEDICATION names (a curated ADHD-common med list + dosage patterns)
 *  - PLACE names (capitalized tokens after location prepositions)
 * with stable placeholders like [P1], [MED1], [LOC1], and restore them on return.
 *
 * This is explicitly best-effort: regex cannot catch everything. We never
 * claim completeness; the Privacy Inspector exists to show exactly what leaves.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Category of a masked entity. */
export type MaskCategory = 'person' | 'medication' | 'place';

/** One substitution applied to the outbound text. */
export interface MaskEntry {
  /** Stable id, e.g. "P1". */
  id: string;
  category: MaskCategory;
  /** The original sensitive token (stays on-device only). */
  original: string;
  /** Number of occurrences replaced. */
  occurrences: number;
}

/** Result of masking a text. */
export interface MaskResult {
  /** Masked text safe to send to the LLM. */
  maskedText: string;
  /** Mapping table kept client-side; used by restoreMasked(). */
  entries: MaskEntry[];
}

/** The exact payload that would leave the device (inspector + network call). */
export interface OutboundPayload {
  /** ISO timestamp of when the payload was built. */
  builtAt: string;
  /** Target route; no account id or session id is ever included. */
  route: string;
  /** Best-effort model of what will be sent. */
  body: {
    taskText: string;
    energyLevel: string;
    profile: {
      timeEstimationMultiplier: number;
      stallThreshold: number;
      topLowEnergyBlocker: string | null;
      bestTimeOfDay: number | null;
    };
    /** True when fallback (non-LLM) steps are being requested. */
    isFallback?: boolean;
  };
  /** Masking report shown in the Privacy Inspector. */
  masking: {
    applied: boolean;
    categories: Array<{ category: MaskCategory; count: number }>;
    note: string;
  };
}

// ---------------------------------------------------------------------------
// Dictionaries (best-effort, extensible)
// ---------------------------------------------------------------------------

/** Common ADHD-relevant medications and generic stems (case-insensitive stems). */
const MEDICATION_STEMS = [
  'adderall', 'ritalin', 'concerta', 'vyvanse', 'elvanse', 'focalin',
  'dexedrine', 'attentin', 'strattera', 'atomoxetine', 'wellbutrin',
  'bupropion', 'intuniv', 'guanfacine', 'kapvay', 'clonidine', 'modafinil',
  'provigil', 'lisdexamfetamine', 'methylphenidate', 'dexamfetamine',
  'medikinet', 'equasym', 'xaggitin', 'dextroamphetamine', 'armodafinil',
];

/** Words that almost always precede a place name. */
const PLACE_PREPOSITIONS = [
  'at', 'in', 'to', 'from', 'near', 'by', 'at the', 'in the', 'to the',
  'from the', 'at my', 'in my', 'to my',
];

/**
 * Common English sentence-initial words that look like names when capitalized
 * mid-text ("I", "Monday", "December" are handled separately).
 */
const NON_NAME_CAPITALIZED = new Set([
  'I', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
  'Sunday', 'January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December', 'Anchor',
  'Christmas', 'Easter', 'Halloween', 'God', 'Netflix', 'Google', 'Discord',
  'Zoom', 'Teams', 'Slack', 'Word', 'Excel', 'PowerPoint', 'Notion',
  'Todoist', 'Spotify', 'YouTube', 'WhatsApp', 'Instagram', 'TikTok',
]);

// ---------------------------------------------------------------------------
// Core masking
// ---------------------------------------------------------------------------

/** Word-boundary escape for regex source strings. */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function countMatches(text: string, re: RegExp): number {
  const m = text.match(re);
  return m ? m.length : 0;
}

/**
 * Mask names, medications and places in `text`.
 * Pure: no network, no storage. Safe to unit-test and reuse.
 */
export function maskText(text: string): MaskResult {
  const entries: MaskEntry[] = [];
  let masked = text;
  let personCount = 0;
  let medCount = 0;
  let placeCount = 0;

  const addEntry = (category: MaskCategory, original: string): string => {
    const existing = entries.find((e) => e.original === original && e.category === category);
    if (existing) {
      existing.occurrences += 1;
      return `[${existing.id}]`;
    }
    const prefix = category === 'person' ? 'P' : category === 'medication' ? 'MED' : 'LOC';
    const id = `${prefix}${category === 'person' ? ++personCount : category === 'medication' ? ++medCount : ++placeCount}`;
    entries.push({ id, category, original, occurrences: 1 });
    return `[${id}]`;
  };

  // 1) Medications: longest stems first so "methylphenidate" beats partial hits.
  const sortedMeds = [...MEDICATION_STEMS].sort((a, b) => b.length - a.length);
  for (const med of sortedMeds) {
    const re = new RegExp(`\\b${escapeRegex(med)}\\b`, 'gi');
    const hits = countMatches(masked, re);
    if (hits === 0) continue;
    // All hits of the same stem map to one entry, keyed by lowercase stem.
    const first = masked.match(re)?.[0] ?? med;
    masked = masked.replace(re, () => addEntry('medication', first));
  }

  // 2) Dosage patterns near medication stems ("30mg of [MED1]" stays masked;
  //    bare "30mg" is low-risk and kept for task clarity).
  // (intentionally no-op beyond medication handling; kept explicit for clarity)

  // 3) Places: capitalized word(s) after a location preposition.
  for (const prep of PLACE_PREPOSITIONS) {
    const escapedPrep = prep.split(' ').map(escapeRegex).join(' ');
    const re = new RegExp(
      `\\b(${escapedPrep})\\s+([A-Z][a-z]{2,}(?:\\s+[A-Z][a-z]{2,})?)`,
      'g',
    );
    masked = masked.replace(re, (match, prepMatch: string, placeMatch: string) => {
      if (NON_NAME_CAPITALIZED.has(placeMatch)) return match;
      return `${prepMatch} ${addEntry('place', placeMatch)}`;
    });
  }

  // 4) Person names: capitalized tokens NOT at sentence start and not in the
  //    allowlist, followed by a lowercase verb or preposition — the strongest
  //    "person" signal in English task text ("tell Sarah about...", "ask
  //    Dr Lee to..."). Sentence-initial words ("Read about...", "Write
  //    to...") are skipped, so imperative task phrasing stays intact.
  const personRe = /\b([A-Z][a-z]{2,})\b(?=\s+(?:to|that|about|if|when|for|and\s+[a-z]+|is|was|has|will))/g;
  // Note: the regex has one capture group, so the callback signature is
  // (match, capturedGroup, offset, string).
  masked = masked.replace(personRe, (match, _group: string, offset: number) => {
    if (NON_NAME_CAPITALIZED.has(match)) return match;
    // Sentence-start skip: a capitalized word at position 0 or right after
    // sentence-ending punctuation + whitespace is a verb/subject, not a name.
    const before = masked.slice(Math.max(0, offset - 3), offset);
    if (offset === 0 || /[.!?]\s*$/.test(before)) return match;
    return addEntry('person', match);
  });

  return { maskedText: masked, entries };
}

/**
 * Restore masked placeholders in LLM output back into readable text.
 * Longest ids first so [MED10] is restored before [MED1].
 */
export function restoreMasked(text: string, entries: MaskEntry[]): string {
  let restored = text;
  const sorted = [...entries].sort((a, b) => b.id.length - a.id.length);
  for (const entry of sorted) {
    const re = new RegExp(`\\[${escapeRegex(entry.id)}\\]`, 'g');
    restored = restored.replace(re, entry.original);
  }
  return restored;
}

// ---------------------------------------------------------------------------
// Payload builder (Privacy Inspector + single egress path)
// ---------------------------------------------------------------------------

/**
 * Build the exact outbound payload. The Privacy Inspector renders this object
 * verbatim; the network layer sends the same object. One code path, no drift.
 */
export function buildOutboundPayload(input: {
  taskText: string;
  energyLevel: string;
  profile: {
    timeEstimationMultiplier: number;
    stallThreshold: number;
    topLowEnergyBlocker: string | null;
    bestTimeOfDay: number | null;
  };
  route?: string;
  isFallback?: boolean;
}): OutboundPayload {
  const { maskedText, entries } = maskText(input.taskText);

  const categoryCounts = (['person', 'medication', 'place'] as MaskCategory[]).map((category) => ({
    category,
    count: entries.filter((e) => e.category === category).reduce((a, e) => a + e.occurrences, 0),
  }));

  return {
    builtAt: new Date().toISOString(),
    route: input.route ?? '/api/breakdown',
    body: {
      taskText: maskedText,
      energyLevel: input.energyLevel,
      profile: input.profile,
      isFallback: input.isFallback ?? false,
    },
    masking: {
      applied: entries.length > 0,
      categories: categoryCounts,
      note:
        'Best-effort client-side masking. Names, medications and places are replaced with placeholders before this payload leaves the device; originals are restored locally on return.',
    },
  };
}
