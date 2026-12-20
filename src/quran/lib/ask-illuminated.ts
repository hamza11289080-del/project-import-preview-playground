import { questionLanguage, type AppLanguage } from "./language";
import { readHadithList } from "./hadith-list";
import { localizeReference } from "./localized-content";
import { TOPICS } from "./illuminated-topics";
import { understandQuestion, type QuestionKind } from "./illuminated-question";
import { findHistoryPassages, loadHistoryChapters, readHistoryChapter, type HistoryBook, type HistoryChapter } from "./history-books";
export type CorpusEntry = { id: string; label: string; text: string };

export type IlluminatedAnswer =
  | { ok: true; answer: string; references: CorpusEntry[]; offline?: boolean }
  | { ok: false; error: string };

const STOP_WORDS = new Set([
  "ما", "من", "في", "عن", "على", "الي", "الى", "هل", "كيف", "لماذا", "متى", "اين",
  "هو", "هي", "هم", "ان", "او", "ثم", "هذا", "هذه", "ذلك", "تلك", "التي", "الذي",
  "الذين", "مع", "كان", "يكون", "تكون", "قد", "لقد", "لا", "لم", "لن", "بل", "كل",
  "بين", "عند", "بعد", "قبل", "حول", "معنى", "معني", "تفسير", "حكم", "ماهو", "ماهي", "اريد",
  "الله", "لله", "فضل", "كيفيه", "طريقه", "احكام", "انواع", "اقسام", "تعريف", "مفهوم", "شروط", "قصه", "ايه", "ايات", "سوره", "ماذا", "قال", "يقول", "ورد", "جاء", "القران", "اذكر", "اشرح",
  "علي", "متي", "ليس", "يجوز", "تجوز", "جائز", "يجب", "اعرف", "اخبرني", "حدثني", "عرفني", "يوجد", "هناك", "موضوع", "بخصوص", "نبذه", "معلومات",
  "صلي", "عليه", "وسلم", "رضي", "عنه", "عنها", "عنهما", "عنهم", "سبحانه", "تعالي", "حدث", "فعل", "اسلام", "دين", "شرع", "شرعي",
  "انا", "وانا", "انت", "نحن", "اني", "لي", "لو", "اذا", "حين", "عندما", "وقت", "اثناء", "خلال", "حال", "كانت", "كانوا", "يكن", "ابو", "ابا", "بن", "ابن", "بنت", "غزوه", "معركه", "سيره", "تاريخ",
]);

export type IndexedEntry = { entry: CorpusEntry; norm: string; words?: string; verseWords?: string; skeleton?: string };
let cachedIndex: IndexedEntry[] | null = null;

