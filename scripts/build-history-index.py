"""
Builds the small chapter index of the history books the Illuminated Book quotes.
The books themselves stay online (OpenITI on GitHub, pinned to a commit); the app
ships only each chapter's title with its byte position, and reads that part alone.

Usage: python3 scripts/build-history-index.py <folder with the downloaded books>
The folder holds <id>.txt for every id in src/quran/lib/history-books.ts.
"""
import json, re, sys, collections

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
    titles, starts, sizes = [], [], []
    for n, (level, title, at, body, bio) in enumerate(heads):
        end = len(data)
        for later in heads[n + 1:]:
            if later[0] <= level:
                end = later[2]
                break
        size = end - body
        if len(title) < 4 or len(title) > 90 or seen[title] > 3 or size < (min_bio if bio else min_chapter):
            continue
        titles.append(title); starts.append(body); sizes.append(min(size, CAP))
    json.dump({"t": titles, "s": starts, "n": sizes}, open(f"{OUT}/{book}.json", "w"), ensure_ascii=False, separators=(",", ":"))
    print(book, len(heads), "->", len(titles))
