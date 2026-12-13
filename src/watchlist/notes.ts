import { APP } from '../config';
import type { KeyValueStorage } from '../store/layout';
import { itemKey, type WatchItem } from './store';

/** Longest note kept per symbol. */
export const MAX_NOTE_LENGTH = 5000;
/** Most symbols that can carry a note. */
export const MAX_NOTES = 200;

export interface NotesFile {
  version: 1;
  /** Note text by `source:symbol`. */
  notes: Record<string, string>;
}

const key = () => `${APP.id}:notes`;

/** Accepts anything (old versions, hand-edited JSON) and returns only usable notes. */
export function sanitizeNotes(raw: unknown): NotesFile {
  const out: Record<string, string> = {};
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).notes : null;
  if (source && typeof source === 'object') {
    for (const [k, v] of Object.entries(source as Record<string, unknown>)) {
      if (typeof v !== 'string' || !v.trim() || !/^[^:]+:.+$/.test(k)) continue;
      out[k] = v.slice(0, MAX_NOTE_LENGTH);
      if (Object.keys(out).length >= MAX_NOTES) break;
    }
  }
  return { version: 1, notes: out };
}

/** Notes for symbols, kept in local storage next to the watchlist. */
export class NotesStore {
  private notes: Record<string, string>;

  constructor(private readonly storage: KeyValueStorage) {
    let raw: unknown = null;
    try {
      const text = storage.getItem(key());
      raw = text === null ? null : JSON.parse(text);
    } catch {
      raw = null;
    }
    this.notes = sanitizeNotes(raw).notes;
  }

  get(item: WatchItem): string {
    return this.notes[itemKey(item)] ?? '';
  }

  has(item: WatchItem): boolean {
    return itemKey(item) in this.notes;
  }

  /** Saves the text, or removes the note when it is blank. Returns false when storage refused the write or the limit is reached. */
  set(item: WatchItem, text: string): boolean {
    const k = itemKey(item);
    const next = { ...this.notes };
    if (!text.trim()) delete next[k];
    else if (!(k in next) && Object.keys(next).length >= MAX_NOTES) return false;
    else next[k] = text.slice(0, MAX_NOTE_LENGTH);
    try {
      this.storage.setItem(key(), JSON.stringify({ version: 1, notes: next }));
    } catch {
      return false;
    }
    this.notes = next;
    return true;
  }
}
