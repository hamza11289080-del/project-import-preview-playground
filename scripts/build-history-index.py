"""
Builds the small chapter index of the history books the Illuminated Book quotes.
The books themselves stay online (OpenITI on GitHub, pinned to a commit); the app
ships only each chapter's title, its byte position and its most telling words (names,
places, events found in its text), and reads that part alone. A second list
(`words.json`) tells, for every uncommon word of the books, which 4 KB blocks hold it,
so a name mentioned in passing inside a chapter is still found and read in place.

Usage: python3 scripts/build-history-index.py <folder with the downloaded books>
The folder holds <id>.txt for every id in src/quran/lib/history-books.ts.
"""
import json, math, re, sys, collections

SRC = sys.argv[1]
OUT = "public/data/history"
CAP = 24000          # most bytes of one chapter the app reads
# id -> smallest chapter kept (bytes), smallest biography kept (bytes)
BOOKS = {"hisham": (300, 300), "bidaya": (400, 700), "tabari": (400, 400), "kamil": (400, 400), "dhahabi": (400, 3000)}
HEAD = re.compile(rb"^### ([|$A-Za-z_]*(?: \|)?) ?(.*)$")
NOISE = re.compile(r"PageV\d+P\d+|ms\d+|[\[\]():«»\"]|^[\s\-–\d.]+|\b[a-z]{1,3}:")

def clean(title: str) -> str:
    title = NOISE.sub(" ", title)
    title = re.sub(r"^\s*(-\s*)?(\d+\s*-\s*)?([^\s:]{1,4}:\s*)?", "", title)
    title = re.sub(r"الوفاة\s*[\d\s\-]*ه?", "", title)
    return re.sub(r"\s+", " ", title).strip(" -،.:")

MARKS = re.compile("[\u064B-\u065F\u0670\u06D6-\u06ED\u0640\uFEFF]")
OTHER = re.compile("[^\u0621-\u064A\\s]")

def normalize(text: str) -> str:
    """Same as normalizeArabic in ask-illuminated.ts (digits dropped)."""
    text = MARKS.sub("", text)
    text = re.sub("[أإآٱ]", "ا", text).replace("ة", "ه")
    text = re.sub("[ىئ]", "ي", text).replace("ؤ", "و")
    return re.sub(r"\s+", " ", OTHER.sub(" ", text)).strip()

def stem(t: str) -> str:
    """Same as stem in ask-illuminated.ts."""
    if len(t) >= 5 and t[0] in "وف": t = t[1:]
    if len(t) >= 5 and re.match("بال|كال|فال|لل", t): t = t[2 if t.startswith("لل") else 3:]
    elif len(t) >= 4 and t.startswith("ال"): t = t[2:]
    elif len(t) >= 5 and t[0] in "بلك": t = t[1:]
    if len(t) >= 5: t = re.sub("(ون|ين|ات|ها|هم|كم|نا|وا)$", "", t)
    return t

def body_words(raw: bytes):
    """Stem -> (count, commonest written form) for the part of a chapter the app reads."""
    text = raw.decode("utf-8", "ignore")
    text = "\n".join(l for l in text.split("\n") if not l.startswith("###"))
    counts, forms, names = collections.Counter(), {}, collections.Counter()
    tokens = normalize(text).split(" ")
    # People are asked about by name: "طارق بن زياد" keeps both words, "أبو لؤلؤة" keeps the second.
    for i, word in enumerate(tokens[1:-1], 1):
        if word in ("بن", "ابن") and len(tokens[i - 1]) >= 3 and len(tokens[i + 1]) >= 3 and tokens[i - 1] not in ("عبد", "ابو", "ابي"):
            names[(tokens[i - 1], "" if tokens[i + 1] in ("عبد", "ابي", "ابو") else tokens[i + 1])] += 1
        elif word in ("ابو", "ابي", "ابا") and len(tokens[i + 1]) >= 4:
            names[(tokens[i + 1], "")] += 1
    for word in tokens:
        if len(word) < 3: continue
        base = stem(word)
        if len(base) < 3: continue
        counts[base] += 1
        forms.setdefault(base, collections.Counter())[word] += 1
    return counts, forms, names

