/**
 * Anchor — client-side image compression for the photo-to-tasks flow.
 *
 * Resizes to max ~1024px on the longest side and re-encodes as JPEG
 * quality ~0.8 via an offscreen canvas. Hard-rejects anything over
 * 4MB AFTER compression (Vercel request-body limit).
 *
 * The image stays in memory only — it is never written to IndexedDB.
 */

/** Target longest-side pixel cap. */
const MAX_DIMENSION = 1024;
/** JPEG re-encode quality. */
const JPEG_QUALITY = 0.8;
/** Post-compression hard cap (Vercel body limit). */
const MAX_BYTES = 4 * 1024 * 1024;

export interface CompressedImage {
  /** JPEG data URL (base64) ready for the vision model. */
  dataUrl: string;
  /** Byte size of the base64 payload (what the request will carry). */
  bytes: number;
}

/** Compress a picked image file; throws on oversize or decode failure. */
export async function compressImage(file: File): Promise<CompressedImage> {
  const bitmap = await loadBitmap(file);
  const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.drawImage(bitmap, 0, 0, w, h);
  if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close();

  const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  // Base64 inflates ~4/3; the request body carries the data URL string.
  const bytes = Math.ceil((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75);
  if (bytes > MAX_BYTES) {
    throw new Error(
      `compressed image is still too large (${(bytes / 1024 / 1024).toFixed(1)}MB); try a simpler photo`,
    );
  }
  return { dataUrl, bytes };
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      // fall through to <img> decoding
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // The bitmap is decoded; the blob URL is no longer needed.
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------------------
// Photo -> task list via /api/parse-image (vision model)
// ---------------------------------------------------------------------------

/** ms before we give up (vision calls are slower than text). */
const PARSE_TIMEOUT_MS = 30_000;

/** Send the compressed image; returns the model's raw text or null on any
 *  failure (caller shows a gentle error, nothing persists). */
export async function extractTasksFromImage(image: CompressedImage): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PARSE_TIMEOUT_MS);
  try {
    const res = await fetch('/api/parse-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: image.dataUrl }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { raw?: string };
    return data.raw ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse the model's "JSON array of strings" into task strings; [] on any
 *  malformed output (the chips UI then says nothing was found). */
export function parseTaskList(raw: string): string[] {
  const stripped = raw.trim().replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
  // The array must be the top-level payload — not an array embedded inside
  // an object (which would mean the model returned a different shape).
  const parsed = tryParse(stripped) ?? tryParse(extractBareArray(stripped));
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .map((t) => t.trim())
    .slice(0, 10);
}

function tryParse(s: string): unknown | null {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}

/** Models sometimes wrap the JSON in a sentence — take the [ ... ] span. */
function extractBareArray(s: string): string {
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  return start !== -1 && end > start ? s.slice(start, end + 1) : s;
}

// ---------------------------------------------------------------------------
// Non-image files: filename -> task
// ---------------------------------------------------------------------------

/**
 * True for files the vision flow can handle (image/* MIME or common
 * image extensions when the browser reports a generic type).
 */
export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|heic|avif)$/i.test(file.name);
}

/**
 * Turn a non-image file (PDF, doc, sheet, …) into a one-line task.
 * The model never sees the file's contents — only this text — so the
 * flow stays free of upload cost and privacy exposure.
 */
export function taskFromFile(file: File): string {
  // Strip extension + tidy separators: "bio-assignment_ FINAL.docx" ->
  // "bio assignment final".
  const base = file.name.replace(/\.[^.]+$/, '');
  const label = base
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const kb = Math.max(1, Math.round(file.size / 1024));
  const ext = (file.name.match(/\.([^.]+)$/) ?? [])[1]?.toLowerCase();
  const kind = ext ? ` (.${ext}, ${kb} KB)` : ` (${kb} KB)`;
  return `${label || 'file'}${kind}`;
}
