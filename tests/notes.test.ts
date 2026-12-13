import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../src/store/layout';
import { MAX_NOTES, MAX_NOTE_LENGTH, NotesStore, sanitizeNotes } from '../src/watchlist/notes';

const btc = { source: 'binance', symbol: 'BTCUSDT' };
const eth = { source: 'binance', symbol: 'ETHUSDT' };

describe('notes store', () => {
  it('saves a note per source and symbol and reads it back after a reload', () => {
    const storage = new MemoryStorage();
    const store = new NotesStore(storage);
    expect(store.get(btc)).toBe('');
    expect(store.set(btc, 'Watch 60k')).toBe(true);
    expect(store.set({ source: 'coinbase', symbol: 'BTCUSDT' }, 'other source')).toBe(true);
    const again = new NotesStore(storage);
    expect(again.get(btc)).toBe('Watch 60k');
    expect(again.get({ source: 'coinbase', symbol: 'BTCUSDT' })).toBe('other source');
    expect(again.get(eth)).toBe('');
    expect(again.has(btc)).toBe(true);
  });

  it('removes a note when the text is blank', () => {
    const storage = new MemoryStorage();
    const store = new NotesStore(storage);
    store.set(btc, 'x');
    store.set(btc, '  \n ');
    expect(store.has(btc)).toBe(false);
    expect(new NotesStore(storage).get(btc)).toBe('');
  });

  it('trims a note to the length limit', () => {
    const store = new NotesStore(new MemoryStorage());
    store.set(btc, 'a'.repeat(MAX_NOTE_LENGTH + 50));
    expect(store.get(btc)).toHaveLength(MAX_NOTE_LENGTH);
  });

  it('stops at the note limit but still lets existing notes change', () => {
    const store = new NotesStore(new MemoryStorage());
    for (let i = 0; i < MAX_NOTES; i++) expect(store.set({ source: 'binance', symbol: `S${i}` }, 'n')).toBe(true);
    expect(store.set(btc, 'one too many')).toBe(false);
    expect(store.set({ source: 'binance', symbol: 'S0' }, 'edited')).toBe(true);
    expect(store.get({ source: 'binance', symbol: 'S0' })).toBe('edited');
  });

  it('keeps the old note and reports failure when storage refuses the write', () => {
    const storage = new MemoryStorage();
    const store = new NotesStore(storage);
    store.set(btc, 'first');
    storage.setItem = () => {
      throw new Error('quota');
    };
    expect(store.set(btc, 'second')).toBe(false);
    expect(store.get(btc)).toBe('first');
  });

  it('survives broken stored data', () => {
    const storage = new MemoryStorage();
    storage.setItem('kandle:notes', '{not json');
    expect(new NotesStore(storage).get(btc)).toBe('');
    expect(sanitizeNotes({ notes: { 'binance:BTCUSDT': 5, bad: 'x', 'a:b': 'ok', 'c:d': '  ' } }).notes).toEqual({ 'a:b': 'ok' });
    expect(sanitizeNotes(null).notes).toEqual({});
  });
});
