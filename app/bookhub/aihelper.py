"""The AI helper: a model that runs on a computer at home reads the first pages of a book and says what it is.

The model is Qwen, run by Ollama (https://ollama.com) on a PC with a graphics card. Nothing here goes to the
internet: Family Hub sends a short extract of a book to the Ollama address and gets a small answer back (title,
authors, series, publisher, kind, tags, a description, and what it was unsure of).

This file is the groundwork, used from a terminal before the model is allowed near the library:

  extracts   what the model is shown: a few pages from the front, the contents page and the last page (often the
             back cover), next to what the library already says. Never the whole book. A comic or a scanned PDF
             has no words to read and is marked so.
  guides     plain-text instructions, one for every book and one per kind (aiguides/). They are the "rules" the
             model works to, and a person can read and change them.
  a trial    a spread of books is picked, a person fills in the right answers in a spreadsheet, the model is
             asked about each book, and its answers are marked against the sheet, kind by kind.

  python -m bookhub.aihelper sample --folder F       pick the trial's books and save their extracts
  python -m bookhub.aihelper sheet  --folder F       write answers.csv, the spreadsheet for the right answers
  python -m bookhub.aihelper run    --folder F --model qwen3.5:9b-q4_K_M
  python -m bookhub.aihelper score  --folder F --model qwen3.5:9b-q4_K_M

Memory: one book at a time, one model loaded at a time, and the model is told to leave the graphics card a
minute after its last book. A run stops by itself when the model did not fit on the graphics card and spilled
into the PC's ordinary memory, where it would slow everything else down (--allow-spill to carry on anyway).

The library's files and Family Hub's database are only ever read here.
"""
import argparse
import csv
import hashlib
import html
import json
import os
import random
import re
import sqlite3
import sys
import time
import zipfile
from pathlib import Path

import requests

from . import calibre, db, kinds, peek

ADDRESS = "http://127.0.0.1:11434"   # where Ollama listens on the PC it runs on
CONTEXT = 8192                       # how much the model can hold at once; bigger costs graphics memory
KEEP = "1m"                          # how long the model stays loaded after a book
SPILL_GB = 0.5                       # more of the model than this in ordinary memory stops a run
FRONT_PAGES = 4
FRONT_CHARS, CONTENTS_CHARS, BACK_CHARS = 4500, 1500, 1500
CONTENTS_WITHIN = 12                 # the contents page is looked for this near the front
READABLE = 200                       # fewer letters than this and there is nothing to read: pictures, or a scan
CONTENTS_RE = re.compile(r"^\s*(table of )?contents\b", re.I | re.M)
GUIDES = Path(__file__).with_name("aiguides")
GUIDE_FILES = {kinds.FICTION: "fiction.md", kinds.NONFICTION: "non-fiction.md", kinds.GRAPHIC: "graphic-novel.md",
               kinds.TABLETOP: "tabletop.md", kinds.UNSORTED: "unsorted.md"}
# The trial's three groups (2026-11-22): ordinary books sorted or not, graphic novels, tabletop.
GROUPS = {"books": [kinds.FICTION, kinds.NONFICTION, kinds.UNSORTED], "graphic": [kinds.GRAPHIC], "tabletop": [kinds.TABLETOP]}
COUNTS = {"books": 50, "graphic": 25, "tabletop": 50}
PASS = 0.9                           # a kind earns changes made by themselves at 9 books in 10 right
FIELDS = ["title", "authors", "series", "number", "publisher", "kind", "tags", "description"]
MARKED = ["title", "authors", "series", "number", "publisher", "kind"]  # fields a machine can mark right or wrong
# What the model must answer with. "" or [] means "the pages do not say", which is a right answer when they don't.
ANSWER = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "authors": {"type": "array", "items": {"type": "string"}},
        "series": {"type": "string"},
        "number": {"type": "string"},
        "publisher": {"type": "string"},
        "kind": {"type": "string", "enum": kinds.KINDS},
        "tags": {"type": "array", "items": {"type": "string"}},
        "new_tags": {"type": "array", "items": {"type": "string"}},
        "description": {"type": "string"},
        "unsure": {"type": "array", "items": {"type": "string", "enum": FIELDS}},
        "why": {"type": "string"},
    },
    "required": FIELDS + ["new_tags", "unsure", "why"],
}
MAX_TAGS, MAX_NEW_TAGS = 5, 2


class HelperError(Exception):
    pass


# ---------------------------------------------------------------- extracts: what the model is shown

