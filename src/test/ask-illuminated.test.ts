import { describe, expect, it } from "vitest";
import { REFERENCE_BOOKS, composeAnswer, indexEntry, normalizeArabic, pickExcerpts, searchCorpus } from "@/quran/lib/ask-illuminated";

describe("Illuminated Book offline search", () => {
  it("normalizes Arabic diacritics and letter variants", () => {
    expect(normalizeArabic("بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ")).toBe("بسم الله الرحمن");
    expect(normalizeArabic("الصَّلَاةُ وَالزَّكَاةُ")).toBe("الصلاه والزكاه");
  });

  it("finds matching verified passages without any external API", () => {
    const sample = [
      { id: "q1:1", label: "سورة الفاتحة، الآية 1", text: "بسم الله الرحمن الرحيم" },
      { id: "q2:153", label: "سورة البقرة، الآية 153", text: "استعينوا بالصبر والصلاة إن الله مع الصابرين" },
    ].map((entry) => ({ entry, norm: normalizeArabic(`${entry.label} ${entry.text}`) }));

    const results = searchCorpus("ما فضل الصبر والصلاة؟", sample);
    expect(results[0]?.id).toBe("q2:153");
  });
});

describe("Illuminated Book on-device ranking", () => {
  const passages = [
    { id: "q1:1", label: "سورة الفاتحة، الآية 1", text: "بسم الله الرحمن الرحيم\nالتفسير الميسر: أبتدئ قراءة القرآن باسم الله" },
    { id: "q3:146", label: "سورة آل عمران، الآية 146", text: "والله يحب الصابرين\nالتفسير الميسر: والله يحب من ثبت على طاعته" },
    { id: "q26:208", label: "سورة الشعراء، الآية 208", text: "وما أهلكنا من قرية إلا لها منذرون\nالتفسير الميسر: وما أهلكنا من قرية إلا بعد إنذار" },
    { id: "q26:209", label: "سورة الشعراء، الآية 209", text: "ذكرى وما كنا ظالمين\nالتفسير الميسر: وما أهلكنا من قرية إلا بعد إنذار" },
    { id: "q2:43", label: "سورة البقرة، الآية 43", text: "وأقيموا الصلاة وآتوا الزكاة\nالتفسير الميسر: وأدوا الصلاة كاملة" },
  ];
  const index = passages.map(indexEntry);

  it("finds another form of the asked word", () => {
    expect(searchCorpus("ما فضل الصبر؟", index)[0]?.id).toBe("q3:146");
  });

  it("answers a question asked in another language", () => {
    expect(searchCorpus("What is the reward of patience?", index)[0]?.id).toBe("q3:146");
    expect(searchCorpus("Que dit le Coran sur la prière ?", index)[0]?.id).toBe("q2:43");
  });

  it("returns verses sharing one explanation only once", () => {
    const ids = searchCorpus("إهلاك قرية بعد إنذار", index).map((m) => m.id);
    expect(ids.filter((id) => id.startsWith("q26:"))).toHaveLength(1);
  });

  it("returns nothing for a question with no related passage", () => {
    expect(searchCorpus("xyz qwerty", index)).toEqual([]);
  });

  it("skips a hadith that shares only one word with the question", () => {
    const hadith = [{ id: "bukhari:1", label: "صحيح البخاري، الحديث 1", text: "إنما الأعمال بالنيات" }].map(indexEntry);
    expect(searchCorpus("النية في الأعمال", hadith, 2, 0.75)[0]?.id).toBe("bukhari:1");
    expect(searchCorpus("أعمال الحج والعمرة والطواف", hadith, 2, 0.75)).toEqual([]);
  });
});