export function normalizeArabic(input: string): string {
  return input
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640\uFEFF]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[ىئ]/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/[^\u0621-\u064A0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Removes attached particles and common endings: "وبالصابرين" -> "صابر". */
function stem(token: string): string {
  let t = token;
  if (t.length >= 5 && /^[وف]/.test(t)) t = t.slice(1);
  if (t.length >= 5 && /^(بال|كال|فال|لل)/.test(t)) t = t.slice(t.startsWith("لل") ? 2 : 3);
  else if (t.length >= 4 && t.startsWith("ال")) t = t.slice(2);
  else if (t.length >= 5 && /^[بلك]/.test(t)) t = t.slice(1);
  if (t.length >= 5) t = t.replace(/(ون|ين|ات|ها|هم|كم|نا|وا)$/, "");
  return t;
}

/** Stemmed words separated and surrounded by spaces, so a whole word or a word start can be matched. */
function wordsOf(norm: string): string {
  return ` ${norm.split(" ").map(stem).join(" ")} `;
}

/** Drops long vowels so that different forms of one root (الصبر / الصابرين) meet. */
function skeletonOf(words: string): string {
  return words.replace(/[اوي]/g, "");
}

/** Prepares one passage for searching: its words, the verse's words alone, and their vowel-less form. */
export function indexEntry(entry: CorpusEntry): IndexedEntry {
  const norm = normalizeArabic(`${entry.label} ${entry.text}`);
  const firstLine = entry.text.split("\n")[0] ?? "";
  const verse = normalizeArabic(firstLine);
  // The Quran's script writes some long vowels as a small mark ("ٱلْوَٰلِدَيْنِ"); add the everyday spelling too.
  const written = new Set(verse.split(" "));
  const everyday = normalizeArabic(firstLine.replace(/\u0670/g, "ا")).split(" ").filter((word) => !written.has(word)).join(" ");
  const extra = everyday ? wordsOf(everyday).slice(1) : "";
  const words = wordsOf(norm) + extra;
  return { entry, norm, words, verseWords: wordsOf(verse) + extra, skeleton: skeletonOf(words) };
}

/** `source` numbers the question word a term came from, so its other forms count as that same word. */
type QueryTerm = { text: string; weight: number; original: boolean; source: number };

/** Words of the question plus related vocabulary from the topic list, each with a weight. */
export function buildQueryTerms(question: string): QueryTerm[] {
  const terms = new Map<string, QueryTerm>();
  let source = 0;
  // A word the question itself uses stays its own word, even when an earlier word's topic already listed it.
  const add = (text: string, weight: number, original: boolean) => {
    const known = terms.get(text);
    if (!known || known.weight < weight) terms.set(text, { text, weight, original: original || !!known?.original, source: known && (known.original || !original) ? known.source : source });
  };
  const addWithTopics = (base: string, weight: number) => {
    add(base, weight, true);
    for (const topic of TOPICS) {
      // A final "ه" makes another word (عمر / عمره، صدق / صدقه), so those two are not the same topic.
      const related = topic.ar.some((word) => word === base || (base.length >= 3 && word.length >= 3 && word !== `${base}ه` && base !== `${word}ه` && (word.startsWith(base) || base.startsWith(word))));
      if (related) for (const word of topic.ar) if (word !== base) add(word, 0.5, false);
    }
  };
  const tokens = understandQuestion(normalizeArabic(question)).search.split(" ").filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  for (const token of tokens) {
    const base = stem(token);
    if (base.length < 2 || STOP_WORDS.has(base)) continue;
    source += 1;
    addWithTopics(base, 1);
    // Verb forms: "أتوب" / "يتوب" also look for "توب".
    if (base.length >= 4 && /^[ايتن]/.test(base)) addWithTopics(base.slice(1), 0.8);
    // A name of origin: "الأيوبي" also looks for "أيوب".
    if (base.length >= 5 && base.endsWith("ي")) add(base.slice(0, -1), 0.8, true);
  }
  // Questions in the app's other languages reach the Arabic passages through the topic list.
  const foreign = question.toLowerCase();
  if (/[a-z\u00C0-\u024F\u0400-\u04FF]/.test(foreign)) {
    const words = new Set(foreign.split(/[^a-z\u00C0-\u024F\u0400-\u04FF'-]+/).filter(Boolean));
    for (const topic of TOPICS) {
      const hit = topic.other.some((word) => (/[\u0400-\u04FF]/.test(word) || word.includes(" ") ? foreign.includes(word) : words.has(word) || words.has(`${word}s`)));
      if (!hit) continue;
      source += 1;
      for (const word of topic.ar) add(word, 1, true);
    }
  }
  return Array.from(terms.values());
}

/**
 * 1 for the whole word, 0.8 for a word starting with it, 0 when absent; short words must
 * match whole. A passage that repeats the word is about it, so repeats add up to 60%.
 */
function wordHit(words: string, term: string): number {
  const base = words.includes(` ${term} `) ? 1 : term.length >= 3 && words.includes(` ${term}`) ? 0.8 : 0;
  if (!base) return 0;
  let repeats = 0;
  for (let at = words.indexOf(` ${term}`); at !== -1 && repeats < 3; at = words.indexOf(` ${term}`, at + 1)) repeats += 1;
  return base * (1 + 0.3 * (repeats - 1));
}

/**
 * Ranks passages for a question. Rare words count more than common ones, a match in the
 * verse itself counts more than one in its explanation, and passages covering more of the
 * question come first. Verses that share one explanation are returned once.
 */
export function searchCorpus(question: string, entries: IndexedEntry[], limit = 6, minCoverage = 0): CorpusEntry[] {
  const terms = buildQueryTerms(question);
  if (!terms.length) return [];
  const normQ = normalizeArabic(question);
  const skeletons = terms.map((term) => (term.text.length >= 4 ? skeletonOf(term.text) : ""));
  const frequency = terms.map(() => 0);
  const hits: Float32Array[] = terms.map(() => new Float32Array(entries.length));

  entries.forEach((item, row) => {
    const words = item.words ?? wordsOf(item.norm);
    const verseWords = item.verseWords ?? words;
    terms.forEach((term, column) => {
      // A match in the verse counts double; another form of the word counts least.
      let hit = wordHit(verseWords, term.text) * 1.5 + wordHit(words, term.text);
      if (!hit) {
        const skeleton = skeletons[column] ?? "";
        if (skeleton.length >= 3 && (item.skeleton ?? skeletonOf(words)).includes(` ${skeleton}`)) hit = 0.5;
      }
      if (hit) {
        // Negative marks a loose match: it adds to the score but does not count as covering the word.
        (hits[column] as Float32Array)[row] = hit === 0.5 ? -hit : hit;
        frequency[column] = (frequency[column] ?? 0) + 1;
      }
    });
  });

  const originals = new Set(terms.map((term) => term.source)).size || 1;
  const scored: { entry: CorpusEntry; score: number }[] = [];
  entries.forEach((item, row) => {
    let score = 0;
    const sources = new Set<number>();
    terms.forEach((term, column) => {
      const stored = (hits[column] as Float32Array)[row] ?? 0;
      if (!stored) return;
      const hit = Math.abs(stored);
      const rarity = Math.log(1 + entries.length / (1 + (frequency[column] ?? 0)));
      score += hit * term.weight * rarity;
      if (stored > 0) sources.add(term.source);
    });
    const covered = sources.size;
    if (!score || covered / originals < minCoverage) return;
    score *= 0.4 + covered / originals;
    if (normQ.length >= 6 && item.norm.includes(normQ)) score += 10;
    // Long passages collect matches by size alone; favour the focused ones.
    score /= 1 + item.norm.length / 3000;
    scored.push({ entry: item.entry, score });
  });
  scored.sort((a, b) => b.score - a.score);

  const chosen: CorpusEntry[] = [];
  const seenExplanations = new Set<string>();
  const weakest = (scored[0]?.score ?? 0) * 0.5;
  for (const { entry, score } of scored) {
    // Passages far behind the best one share a word with the question but are not about it.
    if (score < weakest) break;
    const explanation = entry.text.split("\n").slice(1).join("\n").trim() || entry.text;
    if (seenExplanations.has(explanation)) continue;
    seenExplanations.add(explanation);
    chosen.push(entry);
    if (chosen.length >= limit) break;
  }
  return chosen;
}

/** True when one passage holds every word of the question as a whole word, not just a word that starts like it. */
export function coversEveryWord(question: string, entries: IndexedEntry[]): boolean {
  const forms = new Map<number, string[]>();
  for (const term of buildQueryTerms(question)) if (term.original) forms.set(term.source, [...(forms.get(term.source) ?? []), term.text]);
  const groups = Array.from(forms.values());
  return groups.length > 0 && entries.some((item) => {
    const words = item.words ?? wordsOf(item.norm);
    return groups.every((group) => group.some((form) => words.includes(` ${form} `)));
  });
}

/** Words of the question must meet within this many words of a text for it to count as speaking of the question. */
const NEAR_WORDS = 40;

/**
 * How well a chapter speaks of the question; 0 when it does not. Its text must bring every
 * word of the question together within a short span: words scattered across a long chapter
 * (a city in one year's events, a people in another) do not make it an answer. Each word
 * the title itself holds adds 100, so a chapter named after the question comes first.
 */
export function mentionsTogether(question: string, label: string, text: string): number {
  const forms = new Map<number, string[]>();
  // Related words count too ("مقتل" for "قتل").
  for (const term of buildQueryTerms(question)) forms.set(term.source, [...(forms.get(term.source) ?? []), term.text]);
  const groups = Array.from(forms.values());
  if (!groups.length) return 0;
  const inLabel = wordsOf(normalizeArabic(label));
  // A word the chapter's title already holds counts as present throughout the chapter.
  const open = groups.filter((group) => !group.some((form) => inLabel.includes(` ${form}`)));
  if (!open.length) return 1000;
  const last = open.map(() => -1);
  let together = 0;
  wordsOf(normalizeArabic(text)).trim().split(" ").forEach((word, at) => {
    open.forEach((group, g) => {
      if (group.some((form) => word === form || (form.length >= 3 && word.startsWith(form)))) last[g] = at;
    });
    const oldest = Math.min(...last);
    if (oldest >= 0 && at - oldest <= NEAR_WORDS && last.includes(at)) together += 1;
  });
  return together ? (groups.length - open.length) * 100 + Math.min(together, 50) : 0;
}

/** Books the answer is built from. The first lives inside the app; the others are read online per verse. */
export const REFERENCE_BOOKS = [
  { id: "saadi", edition: "ar-tafseer-al-saddi", title: "تفسير السعدي", heading: "الشرح" },
  { id: "qurtubi", edition: "ar-tafseer-al-qurtubi", title: "الجامع لأحكام القرآن للقرطبي", heading: "الأحكام الفقهية" },
  { id: "ibnkathir", edition: "ar-tafsir-ibn-kathir", title: "تفسير ابن كثير", heading: "الروايات والسيرة والتاريخ" },
  { id: "tabari", edition: "ar-tafsir-al-tabari", title: "جامع البيان للطبري", heading: "الآثار والأخبار" },
] as const;
const TAFSIR_MIRRORS = [
  "https://cdn.jsdelivr.net/gh/spa5k/tafsir_api@main/tafsir",
  "https://fastly.jsdelivr.net/gh/spa5k/tafsir_api@main/tafsir",
];
const REFERENCE_TIMEOUT_MS = 12000;
const referenceCache = new Map<string, string>();

/** Text of one book on one verse, or "" when it cannot be reached. Never throws. */
async function loadReferenceText(edition: string, surah: number, ayah: number): Promise<string> {
  const key = `${edition}/${surah}/${ayah}`;
  const known = referenceCache.get(key);
  if (known !== undefined) return known;
  for (const base of TAFSIR_MIRRORS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REFERENCE_TIMEOUT_MS);
    try {
      const response = await fetch(`${base}/${key}.json`, { signal: ctrl.signal });
      if (!response.ok) continue;
      const text = ((await response.json()) as { text?: string }).text?.trim() ?? "";
      referenceCache.set(key, text);
      return text;
    } catch {
      /* try the next address */
    } finally {
      clearTimeout(timer);
    }
  }
  return "";
}

const EXCERPT_CHUNK = 420;

/**
 * Picks from a long reference text the parts that speak about the question, in their
 * original order. Falls back to the opening of the text when no part matches.
 */
export function pickExcerpts(text: string, question: string, maxParts = 2, chunkSize = EXCERPT_CHUNK): string[] {
  const clean = text.replace(/\[\[[\s\S]*?\]\]/g, "").replace(/[ \t]+/g, " ").trim();
  if (!clean) return [];
  const chunks: string[] = [];
  for (const paragraph of clean.split(/\n+/)) {
    let current = "";
    for (const sentence of paragraph.match(/[^.؟!]+[.؟!]*\s*/g) ?? [paragraph]) {
      if (current && current.length + sentence.length > chunkSize) {
        chunks.push(current.trim());
        current = "";
      }
      current += sentence;
    }
    if (current.trim()) chunks.push(current.trim());
  }
  const terms = buildQueryTerms(question);
  const scored = chunks.map((chunk, position) => {
    const words = wordsOf(normalizeArabic(chunk));
    let score = 0;
    for (const term of terms) score += wordHit(words, term.text) * term.weight * (term.original ? 2 : 1);
    return { chunk, position, score };
  });
  const best = scored.filter((c) => c.score > 0).sort((x, y) => y.score - x.score).slice(0, maxParts).sort((x, y) => x.position - y.position);
  const chosen = best.length ? best : scored.slice(0, 1);
  return chosen.map(({ chunk }) => (chunk.length > chunkSize * 1.6 ? `${chunk.slice(0, Math.round(chunkSize * 1.6)).trim()}…` : chunk));
}

const shortLabel = (label: string) => label.split(" — ")[0] ?? label;
const BASMALA = "بسم الله الرحمن الرحيم";
/** The verse itself; the basmala that opens a surah is not part of its first verse (except al-Fatiha). */
const verseOf = (entry: CorpusEntry) => {
  const verse = (entry.text.split("\n")[0] ?? "").replace(/\uFEFF/g, "").trim();
  const words = verse.split(" ");
  return entry.id !== "q1:1" && words.length > 4 && normalizeArabic(words.slice(0, 4).join(" ")) === BASMALA ? words.slice(4).join(" ") : verse;
};
const explanationOf = (entry: CorpusEntry) => entry.text.split("\n").slice(1).join("\n").replace(/^\s*التفسير الميسر:\s*/, "").trim();

export type BookExcerpt = { book: (typeof REFERENCE_BOOKS)[number]; verse: CorpusEntry; parts: string[] };
type BookId = (typeof REFERENCE_BOOKS)[number]["id"];

/** Which books are opened for each kind of question, most relevant first. */
const BOOKS_FOR: Record<QuestionKind, BookId[]> = {
  ruling: ["qurtubi", "saadi", "ibnkathir"],
  story: ["ibnkathir", "tabari", "saadi"],
  virtue: ["saadi", "ibnkathir", "qurtubi"],
  how: ["qurtubi", "saadi", "ibnkathir"],
  why: ["saadi", "ibnkathir", "qurtubi"],
  meaning: ["saadi", "ibnkathir", "tabari"],
  general: ["saadi", "ibnkathir", "qurtubi"],
};
export function booksFor(kind: QuestionKind) {
  const order = BOOKS_FOR[kind];
  return order.flatMap((id) => REFERENCE_BOOKS.filter((book) => book.id === id));
}

/** Opening sentence of the answer for each kind of question; the verse reference follows it. */
const OPENING: Record<QuestionKind, (asked: string) => string> = {
  ruling: (q) => `سألتَ عن «${q}»، وهو سؤال عن حكم شرعي، وأصل الجواب فيه قول الله تعالى في`,
  story: (q) => `سألتَ عن «${q}»، وقد جاء خبر ذلك في كتاب الله، ومنه قوله تعالى في`,
  virtue: (q) => `سألتَ عن «${q}»، وفي بيان الفضل والأجر يقول الله تعالى في`,
  how: (q) => `سألتَ عن «${q}»، وأقرب ما يبيّن الكيفية قول الله تعالى في`,
  why: (q) => `سألتَ عن «${q}»، ومما يبيّن الحكمة والسبب قول الله تعالى في`,
  meaning: (q) => `سألتَ عن «${q}»، وأقرب ما يوضّح المعنى قول الله تعالى في`,
  general: (q) => `أقرب ما ورد في سؤالك «${q}» هو قول الله تعالى في`,
};
/** What a sira or history book says under one of its chapters. */
export type HistoryExcerpt = { book: Pick<HistoryBook, "id" | "title">; chapter: string; parts: string[] };
/** A book's excerpt longer than this gets its key sentence lifted into the highlights. */
const HIGHLIGHT_FROM = 300;

/**
 * Writes the answer from the references: an opening fitted to the kind of question, the
 * key sentence of each book, the verses, what each book says, hadith, then the sources.
 * Every statement is quoted from a named reference.
 */
export function composeAnswer(question: string, verses: CorpusEntry[], excerpts: BookExcerpt[], hadith: CorpusEntry[], kind: QuestionKind = understandQuestion(normalizeArabic(question)).kind, history: HistoryExcerpt[] = []): string {
  const parts: string[] = [];
  const asked = question.replace(/[؟?]+\s*$/, "").trim();
  const books = [...booksFor(kind), ...REFERENCE_BOOKS.filter((book) => !BOOKS_FOR[kind].includes(book.id))];
  const lead = verses[0];
  if (lead) {
    const summary = pickExcerpts(explanationOf(lead), question, 2).join(" ");
    parts.push("### خلاصة الجواب");
    parts.push(`${OPENING[kind](asked)} ${shortLabel(lead.label)}: ﴿${verseOf(lead)}﴾.`);
    if (summary) parts.push(`ومعناه كما في التفسير الميسر: ${summary}`);
  } else if (history[0]) {
    // No verse speaks of it directly (a companion, a later event): the history books lead.
    const first = history[0];
    parts.push("### خلاصة الجواب");
    parts.push(`سألتَ عن «${asked}»، وقد جاء خبر ذلك في كتب السيرة والتاريخ، وأقربه ما في ${first.book.title} تحت باب «${first.chapter}»:`);
    parts.push(pickExcerpts(first.parts.join("\n"), question, 1, 320)[0] ?? "");
  } else if (hadith[0]) {
    parts.push("### خلاصة الجواب");
    parts.push(`أقرب ما ورد في سؤالك «${asked}» هو ما جاء في ${shortLabel(hadith[0].label)}، ونصه في قسم الأحاديث أدناه.`);
  }
  const highlights: string[] = [];
  for (const book of books) {
    const long = excerpts.find((e) => e.book.id === book.id && e.parts.join(" ").length > HIGHLIGHT_FROM);
    const sentence = long ? pickExcerpts(long.parts.join("\n"), question, 1, 200)[0] : undefined;
    if (sentence) highlights.push(`- ${sentence} *(${book.title})*`);
  }
  if (highlights.length) {
    parts.push("### أبرز ما قاله أهل العلم");
    parts.push(highlights.join("\n"));
  }
  if (verses.length > 1) {
    parts.push("### آيات أخرى في الموضوع");
    parts.push(verses.slice(1).map((m) => `- ﴿${verseOf(m)}﴾ — ${shortLabel(m.label)}\n\n  ${pickExcerpts(explanationOf(m), question, 1).join(" ")}`).join("\n"));
  }
  const used: string[] = verses.length ? ["القرآن الكريم", "التفسير الميسر"] : [];
  for (const book of books) {
    const fromBook = excerpts.filter((e) => e.book.id === book.id && e.parts.length);
    if (!fromBook.length) continue;
    used.push(book.title);
    parts.push(`### ${book.heading} — ${book.title}`);
    for (const e of fromBook) parts.push(`**عند ${shortLabel(e.verse.label)}:** ${e.parts.join(" … ")}`);
  }
  if (history.length) {
    parts.push("### من كتب السيرة والتاريخ");
    for (const h of history) {
      parts.push(`**${h.book.title}${h.chapter ? ` — باب «${h.chapter}»` : ""}:** ${h.parts.join(" … ")}`);
      if (!used.includes(h.book.title)) used.push(h.book.title);
    }
  }
  if (hadith.length) {
    parts.push("### من الأحاديث");
    for (const m of hadith) {
      parts.push(`**${shortLabel(m.label)}:** ${m.text.trim().length > 900 ? `${m.text.trim().slice(0, 900)}…` : m.text.trim()}`);
      const source = (shortLabel(m.label).split("،")[0] ?? "").trim();
      if (source && !used.includes(source)) used.push(source);
    }
  }
  if (used.length) {
    parts.push("### المصادر");
    parts.push(`جُمع هذا الجواب بنصّه من: ${used.join("، ")}.`);
  }
  if (kind === "ruling") parts.push("> تنبيه: هذه نصوص المراجع كما وردت، والحكم قد يختلف باختلاف حال السائل؛ فاعرض مسألتك بعينها على أهل العلم.");
  return parts.join("\n\n");
}

const HADITH_BOOKS = [
  { file: "ara-bukhari", id: "bukhari", title: "صحيح البخاري" },
  { file: "ara-muslim", id: "muslim", title: "صحيح مسلم" },
];
let cachedHadith: IndexedEntry[] | null = null;

async function loadIndex(): Promise<{ quran: IndexedEntry[]; hadith: IndexedEntry[] }> {
  if (!cachedIndex) {
    const response = await fetch(`${import.meta.env.BASE_URL}data/illuminated-corpus.json`);
    if (!response.ok) throw new Error("تعذر تحميل قاعدة النصوص الموثقة.");
    cachedIndex = ((await response.json()) as CorpusEntry[]).map(indexEntry);
  }
  if (!cachedHadith) {
    const books = await Promise.all(HADITH_BOOKS.map(async (book) => {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}data/hadith/${book.file}.json`);
        if (!response.ok) return [];
        return readHadithList(await response.json()).map((h) => indexEntry({ id: `${book.id}:${h.hadithnumber}`, label: `${book.title}، الحديث ${h.hadithnumber}`, text: h.text }));
      } catch {
        return [];
      }
    }));
    cachedHadith = [...cachedIndex.filter((item) => !item.entry.id.startsWith("q")), ...books.flat()];
  }
  return { quran: cachedIndex.filter((item) => item.entry.id.startsWith("q")), hadith: cachedHadith };
}

/** Fiqh hadith collections read online once, then kept on the phone. Only hadiths graded sound are used. */
const SUNAN_BOOKS = [
  { file: "ara-abudawud", id: "abudawud", title: "سنن أبي داود" },
  { file: "ara-tirmidhi", id: "tirmidhi", title: "جامع الترمذي" },
];
const SUNAN_MIRRORS = [
  "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions",
  "https://fastly.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions",
];
const SUNAN_CACHE = "illuminated-sunan-v1";
const GRADES: Record<string, string> = { Sahih: "صحيح", Hasan: "حسن", "Hasan Sahih": "حسن صحيح" };

/** Keeps the hadiths Al-Albani graded sahih or hasan, each labelled with its book and grade. */
export function readSunan(data: unknown, book: { id: string; title: string }): CorpusEntry[] {
  const list = (data as { hadiths?: unknown[] } | null)?.hadiths ?? [];
  const kept: CorpusEntry[] = [];
  for (const row of list) {
    const hadith = row as { hadithnumber?: number; text?: string; grades?: { name?: string; grade?: string }[] };
    const grade = GRADES[hadith.grades?.find((g) => g.name?.includes("Albani"))?.grade?.trim() ?? ""];
    const text = hadith.text?.trim() ?? "";
    if (!grade || !text || !hadith.hadithnumber) continue;
    kept.push({ id: `${book.id}:${hadith.hadithnumber}`, label: `${book.title}، الحديث ${hadith.hadithnumber} (حكم الألباني: ${grade})`, text });
  }
  return kept;
}

async function loadSunanBook(book: (typeof SUNAN_BOOKS)[number]): Promise<CorpusEntry[]> {
  const store = typeof caches === "undefined" ? null : await caches.open(SUNAN_CACHE).catch(() => null);
  const key = `/illuminated-sunan/${book.id}.json`;
  const saved = await store?.match(key).catch(() => undefined);
  if (saved) return (await saved.json()) as CorpusEntry[];
  for (const base of SUNAN_MIRRORS) {
    try {
      const response = await fetch(`${base}/${book.file}.min.json`);
      if (!response.ok) continue;
      const entries = readSunan(await response.json(), book);
      if (!entries.length) continue;
      // Saving is best-effort and never blocks the answer.
      void store?.put(key, new Response(JSON.stringify(entries), { headers: { "content-type": "application/json" } })).catch(() => undefined);
      return entries;
    } catch {
      /* try the next address */
    }
  }
  return [];
}

let sunanReady: IndexedEntry[] = [];
let sunanLoading: Promise<void> | null = null;
const SUNAN_WAIT_MS = 8000;

/** The online collections if they arrive in time; a slow download finishes in the background for the next question. */
async function sunanIndex(): Promise<IndexedEntry[]> {
  if (sunanReady.length) return sunanReady;
  if (typeof navigator !== "undefined" && navigator.onLine === false && typeof caches === "undefined") return [];
  sunanLoading ??= Promise.all(SUNAN_BOOKS.map((book) => loadSunanBook(book).catch(() => [])))
    .then((books) => { sunanReady = books.flat().map(indexEntry); })
    .finally(() => { sunanLoading = null; });
  await Promise.race([sunanLoading, new Promise((resolve) => setTimeout(resolve, SUNAN_WAIT_MS))]);
  return sunanReady;
}

/** Questions the sira and history books are opened for; rulings and worship are answered from fiqh. */
const HISTORY_KINDS: QuestionKind[] = ["story", "general", "why", "meaning"];
const HISTORY_CHAPTERS = 3;
let historyIndex: { items: IndexedEntry[]; byId: Map<string, HistoryChapter> } | null = null;

/** Books of biographies come first when the question asks who someone is. */
const BIOGRAPHY_FIRST = ["dhahabi", "bidaya", "kamil", "tabari", "hisham"];
const PERSON_QUESTION = /^(من هو|من هي|من كان|من كانت|من يكون|ترجمه|سيره) /;
/** A word naming where someone is from ("الأيوبي"); chapter titles seldom carry it. */
const isOrigin = (word: string) => word.length >= 6 && word.startsWith("ال") && word.endsWith("ي");

/** The name asked about in a "who is" question, without its word of origin; "" for other questions. */
export function personOf(question: string): string {
  const asked = understandQuestion(normalizeArabic(question)).search;
  return PERSON_QUESTION.test(`${asked} `) ? asked.replace(PERSON_QUESTION, "").split(" ").filter((word) => !isOrigin(word)).join(" ").trim() : "";
}

/** The question without words of origin ("الأيوبي"، "المجوسي"): books often leave them out beside the name. */
export function withoutOrigin(question: string): string {
  const normalized = normalizeArabic(question);
  const shorter = normalized.split(" ").filter((word) => !isOrigin(word)).join(" ");
  return buildQueryTerms(shorter).length ? shorter : normalized;
}

/** True when the text names the person; a kunya counts in any of its cases ("أبو" / "أبي" / "أبا"). */
export function namesPerson(text: string, person: string): boolean {
  if (!person) return true;
  const name = person.split(" ").map((word) => (/^(ابو|ابي|ابا)$/.test(word) ? "(?:ابو|ابي|ابا)" : word)).join(" ");
  return new RegExp(name).test(normalizeArabic(text));
}

/** Stretches of the books read around a mention of the asked words. */
const HISTORY_PASSAGES = 6;

/**
 * Places inside the books where the asked words are mentioned, even in passing, found
 * through the books' word list. Places the given chapters already cover are left out.
 */
export async function findHistoryMentions(question: string, known: HistoryChapter[] = []): Promise<HistoryChapter[]> {
  const forms = new Map<number, string[]>();
  for (const term of buildQueryTerms(withoutOrigin(question))) if (term.original && term.text.length >= 3) forms.set(term.source, [...(forms.get(term.source) ?? []), term.text]);
  if (!forms.size) return [];
  const groups = Array.from(forms.values());
  // A kunya is listed whole in the books' word list ("ابو_لولوه"), apart from other uses of its second word.
  const words = normalizeArabic(question).split(" ");
  words.forEach((word, at) => {
    const next = words[at + 1] ?? "";
    if (/^[ولبف]?(ابو|ابي|ابا)$/.test(word) && next.length >= 3) groups.push([`ابو_${stem(next)}`]);
  });
  const passages = await findHistoryPassages(groups, HISTORY_PASSAGES + known.length);
  return passages.filter((p) => !known.some((c) => c.book.id === p.book.id && p.start + p.size > c.start && p.start < c.start + c.size)).slice(0, HISTORY_PASSAGES);
}

/**
 * Picks at most one chapter per book from those the search ranked best. For a question
 * about a person, a chapter named after that person (a biography) wins over a chapter
 * that only mentions the name, and the biography books come first.
 */
export function pickHistoryChapters(ranked: HistoryChapter[], limit = HISTORY_CHAPTERS, person = "", perBook = 1): HistoryChapter[] {
  const named = (chapter: HistoryChapter) => {
    const title = person ? normalizeArabic(chapter.title) : "";
    return person && title.startsWith(person) ? 0 : person && title.includes(person) ? 1 : 2;
  };
  const ordered = person ? [...ranked].sort((a, b) => named(a) - named(b) || BIOGRAPHY_FIRST.indexOf(a.book.id) - BIOGRAPHY_FIRST.indexOf(b.book.id)) : ranked;
  const taken = new Map<string, number>();
  const picked: HistoryChapter[] = [];
  for (const chapter of ordered) {
    const count = taken.get(chapter.book.id) ?? 0;
    if (count >= perBook) continue;
    taken.set(chapter.book.id, count + 1);
    picked.push(chapter);
  }
  return picked.slice(0, limit);
}

/** Chapters read to look inside their text when too few titles answer the question. */
const HISTORY_CANDIDATES = 10;
/** Chapters read when their titles and telling words already hold the whole question. */
const HISTORY_SURE = 6;

/**
 * Chapters likely to answer the question, best first: those whose title and telling words
 * hold everything asked about, then chapters holding half of it. The
 * caller reads them and keeps the ones whose own text does speak of the whole question.
 */
export async function findHistoryChapters(question: string): Promise<HistoryChapter[]> {
  if (!historyIndex) {
    const chapters = await loadHistoryChapters();
    if (!chapters.length) return [];
    const byId = new Map<string, HistoryChapter>();
    const items = chapters.map((chapter, i) => {
      byId.set(`h${i}`, chapter);
      // The title is the first line, so a match in it outranks a match in the chapter's own words.
      return indexEntry({ id: `h${i}`, label: "", text: chapter.keywords ? `${chapter.title}\n${chapter.keywords}` : chapter.title });
    });
    historyIndex = { items, byId };
  }
  const { byId } = historyIndex;
  const search = (asked: string, coverage = 1) => searchCorpus(asked, historyIndex?.items ?? [], 200, coverage).flatMap((entry) => byId.get(entry.id) ?? []);
  const normalized = normalizeArabic(question);
  let ranked = search(question);
  // Chapter titles seldom carry a name of origin ("صلاح الدين الأيوبي"): look without it too.
  const shorter = normalized.split(" ").filter((word) => !isOrigin(word)).join(" ");
  if (shorter !== normalized) ranked = [...ranked, ...search(shorter).filter((chapter) => !ranked.includes(chapter))];
  const person = personOf(question);
  const sure = pickHistoryChapters(ranked, HISTORY_SURE, person, 2);
  // Among chapters holding part of the question, those holding its rarest word come first ("طارق" before "زياد").
  const items = historyIndex.items;
  const rarest = buildQueryTerms(question).filter((term) => term.original && term.text.length >= 3)
    .map((term) => ({ text: term.text, found: items.reduce((n, item) => n + ((item.words ?? "").includes(` ${term.text}`) ? 1 : 0), 0) }))
    .filter((term) => term.found > 0).sort((a, b) => a.found - b.found)[0]?.text;
  const holdsRarest = new Set(rarest ? items.filter((item) => (item.words ?? "").includes(` ${rarest}`)).map((item) => byId.get(item.entry.id)) : []);
  const partial = search(question, 0.5).filter((chapter) => !sure.includes(chapter));
  const maybe = pickHistoryChapters([...partial.filter((c) => holdsRarest.has(c)), ...partial.filter((c) => !holdsRarest.has(c))], HISTORY_CANDIDATES - sure.length, person, 3);
  return [...sure, ...maybe];
}

const VERSES_IN_ANSWER = 4;
/** Verses whose books are opened online; the rest are answered from the app's own tafsir. */
const VERSES_WITH_BOOKS = 2;

export async function askIlluminated(question: string, language: AppLanguage = questionLanguage(question)): Promise<IlluminatedAnswer> {
  const trimmed = question.trim();
  if (trimmed.length < 3) {
    return { ok: false, error: "اكتب سؤالًا من ثلاثة أحرف على الأقل." };
  }
  try {
    const { kind } = understandQuestion(normalizeArabic(trimmed));
    const openHistory = language === "ar" && HISTORY_KINDS.includes(kind);
    const [index, sunan, titled] = await Promise.all([
      loadIndex(),
      language === "ar" ? sunanIndex().catch(() => []) : [],
      openHistory ? findHistoryChapters(trimmed).catch(() => []) : [],
    ]);
    // Beyond chapters named after the question: the places where the books mention it in passing.
    const chapters = openHistory ? [...titled, ...(await findHistoryMentions(trimmed, titled).catch(() => []))] : titled;
    const core = withoutOrigin(trimmed);
    let verses = searchCorpus(trimmed, index.quran, VERSES_IN_ANSWER, 0.5);
    // A verse that speaks of the whole question leads the answer; otherwise the history books may.
    const verseCoversAll = coversEveryWord(trimmed, index.quran);
    const person = personOf(trimmed);
    // A hadith is quoted only when it covers the question, not for one shared word.
    const hadith = searchCorpus(trimmed, sunan.length ? [...index.hadith, ...sunan] : index.hadith, kind === "ruling" ? 3 : 2, 0.75);
    if (!verses.length && !hadith.length && !chapters.length) {
      return { ok: false, error: "لم أجد نصًا مطابقًا في القرآن والتفسير الموثق. جرّب إعادة صياغة السؤال بكلمات أوضح." };
    }
    if (language !== "ar") {
      const matches = [...verses, ...hadith];
      const localized = await Promise.all(matches.map((m) => localizeReference(m, language)));
      const answer = `Here are the closest reference texts from the Quran and tafsir:\n\n${localized.map((m) => `### ${m.label}\n${m.text.trim()}`).join("\n\n---\n\n")}`;
      return { ok: true, answer, references: matches };
    }
    const wanted = verses.slice(0, VERSES_WITH_BOOKS).flatMap((verse) => booksFor(kind).map((book) => ({ book, verse })));
    const [excerpts, history, historyReached] = await Promise.all([
      Promise.all(wanted.map(async ({ book, verse }): Promise<BookExcerpt> => {
        const [, surah, ayah] = /^q(\d+):(\d+)$/.exec(verse.id) ?? [];
        const text = surah && ayah ? await loadReferenceText(book.edition, Number(surah), Number(ayah)) : "";
        return { book, verse, parts: pickExcerpts(text, trimmed, book.id === "saadi" ? 2 : 3) };
      })),
      Promise.all(chapters.map(async (chapter) => {
        const text = await readHistoryChapter(chapter);
        // A chapter is quoted only when its own text speaks of everything the question asks about.
        let score = text ? mentionsTogether(core, chapter.title, text) : 0;
        // "Who is" is answered only by a chapter that names the person in full, not one with a namesake.
        if (score && person.includes(" ")) score = namesPerson(`${chapter.title} ${text}`, person) ? Math.floor(score / 100) + 1 : 0;
        return { book: chapter.book, chapter: chapter.title, parts: score ? pickExcerpts(text, trimmed, 3, 600) : [], score, read: !!text };
      })).then((list) => {
        // The chapter named after the question leads; the candidates' own order (biographies first) settles ties.
        const answering = list.filter((h) => h.parts.length).sort((a, b) => b.score - a.score);
        // One book is quoted once, in its best place.
        const once = answering.filter((h, i) => answering.findIndex((other) => other.book.id === h.book.id) === i);
        return { reached: !list.length || list.some((h) => h.read), found: once.slice(0, HISTORY_CHAPTERS).map(({ book, chapter, parts }): HistoryExcerpt => ({ book, chapter, parts })) };
      }),
    ]).then(([e, h]) => [e, h.found, h.reached] as const);
    let reached = excerpts.filter((e) => e.parts.length);
    if (history.length && !verseCoversAll) {
      // Verses that share only a word with the question would mislead; the history books answer it.
      verses = [];
      reached = [];
    }
    if (person && !history.length && !verseCoversAll) {
      // Asked who someone is: a verse sharing one word with the name is not an answer.
      verses = [];
      reached = [];
    }
    if (!verses.length && !hadith.length && !history.length) {
      return { ok: false, error: historyReached
        ? "لم أجد لهذا السؤال ذكرًا واضحًا في القرآن والحديث وكتب السيرة والتاريخ التي بين يديّ. جرّب كتابة الاسم كاملًا أو بصيغة أخرى."
        : "تعذّر الوصول إلى كتب السيرة والتاريخ الآن. تأكد من اتصالك بالإنترنت ثم أعد المحاولة." };
    }
    const references: CorpusEntry[] = [
      ...verses,
      ...reached.map((e) => ({ id: `${e.book.id}:${e.verse.id.slice(1)}`, label: `${e.book.title} — ${shortLabel(e.verse.label)}`, text: e.parts.join("\n\n…\n\n") })),
      ...history.map((h, i) => ({ id: `history:${h.book.id}:${i}`, label: h.chapter ? `${h.book.title} — ${h.chapter}` : h.book.title, text: h.parts.join("\n\n…\n\n") })),
      ...hadith,
    ];
    return { ok: true, answer: composeAnswer(trimmed, verses, reached, hadith, kind, history), references, ...(verses.length && !reached.length ? { offline: true } : {}) };
  } catch {
    return { ok: false, error: "تعذر البحث في النصوص الموثقة داخل التطبيق. حاول مرة أخرى." };
  }
}