def clean(text, limit):
    """Text as a person would read it off the page: no stray control marks, no runs of blank lines."""
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f�-]", " ", text or "")  # control marks, unknown glyphs, icon fonts
    text = re.sub(r"[ \t ]+", " ", text)
    text = re.sub(r" ?\n ?", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()[:limit]


def letters(text):
    return len(re.findall(r"[^\W\d_]", text or ""))


def pdf_parts(path):
    """{"front", "contents", "back", "pages"} from a PDF. pypdfium2 reads pages off the disk as they are asked
    for, so a 300 MB rulebook costs no more memory than a leaflet."""
    import pypdfium2 as pdfium
    parts = {"front": "", "contents": "", "back": "", "pages": 0}
    try:
        doc = pdfium.PdfDocument(str(path))
    except Exception:  # encrypted, damaged or not really a PDF
        return parts

    def page(number):
        try:
            textpage = doc[number].get_textpage()
            return textpage.get_text_range(0, textpage.count_chars()) if textpage.count_chars() else ""
        except Exception:  # one bad page; the next may still say
            return ""

    try:
        total = parts["pages"] = len(doc)
        front = [page(number) for number in range(min(FRONT_PAGES, total))]
        parts["front"] = clean("\n\n".join(text for text in front if text.strip()), FRONT_CHARS)
        for number in range(len(front), min(CONTENTS_WITHIN, total)):  # a contents page among the front pages is already in
            text = page(number)
            if CONTENTS_RE.search(text[:600]):
                parts["contents"] = clean(text, CONTENTS_CHARS)
                break
        if total > FRONT_PAGES:
            parts["back"] = clean(page(total - 1), BACK_CHARS)
    finally:
        doc.close()
    return parts


def epub_parts(path):
    """The same from an EPUB: its opening chapters, and the blurb its own details carry."""
    parts = {"front": "", "contents": "", "back": "", "pages": 0}
    try:
        parts["front"] = clean("\n".join(peek.epub_text(path, FRONT_CHARS)), FRONT_CHARS)
        with zipfile.ZipFile(path) as epub:
            opf = next((name for name in epub.namelist() if name.lower().endswith(".opf")), None)
            found = re.search(r"<dc:description[^>]*>(.*?)</dc:description>", epub.read(opf)[:400000].decode("utf-8", "replace"),
                              re.I | re.S) if opf else None
        if found:  # the blurb is a web page folded inside the details: "&lt;p&gt;On bookshelves around the world..."
            parts["back"] = clean(calibre.strip_html(html.unescape(found.group(1))), BACK_CHARS)
    except (peek.PeekError, zipfile.BadZipFile, OSError, KeyError):
        pass  # a busted file has nothing to show; what the library says about it still goes to the model
    return parts


def extract(library, book, facts=None):
    """Everything the model is shown about one library entry. ``facts`` is what Family Hub's sorter decided
    ({"kind", "role", "origin"}); a book it hasn't seen is Unsorted."""
    facts = facts or {}
    fmt = peek.pick(peek.own(book))
    path = peek.file_of(library, book, fmt)
    parts = {"front": "", "contents": "", "back": "", "pages": 0}
    if path and fmt == "PDF":
        parts = pdf_parts(path)
    elif path and fmt == "EPUB":
        parts = epub_parts(path)
    return {
        "id": book["id"], "key": book["key"], "kind": facts.get("kind") or kinds.UNSORTED, "role": facts.get("role") or "",
        "title": book["title"], "authors": list(book["authors"]), "series": book.get("own_series") or "",
        "number": _number(book.get("series_index")) if book.get("own_series") else "", "publisher": book.get("publisher") or "",
        "tags": list(book.get("raw_tags") or []), "has_description": len(book.get("synopsis") or "") > 20,
        "format": fmt or "", "file": Path(peek.own(book).get(fmt, "")).name if fmt else "", "folder": facts.get("origin") or "",
        "pages": parts["pages"], "front": parts["front"], "contents": parts["contents"], "back": parts["back"],
        # nothing to read means a comic, a card deck or a scan: those wait for the pass that looks at pictures
        "readable": letters(parts["front"]) + letters(parts["contents"]) + letters(parts["back"]) >= READABLE,
    }


def _number(value):
    """A series number as it is written: 3, not 3.0."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return str(value or "").strip()
    return str(int(number)) if number == int(number) else str(number)


def hub_facts(db_path):
    """{book key: {"kind", "role", "origin"}} from Family Hub's own database, opened for reading only."""
    if not db_path or not Path(db_path).is_file():
        return {}
    con = sqlite3.connect("file:%s?mode=ro" % Path(db_path).as_posix(), uri=True, timeout=30)
    try:
        facts = {key: {"kind": kind, "role": role or "", "origin": ""} for key, kind, role in con.execute("SELECT book_key, kind, role FROM book_kind")}
        for key, origin in con.execute("SELECT book_key, origin FROM sort_verdicts"):
            facts.setdefault(key, {"kind": "", "role": "", "origin": ""})["origin"] = origin or ""
        return facts
    except sqlite3.Error:
        return {}  # an older database without these tables: every book is simply Unsorted
    finally:
        con.close()


# ---------------------------------------------------------------- guides and the question put to the model

def allowed_tags(kind, folder=GUIDES):
    """The tags the model may put on a book of this kind (aiguides/tags.json). An Unsorted book could turn out
    to be any kind, so it may use them all. [] when there is no list: then the model gives no tags."""
    try:
        lists = json.loads((Path(folder) / "tags.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    names = lists.get(kind) if kind != kinds.UNSORTED else [tag for one in kinds.KINDS for tag in lists.get(one) or []]
    return list(dict.fromkeys(tag for tag in names or [] if isinstance(tag, str) and tag.strip()))


def guide(kind, folder=GUIDES):
    """The instructions for a book of this kind: the ones for every book, the kind's own, then its tags."""
    folder = Path(folder)
    texts = []
    for name in ("common.md", GUIDE_FILES.get(kind, "")):
        if name and (folder / name).is_file():
            texts.append((folder / name).read_text(encoding="utf-8").strip())
    if not texts:
        raise HelperError("There are no guides in %s." % folder)
    tags = allowed_tags(kind, folder)
    texts.append("TAGS YOU MAY USE (at most %d): %s" % (MAX_TAGS, "; ".join(tags)) if tags else "There is no tag list: give [] for tags.")
    return "\n\n".join(texts)


def answer_form(tags):
    """The form the model must answer in, with its tags held to the list: it cannot make one up."""
    form = json.loads(json.dumps(ANSWER))
    form["properties"]["tags"] = ({"type": "array", "maxItems": MAX_TAGS, "items": {"type": "string", "enum": list(tags)}} if tags
                                  else {"type": "array", "maxItems": 0, "items": {"type": "string"}})
    form["properties"]["new_tags"]["maxItems"] = MAX_NEW_TAGS
    return form


def version(text):
    """A short name for exactly this wording of a guide, kept with every answer it produced."""
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:10]


def question(shown):
    """One book's extract, laid out for the model to read."""
    said = [("Title", shown["title"]), ("Authors", ", ".join(shown["authors"])), ("Series", " ".join(filter(None, [shown["series"], shown["number"]]))),
            ("Publisher", shown["publisher"]), ("Tags", ", ".join(shown["tags"])), ("File name", shown["file"]),
            ("Arrived in folder", shown["folder"]), ("Sorted as", " / ".join(filter(None, [shown["kind"], shown["role"]]))),
            ("Pages", str(shown["pages"] or ""))]
    lines = ["WHAT THE LIBRARY SAYS NOW (often wrong: a file name for a title, a user name for an author)"]
    lines += ["%s: %s" % (label, value) for label, value in said if value]
    for label, key in (("FIRST PAGES", "front"), ("CONTENTS PAGE", "contents"), ("LAST PAGE OR BLURB", "back")):
        if shown[key]:
            lines += ["", label, shown[key]]
    if not shown["readable"]:
        lines += ["", "This book has no words that can be read here (pictures or a scan). Go by its file name and folder."]
    return "\n".join(lines)


# ---------------------------------------------------------------- Ollama

def ask(model, system, user, address=ADDRESS, tags=(), think=False, context=CONTEXT, keep=KEEP, timeout=600):
    """Put one question to a model. ``tags`` are the only tags it may answer with.
    -> (its answer as a dict, {"seconds", "words_in", "words_out"})."""
    body = {"model": model, "stream": False, "format": answer_form(tags), "think": think, "keep_alive": keep,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            # temperature 0: the same book gets the same answer every time, so a trial can be repeated
            "options": {"temperature": 0, "num_ctx": context}}
    try:
        reply = requests.post(address.rstrip("/") + "/api/chat", json=body, timeout=timeout)
    except requests.RequestException as exc:
        raise HelperError("Ollama could not be reached at %s: %s" % (address, str(exc)[:150]))
    if reply.status_code != 200:
        raise HelperError("Ollama said no (%s): %s" % (reply.status_code, reply.text[:200]))
    data = reply.json()
    try:
        answer = json.loads(data["message"]["content"])
    except (KeyError, TypeError, ValueError):
        raise HelperError("The model's answer could not be read: %s" % str(data.get("message"))[:200])
    if not isinstance(answer, dict):
        raise HelperError("The model's answer was not a set of details.")
    return tidy(answer, tags), {"seconds": round((data.get("total_duration") or 0) / 1e9, 1),
                                "words_in": data.get("prompt_eval_count") or 0, "words_out": data.get("eval_count") or 0}


def tidy(answer, allowed=None):
    """An answer with every field present and of the right shape, whatever the model sent. With ``allowed``,
    a tag that is not on the list is moved to new_tags: a suggestion for a person, never a tag on the book."""
    def text(value):
        return re.sub(r"\s+", " ", str(value if value is not None else "")).strip()

    def many(value):
        value = value if isinstance(value, list) else ([value] if value else [])
        return list(dict.fromkeys(text(item) for item in value if text(item)))

    # "Wordware Publishing, Inc." is "Wordware Publishing": a small model forgets, so the ending is cut here
    def company(name):
        return re.sub(r"(,|\s)+(inc|llc|ltd|l\.l\.c|co|corp|gmbh|plc)\.?$", "", name, flags=re.I).strip(" ,")

    publisher = company(text(answer.get("publisher")))
    tags, new_tags = many(answer.get("tags")), many(answer.get("new_tags"))
    if allowed is not None:
        proper = {tag.lower(): tag for tag in allowed}
        new_tags += [tag for tag in tags if tag.lower() not in proper and tag not in new_tags]
        tags = list(dict.fromkeys(proper[tag.lower()] for tag in tags if tag.lower() in proper))[:MAX_TAGS]  # "fantasy" and "Fantasy" are one tag
        new_tags = [tag for tag in new_tags if tag.lower() not in proper][:MAX_NEW_TAGS]
    # the same for a publisher standing in as author: "Paizo Inc." is "Paizo"
    return {"title": text(answer.get("title")), "authors": [company(name) for name in many(answer.get("authors"))], "series": text(answer.get("series")),
            "number": _number(answer.get("number")), "publisher": publisher, "kind": text(answer.get("kind")),
            "tags": tags, "new_tags": new_tags, "description": text(answer.get("description")),
            "unsure": [field for field in many(answer.get("unsure")) if field in FIELDS], "why": text(answer.get("why"))}


def loaded(address=ADDRESS):
    """The models Ollama has in memory now: [{"name", "gb", "spilled_gb"}]. spilled_gb is the part that did not
    fit on the graphics card and sits in the PC's ordinary memory."""
    try:
        reply = requests.get(address.rstrip("/") + "/api/ps", timeout=10)
        models = reply.json().get("models") or []
    except (requests.RequestException, ValueError):
        return []
    return [{"name": model.get("name") or "", "gb": round((model.get("size") or 0) / 1e9, 1),
             "spilled_gb": round(max(0, (model.get("size") or 0) - (model.get("size_vram") or 0)) / 1e9, 1)} for model in models]


def unload(model, address=ADDRESS):
    """Tell Ollama to let go of a model now, giving its memory back."""
    try:
        requests.post(address.rstrip("/") + "/api/generate", json={"model": model, "keep_alive": 0}, timeout=30)
    except requests.RequestException:
        pass  # it leaves by itself after KEEP anyway


# ---------------------------------------------------------------- the trial: picking books

def spread(books, count, bucket, rng):
    """``count`` books taken turn about from each bucket, so 25 tabletop books are not 25 Pathfinder pawn sets."""
    buckets = {}
    for book in books:
        buckets.setdefault(bucket(book), []).append(book)
    for members in buckets.values():
        rng.shuffle(members)
    order = sorted(buckets)
    rng.shuffle(order)
    picked = []
    while len(picked) < count and any(buckets.values()):
        for name in order:
            if buckets[name] and len(picked) < count:
                picked.append(buckets[name].pop())
    return picked


def pick_sample(books, facts, counts=None, seed=1, skip=()):
    """{group: [book]} for a trial. Ordinary books are spread over Fiction, Non-fiction and Unsorted; tabletop
    books over the folders they arrived in (one per game and edition, near enough). The same seed picks the same
    books; ``skip`` leaves out ids already used, so the books a guide's examples came from are never marked."""
    rng = random.Random(seed)
    skip = set(skip)

    def kind_of(book):
        return (facts.get(book["key"]) or {}).get("kind") or kinds.UNSORTED

    def folder_of(book):
        origin = (facts.get(book["key"]) or {}).get("origin") or ""
        return "/".join(origin.replace("\\", "/").split("/")[:2])

    picked = {}
    for group, count in (counts or COUNTS).items():
        mine = [book for book in books if kind_of(book) in GROUPS[group] and book["id"] not in skip and peek.pick(peek.own(book))]
        picked[group] = spread(sorted(mine, key=lambda book: book["id"]), count, folder_of if group == "tabletop" else kind_of, rng)
    return picked


# ---------------------------------------------------------------- the trial: files in its folder

def read_lines(path):
    path = Path(path)
    if not path.is_file():
        return []
    with path.open(encoding="utf-8") as lines:
        return [json.loads(line) for line in lines if line.strip()]


def add_line(path, record):
    with Path(path).open("a", encoding="utf-8") as lines:
        lines.write(json.dumps(record, ensure_ascii=False) + "\n")


SHEET = ["id", "group", "file", "library title", "library authors", "title", "authors", "series", "number", "publisher",
         "kind", "tags", "description", "notes"]


def write_sheet(path, sample, drafts=None):
    """The spreadsheet for the right answers: one row a book. Authors and tags are split with "; ". ``drafts``
    ({id: answer}) fills the answer columns in for a person to check instead of type."""
    drafts = drafts or {}
    with Path(path).open("w", encoding="utf-8-sig", newline="") as out:  # utf-8-sig: Excel then reads accents properly
        sheet = csv.DictWriter(out, fieldnames=SHEET)
        sheet.writeheader()
        for shown in sample:
            draft = drafts.get(shown["id"]) or {}
            sheet.writerow({"id": shown["id"], "group": shown["group"], "file": shown["file"], "library title": shown["title"],
                            "library authors": "; ".join(shown["authors"]), "title": draft.get("title", ""),
                            "authors": "; ".join(draft.get("authors") or []), "series": draft.get("series", ""),
                            "number": draft.get("number", ""), "publisher": draft.get("publisher", ""),
                            "kind": draft.get("kind", ""), "tags": "; ".join(draft.get("tags") or []),
                            "description": draft.get("description", ""), "notes": draft.get("notes", "")})


def read_sheet(path):
    """{id: the right answer} from the spreadsheet. A row with no kind filled in has not been checked yet and
    is left out, so a half-done sheet marks only the books a person has got to."""
    key = {}
    with Path(path).open(encoding="utf-8-sig", newline="") as lines:
        for row in csv.DictReader(lines):
            if not (row.get("kind") or "").strip():
                continue
            key[int(row["id"])] = tidy({"title": row.get("title"), "authors": _split(row.get("authors")), "series": row.get("series"),
                                        "number": row.get("number"), "publisher": row.get("publisher"), "kind": row.get("kind"),
                                        "tags": _split(row.get("tags")), "description": row.get("description")})
    return key


def _split(text):
    return [part.strip() for part in re.split(r"[;\n]", text or "") if part.strip()]


def run_file(folder, model):
    return Path(folder) / ("answers-%s.jsonl" % re.sub(r"[^A-Za-z0-9.]+", "-", model).strip("-"))


def run(folder, model, address=ADDRESS, guides=GUIDES, allow_spill=False, limit=None, say=print):
    """Ask ``model`` about every book in the folder's sample, one at a time, adding each answer to its own file.
    Stopped part-way, it carries on from where it got to. -> how many books were asked about this time."""
    sample = read_lines(Path(folder) / "sample.jsonl")
    if not sample:
        raise HelperError("There is no sample in %s yet." % folder)
    out = run_file(folder, model)
    done = {(record["id"], record.get("guide")) for record in read_lines(out) if not record.get("error")}
    asked = 0
    try:
        for shown in sample:
            if limit is not None and asked >= limit:
                break
            # A comic or a scan has no words to read, but its file name and folder often say plenty
            # ("Cherry Magic! v03 (2021) (Digital).cbz"), so it is asked about too and marked apart.
            system = guide(shown["kind"], guides)
            if (shown["id"], version(system)) in done:
                continue
            record = {"id": shown["id"], "group": shown["group"], "readable": bool(shown["readable"]), "model": model,
                      "guide": version(system), "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
            try:
                record["answer"], took = ask(model, system, question(shown), address=address, tags=allowed_tags(shown["kind"], guides))
                record.update(took)
            except HelperError as exc:
                record["error"] = str(exc)
            add_line(out, record)
            asked += 1
            say("%3d  %-9s %5.1fs  %s" % (asked, shown["group"], record.get("seconds", 0), record.get("error") or record["answer"]["title"][:70]))
            if record.get("error", "").startswith("Ollama could not be reached"):
                raise HelperError(record["error"])
            if asked == 1 and not allow_spill:
                spilled = next((entry["spilled_gb"] for entry in loaded(address) if entry["name"].split(":")[0] == model.split(":")[0]), 0)
                if spilled > SPILL_GB:
                    raise HelperError("Stopped: %.1f GB of %s did not fit on the graphics card and is in the PC's ordinary memory. "
                                      "Close what is using the card, pick a smaller model, or run again with --allow-spill." % (spilled, model))
    finally:
        if asked:
            unload(model, address)  # hand the graphics card back straight away, finished or not
    return asked


# ---------------------------------------------------------------- the trial: marking

def plain(text):
    """Words only, lower case, for telling whether two titles or names are the same."""
    text = re.sub(r"[’'`]", "", (text or "").lower())
    text = re.sub(r"[^\w]+", " ", text, flags=re.U)
    return re.sub(r"^(the|a|an) ", "", text.strip())


def same(field, said, right):
    """Is the model's answer for one field the right one? Blank against blank is right: it admitted not knowing."""
    if field == "authors":
        mine, theirs = {plain(name) for name in said}, {plain(name) for name in right}
        # a game book with many writers: the sheet may list the first few, and naming them all is fine (2026-11-22)
        return mine == theirs or (bool(theirs) and theirs < mine)
    if field == "number":
        return _number(said) == _number(right)
    if field == "publisher":  # "Wordware Publishing" and "Wordware" are one house
        return re.sub(r" (publishing|publishers|publications)$", "", plain(said)) == re.sub(r" (publishing|publishers|publications)$", "", plain(right))
    if field == "title" and ":" in said and ":" not in right and plain(said.split(":")[0]) == plain(right):
        return True  # the sheet has "Homo Deus" and the model its subtitle too: one title. "Clanbook: Ravnos" is still marked whole
    # Otherwise titles are marked strictly: "Bestiary" is not "Bestiary 2".
    return plain(said) == plain(right)


def mark(answer, right):
    """One book's marks: {field: "right" | "wrong" | "invented"}. Invented is the worst kind of wrong: the right
    answer was blank (the pages don't say) and the model filled it in anyway."""
    marks = {}
    for field in MARKED:
        stands_in = (field == "authors" and not right["authors"] and answer["kind"] == kinds.TABLETOP and answer["publisher"]
                     and [plain(name) for name in answer["authors"]] == [plain(answer["publisher"])])
        if same(field, answer[field], right[field]) or stands_in:  # a game aid nobody is credited for: its publisher is its author
            marks[field] = "right"
        else:
            marks[field] = "invented" if not right[field] else "wrong"
    return marks


def score(folder, model):
    """Mark a model's answers against the spreadsheet. -> {group: {...}} with, for each group, how many books
    were marked, the share with title and authors both right (what the 9-in-10 rule looks at), the share right
    for every field, how often it invented, and how often it was wrong without saying it was unsure."""
    key = read_sheet(Path(folder) / "answers.csv")
    latest = {}
    for record in read_lines(run_file(folder, model)):
        if not record.get("error"):
            latest[record["id"]] = record  # a later run with a newer guide replaces the earlier answer
    results = {}
    for book_id, record in sorted(latest.items()):
        if book_id not in key:
            continue
        answer, right = dict(tidy(record["answer"]), why=record["answer"].get("why", "")), key[book_id]  # tidied by today's rules
        marks = mark(answer, right)
        group = results.setdefault(record["group"], {"books": 0, "both": 0, "fields": {field: 0 for field in MARKED}, "invented": 0,
                                                     "sure_and_wrong": 0, "tags_kept": [], "tags_found": [], "no_description": 0,
                                                     "seconds": [], "misses": [], "wordless": 0, "wordless_both": 0})
        group["books"] += 1
        group["both"] += marks["title"] == "right" and marks["authors"] == "right"
        if not record.get("readable", True):  # judged from its file name alone
            group["wordless"] += 1
            group["wordless_both"] += marks["title"] == "right" and marks["authors"] == "right"
        for field in MARKED:
            group["fields"][field] += marks[field] == "right"
        group["invented"] += sum(1 for field in MARKED if marks[field] == "invented")
        missed = [field for field in MARKED if marks[field] != "right"]
        group["sure_and_wrong"] += sum(1 for field in missed if field not in answer["unsure"])
        said, wanted = {plain(tag) for tag in answer["tags"]}, {plain(tag) for tag in right["tags"]}
        if said:
            group["tags_kept"].append(len(said & wanted) / len(said))    # of the tags it gave, how many were wanted
        if wanted:
            group["tags_found"].append(len(said & wanted) / len(wanted))  # of the tags wanted, how many it gave
        group["no_description"] += not answer["description"]
        group["seconds"].append(record.get("seconds") or 0)
        if missed:
            group["misses"].append({"id": book_id, "fields": {field: {"said": answer[field], "right": right[field], "mark": marks[field]}
                                                              for field in missed}, "why": answer["why"]})
    for group in results.values():
        group["share"] = round(group["both"] / group["books"], 2)
        group["passes"] = group["share"] >= PASS
    return results


def report(results, say=print):
    def share(values):
        return "%3d%%" % round(100 * sum(values) / len(values)) if values else "   -"

    for name, group in results.items():
        books = group["books"]
        say("\n%s: %d books marked. Title and authors both right: %d%% (%s 9 in 10)."
            % (name.upper(), books, round(group["share"] * 100), "passes" if group["passes"] else "below"))
        if group["wordless"]:
            say("  of those, %d had no words to read (a comic or a scan, judged by its file name): %d right."
                % (group["wordless"], group["wordless_both"]))
        say("  right, field by field: " + ", ".join("%s %d%%" % (field, round(100 * group["fields"][field] / books)) for field in MARKED))
        say("  invented an answer the pages don't give: %d times. Wrong without saying it was unsure: %d times."
            % (group["invented"], group["sure_and_wrong"]))
        say("  tags it gave that were wanted: %s. Wanted tags it found: %s. No description: %d books."
            % (share(group["tags_kept"]), share(group["tags_found"]), group["no_description"]))
        say("  about %.0f seconds a book." % (sum(group["seconds"]) / max(1, len(group["seconds"]))))
        for miss in group["misses"]:
            for field, detail in miss["fields"].items():
                say("    book %s, %s (%s): said %r, right is %r" % (miss["id"], field, detail["mark"], detail["said"], detail["right"]))


# ---------------------------------------------------------------- inside Family Hub: the nightly reader
#
# Agreed 2026-11-22. Every book is read once. What happens to an answer:
#
#   title and authors   changed by themselves only for kinds that passed the trial (ordinary books: 96%), and only
#                       when a second voice agrees: the catalogue match Identify found (identify.py). Otherwise
#                       the answer waits in the review queue as a suggestion, marked as the AI's, with its reason.
#   description         written by itself into an EMPTY description for kinds that passed, with a last line saying
#                       which model wrote it. A description that exists is never touched.
#   tags                suggestions only for now: in the trial about 6 in 10 were ones a person wanted.
#
# A book a person confirmed, or marked right as it is, keeps its title and authors whatever the model thinks.
# Everything shown to the model and everything it said is kept (ai_learnings), with what a person finally
# settled on, so the next model can be tested against it and given books like this one as examples.

READ, SUGGESTED, APPLIED, NOTHING, COULD_NOT = "read", "suggested", "applied", "nothing", "could not tell"
AUTO_KINDS = [kinds.FICTION, kinds.NONFICTION, kinds.UNSORTED]  # the trial's "ordinary books", the only group to pass
ORDER = [kinds.FICTION, kinds.NONFICTION, kinds.UNSORTED, kinds.GRAPHIC, kinds.TABLETOP]
# host.docker.internal is "the PC this container runs on": right while Ollama and Family Hub share a machine
DEFAULTS = {"on": False, "paused": False, "address": "http://host.docker.internal:11434", "model": "qwen3.5:9b-q4_K_M", "start": 23, "end": 7}
REST_AWAY, REST_BUSY = 10 * 60, 30 * 60   # seconds to leave Ollama alone when it is off, or when the graphics card is taken
EXAMPLES = 2


def credit(model):
    """The line under a description the model wrote, so nobody takes it for the publisher's."""
    return "AI generated by Qwen (%s)" % model if model.lower().startswith("qwen") else "AI generated by %s" % model


class Helper:
    def __init__(self, hub):
        self.hub = hub
        self._rest_until = 0     # do not call Ollama before this time
        self._checked = False    # has this stretch of reading checked the model fitted on the graphics card?

    # ----------------------------------------------------------- settings

    def settings(self):
        saved = json.loads(db.kv_get(self.hub.con(), "ai:settings") or "{}")
        return {name: saved.get(name, default) for name, default in DEFAULTS.items()}

    def save(self, data):
        now = self.settings()
        for name in ("on", "paused"):
            if isinstance(data.get(name), bool):
                now[name] = data[name]
        for name in ("address", "model"):
            if isinstance(data.get(name), str) and data[name].strip():
                now[name] = data[name].strip()[:200]
        for name in ("start", "end"):
            if isinstance(data.get(name), int) and not isinstance(data[name], bool) and 0 <= data[name] <= 23:
                now[name] = data[name]
        if not re.match(r"^https?://[^\s/]+(:\d+)?/?$", now["address"]):
            raise HelperError("The address should look like http://192.168.1.20:11434")
        db.kv_set(self.hub.con(), "ai:settings", json.dumps(now))
        self._rest_until, self._checked = 0, False
        return now

    def in_hours(self, hour=None):
        """Is it inside the hours the PC is free? 23 to 7 runs over midnight; the same hour twice means all day."""
        settings = self.settings()
        hour = time.localtime().tm_hour if hour is None else hour
        start, end = settings["start"], settings["end"]
        return start == end or (start <= hour < end if start < end else hour >= start or hour < end)

    # ----------------------------------------------------------- which books, and reading one

    def _rows(self):
        return {row["book_id"]: row for row in self.hub.con().execute("SELECT book_id, status, model FROM ai_learnings")}

    def pending(self):
        """Books not read yet: ordinary books first, then graphic novels, then game books (the agreed order)."""
        read, kind_of = self._rows(), self.hub.kind_index()
        waiting = [book for book in self.hub.library.books() if book["id"] not in read and book["own_formats"]]
        return sorted(waiting, key=lambda book: (ORDER.index(kind_of.get(book["key"]) or kinds.UNSORTED), book["id"]))

    def _facts(self, book):
        kind = self.hub.kind_index().get(book["key"]) or kinds.UNSORTED
        row = self.hub.con().execute("SELECT origin FROM sort_verdicts WHERE book_key=?", (book["key"],)).fetchone()
        role = self.hub.con().execute("SELECT role FROM book_kind WHERE book_key=?", (book["key"],)).fetchone()
        return {"kind": kind, "role": (role["role"] if role else "") or "", "origin": (row["origin"] if row else "") or ""}

    def examples(self, kind, skip=None):
        """A few books of this kind a person settled, as worked examples: this library's own way of doing things."""
        rows = self.hub.con().execute("SELECT book_id, shown, accepted FROM ai_learnings WHERE kind=? AND accepted<>'' "
                                      "ORDER BY corrected DESC, at DESC LIMIT ?", (kind, EXAMPLES + 1)).fetchall()
        lines = []
        for row in rows:
            if row["book_id"] == skip or len(lines) >= EXAMPLES:
                continue
            shown, accepted = json.loads(row["shown"]), json.loads(row["accepted"])
            lines.append("Library says: title %s, authors %s, file %s.\nAnswer: title %s, authors %s, series %s, number %s, publisher %s."
                         % tuple(json.dumps(value, ensure_ascii=False) for value in (
                             shown.get("title", ""), shown.get("authors", []), shown.get("file", ""), accepted.get("title", ""),
                             accepted.get("authors", []), accepted.get("series", ""), accepted.get("number", ""), accepted.get("publisher", ""))))
        return "EXAMPLES A PERSON CONFIRMED IN THIS LIBRARY\n\n" + "\n\n".join(lines) if lines else ""

    def read(self, book, settings=None):
        """Ask the model about one book. -> (what it was shown, its answer, the guide's version). Nothing is changed."""
        settings = settings or self.settings()
        shown = extract(self.hub.library, book, self._facts(book))
        system = guide(shown["kind"])
        examples = self.examples(shown["kind"], skip=book["id"])
        answer, _ = ask(settings["model"], system + ("\n\n" + examples if examples else ""), question(shown),
                        address=settings["address"], tags=allowed_tags(shown["kind"]))
        return shown, answer, version(system)

    # ----------------------------------------------------------- what to do with an answer

    def _second_voice(self, book, answer):
        """Does the catalogue match Identify found say the same title and authors? (identify.py)"""
        row = self.hub.con().execute("SELECT best FROM identities WHERE book_id=?", (book["id"],)).fetchone()
        best = json.loads(row["best"] or "{}") if row else {}
        return bool(best.get("title") and best.get("authors")
                    and same("title", answer["title"], best["title"]) and same("authors", answer["authors"], best["authors"]))

    def _locked(self, book):
        """A person already said what this book is: its title and authors are theirs."""
        return str(book["id"]) in self.hub.bookfix._ok() or book["id"] in self.hub.review._reviewed()

    def wants(self, book, answer):
        """{field: new value} the answer would change on the library entry, leaving out what it was unsure of."""
        wants = {}
        if answer["title"] and "title" not in answer["unsure"] and not same("title", answer["title"], book["title"]) \
                and plain(answer["title"]) != plain(book["title"]):
            wants["title"] = answer["title"]
        if answer["authors"] and "authors" not in answer["unsure"] and not same("authors", book["authors"], answer["authors"]):
            wants["authors"] = answer["authors"]
        if answer["series"] and "series" not in answer["unsure"] and plain(answer["series"]) != plain(book.get("own_series") or ""):
            wants["series"], wants["number"] = answer["series"], answer["number"]
        if answer["publisher"] and "publisher" not in answer["unsure"] and not book.get("publisher"):
            wants["publisher"] = answer["publisher"]
        if answer["tags"]:
            have = {tag.lower() for tag in book.get("raw_tags") or []}
            new = [tag for tag in answer["tags"] if tag.lower() not in have]
            if new:
                wants["tags"] = new
        if answer["description"] and not (book.get("synopsis") or "").strip():
            wants["description"] = answer["description"]
        return wants

    def decide(self, book, shown, answer, guide_version, settings, run):
        """Carry out what was agreed for one answer, and keep it. -> the status it was filed under."""
        wants, why, applied = self.wants(book, answer), answer["why"], []
        locked = self._locked(book)
        if locked:
            wants.pop("title", None), wants.pop("authors", None)
        passed = shown["kind"] in AUTO_KINDS and not self.hub.bookfix.ready()
        if passed and ("title" in wants or "authors" in wants) and self._second_voice(book, answer):
            before = {"title": book["title"], "authors": list(book["authors"])}
            after = {"title": wants.get("title", book["title"]), "authors": wants.get("authors", list(book["authors"]))}
            try:
                self.hub.bookfix.apply(book["id"], after["title"], after["authors"], publisher=wants.get("publisher", ""))
                self._log(run, book["id"], "details", before, after, "The AI and a catalogue agree. " + why)
                applied.append("details")
                for field in ("title", "authors", "publisher"):
                    wants.pop(field, None)
            except Exception as exc:  # FixError, or the library manager away: it stays a suggestion
                why += " It could not be written by itself: %s" % exc
        if passed and "description" in wants:
            try:
                self._describe(book["id"], wants["description"], settings["model"])
                self._log(run, book["id"], "description", {"description": ""}, {"description": wants["description"]}, credit(settings["model"]))
                applied.append("description")
                wants.pop("description")
            except Exception as exc:
                why += " The description could not be written: %s" % exc
        if not answer["title"] and not shown["readable"]:
            status = COULD_NOT
        elif set(wants) - {"tags"}:
            status = SUGGESTED  # tags alone do not put a book in the queue: they are the model's weakest answer, and 2,000 books have some
        elif wants and not applied:
            status = NOTHING
        else:
            status = APPLIED if applied else NOTHING
        fresh = self.hub.library.get(book["id"]) or book  # its key changes with its title
        con = self.hub.con()
        con.execute("INSERT OR REPLACE INTO ai_learnings(book_id, book_key, kind, shown, answer, model, guide, status, accepted, corrected, at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                    (book["id"], fresh["key"], shown["kind"], json.dumps(shown, ensure_ascii=False), json.dumps(dict(answer, why=why), ensure_ascii=False),
                     settings["model"], guide_version, status, "", 0, db.now()))
        con.commit()
        return status

    def _describe(self, book_id, text, model):
        """Write a description into an entry that has none, signed by the model, after a copy of the library's database."""
        self.hub.duplicates.backup()
        self.hub.manager.set_field(book_id, "synopsis", "<p>%s</p><p><em>%s</em></p>" % (html.escape(text), html.escape(credit(model))))
        self.hub.library.refresh(force=True)

    def _log(self, run, book_id, what, before, after, why):
        con = self.hub.con()
        con.execute("INSERT INTO ai_log(at, run, book_id, what, before, after, why) VALUES(?,?,?,?,?,?,?)",
                    (db.now(), run, book_id, what, json.dumps(before, ensure_ascii=False), json.dumps(after, ensure_ascii=False), why))
        con.commit()

    # ----------------------------------------------------------- the job

    def state(self):
        """Why the reader is or is not working right now, in words for the Admin page."""
        settings = self.settings()
        if not settings["on"]:
            return "off"
        if settings["paused"]:
            return "paused"
        if time.time() < self._rest_until:
            return "resting"
        return "reading" if self.in_hours() else "waiting for %d:00" % settings["start"]

    def run(self, limit=6, force=False):
        """Read a few books, inside the hours set and while Ollama has the graphics card. ``force`` is Run now:
        the hours are ignored, the pause and the rests are not. -> [(book id, status)]"""
        settings = self.settings()
        if not settings["on"] or settings["paused"] or time.time() < self._rest_until or not (force or self.in_hours()):
            self._checked = False
            return []
        run_name, done = time.strftime("%Y-%m-%d", time.localtime(time.time() - 12 * 3600)), []  # one night is one run, either side of midnight
        for book in self.pending()[:limit]:
            try:
                shown, answer, guide_version = self.read(book, settings)
            except HelperError as exc:
                self._rest_until = time.time() + REST_AWAY  # Ollama is off or the PC is asleep: look again later
                self.last_problem = str(exc)
                break
            if not self._checked:
                self._checked = True
                spilled = next((entry["spilled_gb"] for entry in loaded(settings["address"])
                                if entry["name"].split(":")[0] == settings["model"].split(":")[0]), 0)
                if spilled > SPILL_GB:  # somebody is using the graphics card: give it back and stay away a while
                    unload(settings["model"], settings["address"])
                    self._rest_until, self._checked = time.time() + REST_BUSY, False
                    self.last_problem = "The graphics card was busy, so the model did not fit (%.1f GB spilled)." % spilled
                    break
            self.last_problem = ""
            done.append((book["id"], self.decide(book, shown, answer, guide_version, settings, run_name)))
        return done

    last_problem = ""

    # ----------------------------------------------------------- what the pages show

    def suggestions(self):
        """{book id: {...the answer's fields, "why", "model"}} for the review queue to offer."""
        found = {}
        for row in self.hub.con().execute("SELECT book_id, answer, model FROM ai_learnings WHERE status=?", (SUGGESTED,)):
            found[row["book_id"]] = dict(json.loads(row["answer"]), model=row["model"])
        return found

    def settled(self, book_id, fields):
        """A person confirmed this book's details (review queue, or Edit details). Keep what they chose next to what
        the model said: that pair is what the next model is tested on and shown as an example."""
        con = self.hub.con()
        row = con.execute("SELECT answer FROM ai_learnings WHERE book_id=?", (book_id,)).fetchone()
        if not row:
            return
        answer = json.loads(row["answer"])
        index = fields.get("series_index")
        accepted = tidy({"title": fields.get("title"), "authors": fields.get("authors"), "series": fields.get("series"),
                         "number": index if fields.get("series") else "", "publisher": fields.get("publisher"), "kind": fields.get("kind")})
        corrected = any(not same(field, answer.get(field, [] if field == "authors" else ""), accepted[field]) for field in ("title", "authors", "series", "publisher"))
        book = self.hub.library.get(book_id)
        con.execute("UPDATE ai_learnings SET accepted=?, corrected=?, status=?, book_key=? WHERE book_id=?",
                    (json.dumps(accepted, ensure_ascii=False), int(corrected), READ, book["key"] if book else "", book_id))
        con.commit()

    def changes(self, limit=80):
        rows = self.hub.con().execute("SELECT * FROM ai_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        found = []
        for row in rows:
            book = self.hub.library.get(row["book_id"])
            found.append({"id": row["id"], "at": row["at"], "run": row["run"], "book_id": row["book_id"], "what": row["what"],
                          "title": book["shown_title"] if book else "", "before": json.loads(row["before"]), "after": json.loads(row["after"]),
                          "why": row["why"], "undone": bool(row["undone"])})
        return found

    def summary(self):
        counts = {status: 0 for status in (SUGGESTED, APPLIED, NOTHING, COULD_NOT, READ)}
        for row in self.hub.con().execute("SELECT status, COUNT(*) AS n FROM ai_learnings GROUP BY status"):
            counts[row["status"]] = row["n"]
        settled = self.hub.con().execute("SELECT COUNT(*) AS n, COALESCE(SUM(corrected), 0) AS fixed FROM ai_learnings WHERE accepted<>''").fetchone()
        return {"settings": self.settings(), "state": self.state(), "problem": self.last_problem, "counts": counts,
                "read": sum(counts.values()), "waiting": len(self.pending()), "blocked": self.hub.bookfix.ready(),
                "settled": settled["n"], "corrected": settled["fixed"], "auto_kinds": AUTO_KINDS, "changes": self.changes()}

    def undo(self, change_id):
        """Put one change back. The book then keeps its details: the model does not get a second go at it."""
        con = self.hub.con()
        row = con.execute("SELECT * FROM ai_log WHERE id=?", (change_id,)).fetchone()
        if not row:
            raise LookupError("There is no such change.")
        if not row["undone"]:
            before = json.loads(row["before"])
            if row["what"] == "details":
                self.hub.bookfix.apply(row["book_id"], before["title"], before["authors"])
                self.hub.bookfix.leave(row["book_id"])
            else:
                self.hub.duplicates.backup()
                self.hub.manager.set_field(row["book_id"], "synopsis", "")
                self.hub.library.refresh(force=True)
            con.execute("UPDATE ai_log SET undone=1 WHERE id=?", (change_id,))
            con.commit()
        return {"book_id": row["book_id"]}

    def undo_run(self, run):
        """Put back everything one night's run changed. -> (how many were put back, problems)"""
        rows = self.hub.con().execute("SELECT id FROM ai_log WHERE run=? AND undone=0 ORDER BY id DESC", (run,)).fetchall()
        undone, problems = 0, []
        for row in rows:
            try:
                self.undo(row["id"])
                undone += 1
            except Exception as exc:
                problems.append(str(exc))
        return undone, problems[:3]

    def retrial(self, model, limit=200):
        """Test another model on every book a person has settled, before it is trusted: it is shown what the old
        model was shown and marked against what the person chose. -> {"books", "right", "share", "passes"}"""
        settings = dict(self.settings(), model=model)
        rows = self.hub.con().execute("SELECT kind, shown, accepted FROM ai_learnings WHERE accepted<>'' ORDER BY at DESC LIMIT ?", (limit,)).fetchall()
        right = books = 0
        try:
            for row in rows:
                shown, accepted = json.loads(row["shown"]), json.loads(row["accepted"])
                answer, _ = ask(model, guide(row["kind"]), question(shown), address=settings["address"], tags=allowed_tags(row["kind"]))
                books += 1
                right += same("title", answer["title"], accepted["title"]) and same("authors", answer["authors"], accepted["authors"])
        finally:
            if books:
                unload(model, settings["address"])
        share = round(right / books, 2) if books else 0
        return {"books": books, "right": right, "share": share, "passes": books >= 20 and share >= PASS}


# ---------------------------------------------------------------- from a terminal

def main(argv=None):
    parser = argparse.ArgumentParser(prog="bookhub.aihelper", description="Groundwork for the AI helper: extracts, and a trial of a model.")
    parser.add_argument("command", choices=["sample", "sheet", "run", "score", "loaded"])
    parser.add_argument("--folder", help="where the trial's files are kept")
    parser.add_argument("--library", default=os.environ.get("CALIBRE_LIBRARY") or "", help="the Calibre library folder")
    parser.add_argument("--hub-db", default="", help="Family Hub's bookhub.db, for each book's kind and arrival folder")
    parser.add_argument("--model", default="", help="the model's name in Ollama")
    parser.add_argument("--address", default=ADDRESS, help="where Ollama listens")
    parser.add_argument("--guides", default=str(GUIDES))
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--counts", default="", help='how many of each, such as "books=50,graphic=25,tabletop=50"')
    parser.add_argument("--skip", default="", help="a sample.jsonl whose books are left out of this one")
    parser.add_argument("--limit", type=int, default=None, help="stop after this many books")
    parser.add_argument("--allow-spill", action="store_true", help="carry on even when the model is partly in ordinary memory")
    args = parser.parse_args(argv)
    try:
        if args.command == "loaded":
            for entry in loaded(args.address) or [{"name": "nothing loaded", "gb": 0, "spilled_gb": 0}]:
                print("%s  %.1f GB, of which %.1f GB in ordinary memory" % (entry["name"], entry["gb"], entry["spilled_gb"]))
            return 0
        if not args.folder:
            raise HelperError("Say where the trial's files go with --folder.")
        folder = Path(args.folder)
        if args.command == "sample":
            library = calibre.Library(args.library)
            if not library.available:
                raise HelperError("There is no Calibre library at %r (--library)." % args.library)
            facts = hub_facts(args.hub_db)
            counts = {name: int(count) for name, count in (pair.split("=") for pair in args.counts.split(",") if pair)} or None
            skip = [shown["id"] for shown in read_lines(args.skip)] if args.skip else []
            picked = pick_sample(library.books(), facts, counts, args.seed, skip)
            folder.mkdir(parents=True, exist_ok=True)
            target = folder / "sample.jsonl"
            if target.exists():
                raise HelperError("%s is already there. A trial's books stay the same; use another folder for a new one." % target)
            for group, books in picked.items():
                for book in books:
                    add_line(target, dict(extract(library, book, facts.get(book["key"])), group=group))
                print("%s: %d books (%d with words to read)" % (group, len(books), sum(1 for s in read_lines(target) if s["group"] == group and s["readable"])))
        elif args.command == "sheet":
            target = folder / "answers.csv"
            if target.exists():
                raise HelperError("%s is already there and may hold a person's answers; it is not written over." % target)
            write_sheet(target, read_lines(folder / "sample.jsonl"))
            print("Wrote %s" % target)
        elif args.command == "run":
            if not args.model:
                raise HelperError("Name the model with --model.")
            asked = run(folder, args.model, args.address, args.guides, args.allow_spill, args.limit)
            print("Asked about %d books. Answers are in %s" % (asked, run_file(folder, args.model)))
        elif args.command == "score":
            if not args.model:
                raise HelperError("Name the model with --model.")
            results = score(folder, args.model)
            if not results:
                raise HelperError("Nothing to mark yet: answers.csv needs rows with the kind filled in, and the model needs a run.")
            report(results)
    except HelperError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