BLOCK = 4096              # bytes of a book one entry of the word list points at
MIN_BLOCKS, MAX_BLOCKS = 2, 60  # a word in one block is mostly a misprint; one in many is found through the chapters
real = {}  # book -> true size of each kept chapter, beyond the part the app reads
kept = {}  # book -> list of [title, start, size, counts, forms]
for book, (min_chapter, min_bio) in BOOKS.items():
    data = open(f"{SRC}/{book}.txt", "rb").read()
    heads = []  # (level, title, heading start, body start)
    pos = 0
    lines = data.split(b"\n")
    for i, line in enumerate(lines):
        m = HEAD.match(line)
        if m:
            mark, rest = m.group(1).decode(), m.group(2).decode("utf-8", "replace")
            if mark.startswith("NB") or "PARATEXT" in mark:
                pos += len(line) + 1
                continue
            bio = "$" in mark
            level = 9 if bio else max(1, mark.count("|"))
            title = clean(rest)
            if bio and not title:
                # Biographies of al-Dhahabi carry the name on the following line.
                name = b" ".join(l[2:] for l in lines[i + 1:i + 3] if l[:2] in (b"# ", b"~~")).decode("utf-8", "replace")
                # Drop the hadith-collection letters that precede a narrator's name ("ع", "م 4").
                name = re.sub(r"^\s*(?:-\s*)?(?:\d+\s*-\s*)?(?:(?:[خمدتنقعس]|خت|بخ|عس|سي|تم|فق|مد|كن|خد|مقرون|\d+)[:\s]+)+", "", name)
                title = clean(name.split("،")[0].split("[")[0])
                if len(title) > 60: title = title[:60].rsplit(" ", 1)[0]
            heads.append((level, title, pos, pos + len(line) + 1, bio))
        pos += len(line) + 1
    seen = collections.Counter(t for _, t, *_ in heads)
    chapters = []
    for n, (level, title, at, start, bio) in enumerate(heads):
        end = len(data)
        for later in heads[n + 1:]:
            if later[0] <= level:
                end = later[2]
                break
        size = end - start
        if len(title) < 4 or len(title) > 90 or seen[title] > 3 or size < (min_bio if bio else min_chapter):
            continue
        real.setdefault(book, []).append(size)
        size = min(size, CAP)
        chapters.append([title, start, size, *body_words(data[start:start + size])])
    kept[book] = chapters
    print(book, len(heads), "->", len(chapters))

# Words found in few chapters tell a chapter apart; words found everywhere do not.
total = sum(len(c) for c in kept.values())
spread = collections.Counter()
for chapters in kept.values():
    for _, _, _, counts, _, _ in chapters: spread.update(counts.keys())
for book, chapters in kept.items():
    words = []
    for title, start, size, counts, forms, names in chapters:
        in_title = {stem(w) for w in normalize(title).split(" ")}
        wanted = 4 if size < 3000 else 6 if size < 10000 else 9
        once = size < 2000  # in a long chapter a word said once is a passing mention
        ranked = sorted(
            ((n * math.log(total / spread[base]), base) for base, n in counts.items()
             # A word found in under four chapters is mostly a misprint or a word nobody asks with.
             if base not in in_title and 4 <= spread[base] <= total * 0.04 and (once or n >= 2)),
            reverse=True)
        chosen = [forms[base].most_common(1)[0][0] for _, base in ranked[:wanted]]
        # The people the chapter names most, each said at least twice in a long chapter.
        for (first, second), n in names.most_common(4):
            if n < (1 if once else 2): break
            for word in (first, second):
                if word and word not in chosen and stem(word) not in in_title: chosen.append(word)
        words.append(" ".join(chosen))
    json.dump({"t": [c[0] for c in chapters], "s": [c[1] for c in chapters], "n": [c[2] for c in chapters], "k": words, "e": real.get(book, [])},
              open(f"{OUT}/{book}.json", "w"), ensure_ascii=False, separators=(",", ":"))

# Every uncommon word -> the blocks of the books that hold it.
DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
def pack(n: int) -> str:
    out = ""
    while True:
        out = DIGITS[n % 62] + out
        n //= 62
        if not n: return out

import array
KUNYA = re.compile("^[ولبف]?(ابو|ابي|ابا)$")
DENSE_UP_TO, DENSE_KEPT = 800, 20  # a commoner word keeps only the blocks that dwell on it
holders, first, sizes = collections.defaultdict(lambda: array.array("I")), 0, []
for book in BOOKS:
    data = open(f"{SRC}/{book}.txt", "rb").read()
    blocks = (len(data) + BLOCK - 1) // BLOCK
    for i in range(blocks):
        # A few bytes more, so a word cut by the block's end is still whole.
        tokens = normalize(data[i * BLOCK:(i + 1) * BLOCK + 40].decode("utf-8", "ignore")).split(" ")
        for n, word in enumerate(tokens):
            base = stem(word) if len(word) >= 3 else ""
            if len(base) >= 3: holders[base].append(first + i)
            # A kunya is one name: "أبو لؤلؤة" is listed whole, apart from every other "لؤلؤة".
            if KUNYA.match(word) and n + 1 < len(tokens) and len(tokens[n + 1]) >= 3:
                holders["ابو_" + stem(tokens[n + 1])].append(first + i)
    sizes.append([book, blocks])
    first += blocks
listed, places = [], {}
for word, seen in holders.items():
    counts = collections.Counter(seen)
    if MIN_BLOCKS <= len(counts) <= MAX_BLOCKS:
        places[word] = sorted(counts)
    elif MAX_BLOCKS < len(counts) <= DENSE_UP_TO:
        dense = [block for block, n in counts.most_common(DENSE_KEPT) if n >= 2]
        if dense: places[word] = sorted(dense)
listed = sorted(places)
packed = []
for word in listed:
    before, steps = 0, []
    for block in places[word]:
        steps.append(pack(block - before))
        before = block
    packed.append(".".join(steps))
json.dump({"b": BLOCK, "books": sizes, "w": " ".join(listed), "p": " ".join(packed)},
          open(f"{OUT}/words.json", "w"), ensure_ascii=False, separators=(",", ":"))
print("words", len(listed), "blocks", first)
