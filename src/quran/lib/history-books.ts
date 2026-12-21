import { Capacitor, CapacitorHttp } from "@capacitor/core";

/**
 * Sira and history books the Illuminated Book quotes. The books stay online (OpenITI
 * on GitHub, pinned to a commit so byte positions never move); the app ships only each
 * chapter's title, position and most telling words (`public/data/history`, built by
 * `scripts/build-history-index.py`) and reads that chapter alone with a range request.
 */
const RAW = "https://raw.githubusercontent.com/OpenITI";
export const HISTORY_BOOKS = [
  { id: "hisham", title: "السيرة النبوية لابن هشام", url: `${RAW}/0225AH/07def6018dda1882bb0029a256d624d5eff97be3/data/0213IbnHisham/0213IbnHisham.SiraNabawiyya/0213IbnHisham.SiraNabawiyya.Shamela0023833-ara1.completed` },
  { id: "bidaya", title: "البداية والنهاية لابن كثير", url: `${RAW}/0775AH/6abbc68e11b268171fdcd86b571ee6e262edce4c/data/0774IbnKathir/0774IbnKathir.Bidaya/0774IbnKathir.Bidaya.Shamela0004445-ara1.completed` },
  { id: "dhahabi", title: "تاريخ الإسلام للذهبي", url: `${RAW}/0750AH/ba5be3fa48bd0787c636982937df1a3da102b5af/data/0748Dhahabi/0748Dhahabi.TarikhIslam/0748Dhahabi.TarikhIslam.Shamela0035100-ara1.mARkdown` },
  { id: "kamil", title: "الكامل في التاريخ لابن الأثير", url: `${RAW}/0650AH/5bb0f1f2827da43da64a2b8d6b05180bf722fca0/data/0630IbnAthirCizzDin/0630IbnAthirCizzDin.Kamil/0630IbnAthirCizzDin.Kamil.JK000911-ara1.mARkdown` },
  { id: "tabari", title: "تاريخ الرسل والملوك للطبري", url: `${RAW}/0325AH/515c48147f3da852f6c2a0a8edc3f703a206a335/data/0310Tabari/0310Tabari.Tarikh/0310Tabari.Tarikh.Shamela0009783BK1-ara1.mARkdown` },
] as const;
export type HistoryBook = (typeof HISTORY_BOOKS)[number];
/** `keywords` are the most telling words of the chapter's own text (names, places, events). */
export type HistoryChapter = {
  book: HistoryBook; title: string; start: number; size: number; keywords?: string;
  /** Where the whole chapter ends; the app reads only its first `size` bytes. */
  end?: number;
  /** A stretch of the book around a mention, not a chapter from its start: its first line is cut. */
  passage?: boolean;
};

let chapters: Promise<HistoryChapter[]> | null = null;