describe("Illuminated Book answer written from references", () => {
  const verse = { id: "q2:275", label: "سورة البقرة، الآية 275 — التفسير الميسر", text: "وأحل الله البيع وحرم الربا\nالتفسير الميسر: أحل الله البيع وحرم الربا لما فيه من الظلم." };
  const book = REFERENCE_BOOKS[1];

  it("quotes the part of a long reference that speaks about the question", () => {
    const text = "الكلام على البسملة وما فيها من اللغة. [[حاشية المحقق]]\nالمسألة الثانية: الربا محرم بالإجماع وهو من الكبائر.\nثم ذكر المفسر أسماء الرواة.";
    const parts = pickExcerpts(text, "حكم الربا", 1);
    expect(parts).toEqual(["المسألة الثانية: الربا محرم بالإجماع وهو من الكبائر."]);
  });

  it("falls back to the opening of the reference when nothing matches", () => {
    expect(pickExcerpts("الفقرة الأولى.\nالفقرة الثانية.", "حكم الربا", 2)).toEqual(["الفقرة الأولى."]);
    expect(pickExcerpts("", "حكم الربا")).toEqual([]);
  });

  it("writes a summary, then each book under its own heading, then hadith", () => {
    const hadith = { id: "muslim:5", label: "صحيح مسلم، الحديث 5", text: "لعن رسول الله آكل الربا" };
    const answer = composeAnswer("ما حكم الربا؟", [verse], [{ book, verse, parts: ["الربا محرم بالإجماع."] }], [hadith]);
    const order = ["### خلاصة الجواب", "﴿وأحل الله البيع وحرم الربا﴾", "لما فيه من الظلم", `### ${book.heading} — ${book.title}`, "الربا محرم بالإجماع.", "### من الأحاديث", "لعن رسول الله آكل الربا"].map((piece) => answer.indexOf(piece));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  it("leaves out a book that could not be reached", () => {
    const answer = composeAnswer("ما حكم الربا؟", [verse], [], []);
    expect(answer).not.toContain(book.title);
    expect(answer).toContain("### خلاصة الجواب");
  });
});

import { understandQuestion } from "@/quran/lib/illuminated-question";
import { booksFor, readSunan } from "@/quran/lib/ask-illuminated";

describe("Illuminated Book question understanding", () => {
  const kindOf = (question: string) => understandQuestion(normalizeArabic(question)).kind;

  it("recognizes what kind of answer is wanted", () => {
    expect(kindOf("ما حكم الربا؟")).toBe("ruling");
    expect(kindOf("هل يجوز الجمع بين الصلاتين؟")).toBe("ruling");
    expect(kindOf("قصة موسى مع فرعون")).toBe("story");
    expect(kindOf("ما فضل الصبر؟")).toBe("virtue");
    expect(kindOf("كيف أتوب؟")).toBe("how");
    expect(kindOf("ما معنى التقوى؟")).toBe("meaning");
    expect(kindOf("الصبر")).toBe("general");
  });

  it("understands everyday dialect words", () => {
    expect(kindOf("ليش نصوم؟")).toBe("why");
    expect(kindOf("ينفع أصلي وأنا مسافر؟")).toBe("ruling");
    const index = [
      { id: "q4:23", label: "سورة النساء، الآية 23", text: "وأحل لكم ما وراء ذلكم\nالتفسير الميسر: أحكام النكاح والزواج" },
      { id: "q1:1", label: "سورة الفاتحة، الآية 1", text: "بسم الله الرحمن الرحيم\nالتفسير الميسر: أبتدئ باسم الله" },
    ].map(indexEntry);
    expect(searchCorpus("عايز اتجوز", index)[0]?.id).toBe("q4:23");
  });

  it("opens the fiqh book first for a ruling and the history books first for a story", () => {
    expect(booksFor("ruling")[0]?.id).toBe("qurtubi");
    expect(booksFor("story").map((book) => book.id).slice(0, 2)).toEqual(["ibnkathir", "tabari"]);
  });

  it("fits the opening to the question and names the sources used", () => {
    const verse = { id: "q2:275", label: "سورة البقرة، الآية 275 — التفسير الميسر", text: "وأحل الله البيع وحرم الربا\nالتفسير الميسر: أحل الله البيع وحرم الربا." };
    const ruling = composeAnswer("ما حكم الربا؟", [verse], [], []);
    expect(ruling).toContain("سؤال عن حكم شرعي");
    expect(ruling).toContain("جُمع هذا الجواب بنصّه من: القرآن الكريم، التفسير الميسر.");
    expect(ruling).toContain("فاعرض مسألتك بعينها على أهل العلم");
    expect(composeAnswer("ما فضل البيع؟", [verse], [], [])).not.toContain("أهل العلم");
  });

  it("lifts the key sentence of a long book excerpt into the highlights", () => {
    const verse = { id: "q2:275", label: "سورة البقرة، الآية 275", text: "وأحل الله البيع وحرم الربا\nالتفسير الميسر: حرم الربا." };
    const filler = "ذكر المفسر هنا وجوه القراءات وأسماء الرواة واختلاف أهل اللغة في الاشتقاق وما قاله النحاة في إعراب الآية وما نقله عن شيوخه من الأسانيد الطويلة التي لا تتعلق بالمسألة المسؤول عنها هنا بوجه من الوجوه. ".repeat(3);
    const answer = composeAnswer("ما حكم الربا؟", [verse], [{ book: REFERENCE_BOOKS[1], verse, parts: [`${filler}الربا محرم بالإجماع وهو من الكبائر.`] }], []);
    const highlights = answer.slice(answer.indexOf("### أبرز ما قاله أهل العلم"), answer.indexOf("### الأحكام الفقهية"));
    expect(highlights).toContain("الربا محرم بالإجماع وهو من الكبائر.");
    expect(highlights).not.toContain("وجوه القراءات");
  });
});

describe("Illuminated Book online hadith collections", () => {
  it("keeps only hadiths graded sahih or hasan", () => {
    const data = { hadiths: [
      { hadithnumber: 1, text: "حديث صحيح", grades: [{ name: "Al-Albani", grade: "Sahih" }] },
      { hadithnumber: 2, text: "حديث ضعيف", grades: [{ name: "Al-Albani", grade: "Daif" }] },
      { hadithnumber: 3, text: "حديث بلا حكم", grades: [] },
      { hadithnumber: 4, text: "حديث حسن", grades: [{ name: "Zubair Ali Zai", grade: "Daif" }, { name: "Al-Albani", grade: "Hasan" }] },
    ] };
    const kept = readSunan(data, { id: "abudawud", title: "سنن أبي داود" });
    expect(kept.map((h) => h.id)).toEqual(["abudawud:1", "abudawud:4"]);
    expect(kept[0]?.label).toBe("سنن أبي داود، الحديث 1 (حكم الألباني: صحيح)");
  });
});

describe("Illuminated Book history books", () => {
  it("turns a book's editing marks into plain paragraphs", async () => {
    const { cleanChapter } = await import("@/quran/lib/history-books");
    const raw = "# على ما ذكره سيف بن عمر في هذه السنة قبل فتح دمشق، وتبعه أبو\n~~جعفر بن جرير. PageV09P545\n### ||| [فصل]\n# وقال خليفة: كانت يوم الاثنين ms012\n";
    expect(cleanChapter(raw)).toBe("على ما ذكره سيف بن عمر في هذه السنة قبل فتح دمشق، وتبعه أبو جعفر بن جرير.\nوقال خليفة: كانت يوم الاثنين");
  });

  it("opens one chapter per book, best-ranked first", async () => {
    const { pickHistoryChapters } = await import("@/quran/lib/ask-illuminated");
    const chapter = (id: string, title: string) => ({ book: { id, title: id, url: "" } as never, title, start: 0, size: 1 });
    const picked = pickHistoryChapters([chapter("bidaya", "أ"), chapter("bidaya", "ب"), chapter("kamil", "ج"), chapter("tabari", "د"), chapter("dhahabi", "هـ")]);
    expect(picked.map((c) => c.title)).toEqual(["أ", "ج", "د"]);
    const person = pickHistoryChapters([chapter("kamil", "ذكر إسلام عمر بن الخطاب"), chapter("dhahabi", "عبد الله بن عمر بن الخطاب"), chapter("dhahabi", "عمر بن الخطاب بن نفيل")], 3, "عمر بن الخطاب");
    expect(person.map((c) => c.title)).toEqual(["عمر بن الخطاب بن نفيل", "ذكر إسلام عمر بن الخطاب"]);
  });

  it("lets the history books lead when no verse answers, and names them in the sources", () => {
    const history = [{ book: { id: "bidaya" as const, title: "البداية والنهاية لابن كثير" as const }, chapter: "وقعة اليرموك", parts: ["كانت وقعة اليرموك في رجب سنة خمس عشرة."] }];
    const answer = composeAnswer("متى كانت وقعة اليرموك؟", [], [], [], "story", history);
    expect(answer).toContain("وأقربه ما في البداية والنهاية لابن كثير تحت باب «وقعة اليرموك»");
    expect(answer).toContain("### من كتب السيرة والتاريخ");
    expect(answer).toContain("جُمع هذا الجواب بنصّه من: البداية والنهاية لابن كثير.");
  });

  it("does not take a word that only starts like the asked name for the name itself", async () => {
    const { coversEveryWord } = await import("@/quran/lib/ask-illuminated");
    const verses = [indexEntry({ id: "q3:33", label: "سورة آل عمران، الآية 33", text: "إن الله اصطفى آدم ونوحا وآل إبراهيم وآل عمران على العالمين\nالتفسير الميسر: فصل الخطاب" })];
    expect(coversEveryWord("من هو عمر بن الخطاب؟", verses)).toBe(false);
    expect(coversEveryWord("من هم آل عمران؟", verses)).toBe(true);
  });

  it("quotes a chapter only when its own text speaks of the whole question", async () => {
    const { mentionsTogether } = await import("@/quran/lib/ask-illuminated");
    const filler = Array.from({ length: 60 }, () => "وسار الجيش").join(" ");
    const city = `ومنع أهل لؤلؤة رئيسهم من الصعود إليها ${filler} وخرج المجوس في البحر`;
    const death = "فطعنه أبو لؤلؤة المجوسي غلام المغيرة فقتله";
    expect(mentionsTogether("من هو أبو لؤلؤة المجوسي", "ثم دخلت سنة خمس وأربعين ومائتين", city)).toBe(0);
    expect(mentionsTogether("من هو أبو لؤلؤة المجوسي", "وفاة عمر بن الخطاب", death)).toBeGreaterThan(0);
    expect(mentionsTogether("من قتل عمر بن الخطاب", "وفاة عمر بن الخطاب", death)).toBeGreaterThan(0);
    expect(mentionsTogether("من قتل عمر بن الخطاب", "إسلام عمر بن الخطاب", "وأسلم عمر وصلى عند الكعبة")).toBe(0);
    const picked = (await import("@/quran/lib/ask-illuminated")).pickHistoryChapters(["أ", "ب", "ج"].map((title) => ({ book: { id: "kamil", title: "", url: "" } as never, title, start: 0, size: 1 })), 6, "", 2);
    expect(picked.map((c) => c.title)).toEqual(["أ", "ب"]);
  });
});

describe("Illuminated Book mentions inside the history books", () => {
  it("reads the books' word list back into block numbers", async () => {
    const { unpackBlocks } = await import("@/quran/lib/history-books");
    expect(unpackBlocks("a.1.10")).toEqual([10, 11, 73]);
  });

  it("puts first the place holding more of the asked words, then the rarer word", async () => {
    const { rankBlocks } = await import("@/quran/lib/history-books");
    // Block 40 holds both asked words; 7 holds only the rare one; 90 only the common one.
    expect(rankBlocks([[7, 40], [40, 90, 200, 300]], 1000, 3)).toEqual([40, 7, 90]);
    // Neighbours of a chosen block are covered by the passage read around it.
    expect(rankBlocks([[40, 41, 60]], 1000, 3)).toEqual([40, 60]);
  });

  it("recognises a kunya in any of its cases and drops the word of origin", async () => {
    const { namesPerson, personOf, withoutOrigin } = await import("@/quran/lib/ask-illuminated");
    expect(personOf("من هو أبو لؤلؤة المجوسي؟")).toBe("ابو لولوه");
    expect(namesPerson("فطعنه أبي لؤلؤة غلام المغيرة بن شعبة", "ابو لولوه")).toBe(true);
    expect(namesPerson("وكان عنده لؤلؤة ثمينة", "ابو لولوه")).toBe(false);
    expect(withoutOrigin("من هو أبو لؤلؤة المجوسي")).toBe("من هو ابو لولوه");
  });
});