/** Every chapter title of every book, from the small lists inside the app. A book that fails to load is left out. */
export function loadHistoryChapters(): Promise<HistoryChapter[]> {
  chapters ??= Promise.all(HISTORY_BOOKS.map(async (book) => {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}data/history/${book.id}.json`);
      if (!response.ok) return [];
      const list = (await response.json()) as { t: string[]; s: number[]; n: number[]; k?: string[]; e?: number[] };
      return list.t.map((title, i) => {
        const start = list.s[i] ?? 0;
        const size = list.n[i] ?? 0;
        return { book, title, start, size, keywords: list.k?.[i] ?? "", end: start + (list.e?.[i] ?? size) };
      });
    } catch {
      return [];
    }
  })).then((books) => {
    const all = books.flat();
    if (!all.length) chapters = null;
    return all;
  });
  return chapters;
}

/** Turns the books' editing marks (page numbers, line joins, headings, tags) into plain paragraphs. */
export function cleanChapter(raw: string): string {
  return raw
    .split("\n")
    .filter((line) => !line.startsWith("###") && !line.startsWith("#META#") && !/^# ---/.test(line))
    .join("\n")
    .replace(/\n~~/g, " ")
    .replace(/PageV\d+P\d+|\bms\d+\b|Milestone\d+/g, " ")
    .replace(/[@$][A-Za-z_]+\d*[@$]?/g, " ")
    .replace(/%~%/g, " … ")
    .replace(/^#\s?/gm, "")
    // A biography's entry number: "- 376 - يوسف".
    .replace(/^\s*-\s*(\d+\s*-\s*)?/gm, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const CHAPTER_TIMEOUT_MS = 12000;
const chapterCache = new Map<string, string>();

async function readRange(url: string, range: string): Promise<Uint8Array | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CHAPTER_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { Range: range }, signal: ctrl.signal });
    // 200 would be the whole book (tens of megabytes): never read it.
    if (response.status !== 206) {
      ctrl.abort();
      return null;
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    // Older Android WebViews refuse a ranged request to another site; the phone itself can make it.
    if (!Capacitor.isNativePlatform()) return null;
    try {
      const response = await CapacitorHttp.get({ url, headers: { Range: range }, responseType: "arraybuffer", connectTimeout: CHAPTER_TIMEOUT_MS, readTimeout: CHAPTER_TIMEOUT_MS });
      if (response.status !== 206 || typeof response.data !== "string") return null;
      return Uint8Array.from(atob(response.data), (c) => c.charCodeAt(0));
    } catch {
      return null;
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Text of one chapter, or "" when it cannot be reached. Never throws. */
export async function readHistoryChapter(chapter: HistoryChapter): Promise<string> {
  const key = `${chapter.book.id}/${chapter.start}`;
  const known = chapterCache.get(key);
  if (known !== undefined) return known;
  const bytes = await readRange(chapter.book.url, `bytes=${chapter.start}-${chapter.start + chapter.size - 1}`);
  if (!bytes?.length) return "";
  const raw = new TextDecoder("utf-8").decode(bytes);
  // A long chapter is read only in part, so its last line may be cut.
  const whole = raw.endsWith("\n") ? raw : raw.slice(0, raw.lastIndexOf("\n") + 1) || raw;
  // A passage starts in the middle of a line (and maybe of a letter): drop that broken line.
  const text = cleanChapter(chapter.passage && chapter.start > 0 ? whole.slice(whole.indexOf("\n") + 1).replace(/^~~/, "") : whole);
  chapterCache.set(key, text);
  return text;
}

/**
 * The books' word list: every uncommon word with the 4 KB blocks that hold it, counted
 * across the books in the list's own order. It finds a name a chapter mentions in passing.
 */
type WordList = { block: number; total: number; books: { book: HistoryBook; first: number; blocks: number }[]; at: Map<string, number>; packed: string[] };
let wordList: Promise<WordList | null> | null = null;
const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Blocks written as steps from one to the next ("1c.3.a"), back to block numbers. */
export function unpackBlocks(packed: string): number[] {
  let at = 0;
  return packed.split(".").filter(Boolean).map((step) => {
    let n = 0;
    for (const digit of step) n = n * 62 + DIGITS.indexOf(digit);
    at += n;
    return at;
  });
}

function loadWordList(): Promise<WordList | null> {
  wordList ??= (async () => {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}data/history/words.json`);
      if (!response.ok) return null;
      const data = (await response.json()) as { b: number; books: [string, number][]; w: string; p: string };
      let first = 0;
      const books = data.books.flatMap(([id, blocks]) => {
        const book = HISTORY_BOOKS.find((b) => b.id === id);
        const entry = book ? [{ book, first, blocks }] : [];
        first += blocks;
        return entry;
      });
      const at = new Map<string, number>();
      data.w.split(" ").forEach((word, i) => at.set(word, i));
      return { block: data.b, total: first, books, at, packed: data.p.split(" ") };
    } catch {
      return null;
    }
  })().then((list) => {
    if (!list) wordList = null;
    return list;
  });
  return wordList;
}

/**
 * Orders blocks for a question: `groups` holds, for each asked word, the blocks with it.
 * A block holding more of the asked words, and rarer ones, comes first; a word that goes
 * on into the next block shows the book dwells on it there. Blocks next to a chosen one
 * are left out, since the passage read around it covers them.
 */
export function rankBlocks(groups: number[][], total: number, limit: number): number[] {
  const score = new Map<number, number>();
  for (const blocks of groups) {
    if (!blocks.length) continue;
    const weight = Math.log(1 + total / blocks.length);
    const held = new Set(blocks);
    for (const block of held) score.set(block, (score.get(block) ?? 0) + weight * (held.has(block - 1) || held.has(block + 1) ? 1.3 : 1));
  }
  const chosen: number[] = [];
  for (const [block] of Array.from(score).sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
    if (chosen.some((other) => Math.abs(other - block) <= 1)) continue;
    chosen.push(block);
    if (chosen.length >= limit) break;
  }
  return chosen;
}

/** Bytes read before and after a block, so the sentence around the mention is whole. */
const PASSAGE_BEFORE = 1500;
const PASSAGE_AFTER = 3500;

/**
 * Stretches of the books where the asked words occur, best first. `forms` lists, for each
 * asked word, its stemmed spellings. Each stretch carries the title of the chapter it lies in.
 */
export async function findHistoryPassages(forms: string[][], limit: number): Promise<HistoryChapter[]> {
  const [list, chapters] = await Promise.all([loadWordList(), loadHistoryChapters()]);
  if (!list) return [];
  const groups = forms.map((group) => Array.from(new Set(group.flatMap((form) => {
    const row = list.at.get(form);
    return row === undefined ? [] : unpackBlocks(list.packed[row] ?? "");
  }))));
  return rankBlocks(groups, list.total, limit).flatMap((block) => {
    const home = list.books.find((b) => block >= b.first && block < b.first + b.blocks);
    if (!home) return [];
    const at = (block - home.first) * list.block;
    // The innermost chapter around the block: the last one that starts before it and ends after it.
    let title = "";
    for (const chapter of chapters) if (chapter.book.id === home.book.id && chapter.start <= at && (chapter.end ?? chapter.start + chapter.size) > at) title = chapter.title;
    const start = Math.max(0, at - PASSAGE_BEFORE);
    return [{ book: home.book, title, start, size: at - start + list.block + PASSAGE_AFTER, passage: true }];
  });
}
