"""Books in someone's Kindle library, and a diary of how far through each one they are.

Amazon gives no reading history to anything but its own apps. Its web library does give each book's title,
authors and the furthest place read (synced from the Kindle app on a phone or iPad), so a script run on
read.amazon.com.au saves that as a file (static/kindle-export.js) and the file is brought in here.

Each time a file comes in, every book's place is written down against that day. A day the place moved on is
a day the book was read: the diary only knows what changed between two files, so reading every day but
bringing a file in weekly shows as one day a week. Amazon does not say how long a book is, so a place cannot
become a percentage, and "finished" is pressed by the reader. A started book goes on their reading list
("Reading"), with the Kindle as where it was read.

A book typed in under Add a book read elsewhere can be marked as a Kindle one too (kindle_marks). The mark stays
when the library later gets a copy, so the book keeps saying it came from Kindle.
"""
import re
from datetime import date

from . import db

SOURCE = "kindle"
ASIN = re.compile(r"^[A-Z0-9]{10}$")
MOST = 5000  # books in one file; a library past this is not a Kindle library
TITLE_MARK = re.compile(r"\s*\[kindle\]\s*$", re.I)  # "Emma [Kindle]": a Kindle book, said in the title

SCHEMA = """
CREATE TABLE IF NOT EXISTS kindle_books (
    profile_id INTEGER NOT NULL, asin TEXT NOT NULL, book_key TEXT NOT NULL,
    title TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
    PRIMARY KEY (profile_id, asin)
);
CREATE TABLE IF NOT EXISTS kindle_seen (
    profile_id INTEGER NOT NULL, asin TEXT NOT NULL, day TEXT NOT NULL, position INTEGER NOT NULL,
    PRIMARY KEY (profile_id, asin, day)
);
CREATE TABLE IF NOT EXISTS kindle_marks (
    profile_id INTEGER NOT NULL, book_key TEXT NOT NULL,
    PRIMARY KEY (profile_id, book_key)
);
"""


class KindleError(ValueError):
    pass


def ready(con):
    con.executescript(SCHEMA)
    if "asin" not in {row["name"] for row in con.execute("PRAGMA table_info(kindle_marks)")}:
        con.execute("ALTER TABLE kindle_marks ADD COLUMN asin TEXT NOT NULL DEFAULT ''")  # Amazon's number for the book, when known


def fix_author(name):
    """Amazon writes "Robert, Katee:"; people write Katee Robert."""
    name = (name or "").strip().rstrip(":").strip()
    parts = [part.strip() for part in name.split(",")]
    return "%s %s" % (parts[1], parts[0]) if len(parts) == 2 and parts[1] else name


def read_file(payload):
    """The books in a file the export script saved: [{asin, title, author, origin, position}]. Anything else is refused."""
    if not isinstance(payload, dict) or payload.get("source") != "kindle-web" or not isinstance(payload.get("books"), list):
        raise KindleError("That is not a file from the Kindle export script. Run the script on your Kindle library page and bring in the file it saves.")
    if len(payload["books"]) > MOST:
        raise KindleError("That file lists more books than a Kindle library holds.")
    books = []
    for entry in payload["books"]:
        if not isinstance(entry, dict):
            continue
        asin, title = str(entry.get("asin") or "").upper(), db.clean_tag(entry.get("title") if isinstance(entry.get("title"), str) else "")
        if not ASIN.match(asin) or not title:
            continue
        authors = entry.get("authors") if isinstance(entry.get("authors"), list) else []
        author = " & ".join(filter(None, (fix_author(name) for name in authors if isinstance(name, str))))
        position = entry.get("position")
        position = position if isinstance(position, int) and not isinstance(position, bool) and position >= 0 else None
        books.append({"asin": asin, "title": title[:300], "author": db.clean_tag(author)[:300],
                      "origin": str(entry.get("origin") or "")[:40], "position": position})
    if not books:
        raise KindleError("No books in that file. Check you were signed in to Amazon when the script ran.")
    return books


def _key(hub, title, author, known):
    """The library's own key when the library holds the book, so Kindle reading counts for the library copy."""
    key = db.make_key(title, author)
    return known.get(key, key)


def bring_in(hub, profile_id, payload, today=None):
    """Take in one export file. Returns what changed: {"books", "new", "moved", "started"}."""
    books = read_file(payload)
    today = (today or date.today()).isoformat()
    con = hub.con()
    ready(con)
    from . import outsidecopy
    known = {db.make_key(book["title"], book["author"]): book["key"] for book in hub.library.books()}
    reading = {row["book_key"]: row for row in hub.reading_rows(profile_id)}
    # a book this person already typed in ("Freeing Luka") is the same book as the shop's
    # "Freeing Luka (Clecanian Series Book 1)": one entry, not two
    typed = {db.key_slug(outsidecopy.plain_title(row["title"])): row["book_key"] for row in reading.values()
             if row["title"] and row["book_key"] not in known.values() and not row["book_key"].startswith("doc:")}
    counts = {"books": len(books), "new": 0, "moved": 0, "started": 0}
    for book in books:
        old = con.execute("SELECT * FROM kindle_books WHERE profile_id=? AND asin=?", (profile_id, book["asin"])).fetchone()
        key = old["book_key"] if old else _key(hub, book["title"], book["author"], known)
        if not old and key not in known.values():
            key = typed.get(db.key_slug(outsidecopy.plain_title(book["title"])), key)
        position = book["position"] if book["position"] is not None else (old["position"] if old else 0)
        if old is None:
            counts["new"] += 1
            con.execute("INSERT INTO kindle_books(profile_id, asin, book_key, title, author, origin, position, first_seen, last_seen) "
                        "VALUES(?,?,?,?,?,?,?,?,?)", (profile_id, book["asin"], key, book["title"], book["author"], book["origin"], position, today, today))
        else:
            con.execute("UPDATE kindle_books SET title=?, author=?, origin=?, position=?, last_seen=? WHERE profile_id=? AND asin=?",
                        (book["title"], book["author"], book["origin"], position, today, profile_id, book["asin"]))
        before = con.execute("SELECT position FROM kindle_seen WHERE profile_id=? AND asin=? AND day<? ORDER BY day DESC LIMIT 1",
                             (profile_id, book["asin"], today)).fetchone()
        con.execute("INSERT INTO kindle_seen(profile_id, asin, day, position) VALUES(?,?,?,?) "
                    "ON CONFLICT(profile_id, asin, day) DO UPDATE SET position=MAX(position, excluded.position)",
                    (profile_id, book["asin"], today, position))
        if before is not None and position > before["position"]:
            counts["moved"] += 1
        hub.ensure_meta(key, book["title"], book["author"], source="library" if key in known.values() else "outside")
        # position 1 is the cover: opened at most. Past it, the book is being read, unless they said it is finished.
        row = reading.get(key)
        if position > 1 and (row is None or row["status"] not in ("reading", "finished", "dnf")):  # given up on stays given up on
            hub.save_reading(profile_id, key, status="reading", source=SOURCE, device="Kindle", title=book["title"], author=book["author"])
            counts["started"] += 1
    con.commit()
    hub.touch()
    return counts


# ------------------------------------------------- a spreadsheet of Kindle books

# Amazon's "Request your data" files (and lists people keep) name their columns in different ways, so the
# columns are found by what they are called. One row a book, or many (a row for each time it was read).
COLUMNS = {
    "title": ("title", "product name", "productname", "book title", "book", "name"),
    "author": ("author", "authors", "author name", "book author"),
    "finished": ("date finished", "finished", "date read", "read date", "completion date", "completed", "date completed",
                 "end date", "end time", "end timestamp", "last read", "last read date"),
    "status": ("status", "reading status", "read status", "state"),
    "asin": ("asin",),
}
SHEET_MOST = 20000  # rows; a list past this is not one person's reading


def _column(names, wanted):
    return next((index for name in wanted for index, found in enumerate(names) if found == name), None)


def _day(text):
    """"2025-10-15T08:00:00Z" or "2025/10/15" as 2025-10-15; anything that is not plainly a day in the past is no day."""
    found = re.match(r"\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2})", text or "")
    if not found:
        return ""
    try:
        day = date(*(int(part) for part in found.groups()))
    except ValueError:
        return ""
    return day.isoformat() if day <= date.today() else ""


def _status(text):
    text = (text or "").strip().lower()
    if not text:
        return ""
    if "not" in text or "dnf" in text or "abandon" in text or "gave up" in text:
        return "dnf"
    if "reading" in text or "progress" in text or "current" in text:
        return "reading"
    return "finished" if "finish" in text or "complete" in text or "read" in text else ""


def read_sheet(text):
    """The books in a CSV file: [{title, author, finished, status}], one for each title, with the latest day
    it was finished. status is "" when the file does not say. Raises KindleError for a file with no titles."""
    import csv
    import io
    if not isinstance(text, str) or not text.strip():
        raise KindleError("That file is empty.")
    text = text.lstrip("\ufeff")
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    rows = list(csv.reader(io.StringIO(text), dialect))
    if len(rows) > SHEET_MOST:
        raise KindleError("That file has more rows than one person's reading.")
    names = [re.sub(r"[\s_\-.]+", " ", name).strip().lower() for name in (rows[0] if rows else [])]
    at = {what: _column(names, wanted) for what, wanted in COLUMNS.items()}
    if at["title"] is None:
        raise KindleError("That file has no column of book titles. Its columns are: %s. A file with a Title or Product Name "
                          "column is needed." % (", ".join(name for name in names if name)[:300] or "none"))
    cell = lambda row, what: row[at[what]].strip() if at[what] is not None and at[what] < len(row) else ""  # noqa: E731
    books = {}
    for row in rows[1:]:
        title = db.clean_tag(re.sub(r"\s*[\(\[][^\)\]]*[\)\]]", "", cell(row, "title")))[:300]  # no "(Series Book 3)"
        if not title or title.lower() in ("not available", "n/a", "unknown"):
            continue
        book = books.setdefault(db.key_slug(title), {"title": title, "author": "", "finished": "", "status": "", "asin": ""})
        book["asin"] = book["asin"] or clean_asin(cell(row, "asin"))
        book["author"] = book["author"] or db.clean_tag(fix_author(cell(row, "author")))[:300]
        book["finished"] = max(book["finished"], _day(cell(row, "finished")))
        book["status"] = _status(cell(row, "status")) or book["status"]
    if not books:
        raise KindleError("No books in that file.")
    return list(books.values())


def split_mark(title):
    """("Emma", True) for "Emma [Kindle]": the way a book is marked as a Kindle one by something that can only
    send a title. Anything else comes back as it is, with False."""
    plain = TITLE_MARK.sub("", title or "")
    return (plain.strip() or title, True) if plain != (title or "") else (title, False)


def clean_asin(value):
    """Amazon's ten-character number for a book, or "" for anything else."""
    value = str(value or "").strip().upper()
    return value if ASIN.match(value) else ""


def asins(hub):
    """{book key: ASIN} for every Kindle book whose Amazon number is known: from an export file, a list brought in, or typed."""
    con = hub.con()
    ready(con)
    return {row["book_key"]: row["asin"] for row in con.execute(
        "SELECT book_key, asin FROM kindle_marks WHERE asin!='' UNION SELECT book_key, asin FROM kindle_books")}


def mark(hub, profile_id, book_key, on=True, asin=None):
    """Note (or stop noting) that this person read a book on Kindle. For books typed in, not ones from the export file.
    asin: the book's Amazon number when it is known; None leaves the one already noted."""
    con = hub.con()
    ready(con)
    if on:
        con.execute("INSERT OR IGNORE INTO kindle_marks(profile_id, book_key) VALUES(?,?)", (profile_id, book_key))
        if asin is not None:
            con.execute("UPDATE kindle_marks SET asin=? WHERE profile_id=? AND book_key=?", (clean_asin(asin), profile_id, book_key))
    else:
        con.execute("DELETE FROM kindle_marks WHERE profile_id=? AND book_key=?", (profile_id, book_key))
    con.commit()
    hub.touch()


def imported(hub, profile_id):
    """The keys of the books that came from this person's export file. Those are changed by the next file, not by hand."""
    con = hub.con()
    ready(con)
    return {row["book_key"] for row in con.execute("SELECT book_key FROM kindle_books WHERE profile_id=?", (profile_id,))}


def _move(con, old, new, profile_id=None):
    """Everything recorded for one book key goes to another: for everybody, or for one profile."""
    who, args = (" AND profile_id=?", (profile_id,)) if profile_id else ("", ())
    for table in ("kindle_books", "kindle_marks", "reading", "ratings", "personal_tags"):
        # OR IGNORE: if the other book already has a row, that one wins and ours is swept by the DELETE
        con.execute("UPDATE OR IGNORE %s SET book_key=? WHERE book_key=?%s" % (table, who), (new, old) + args)
        if table != "kindle_books":  # one Kindle book each: a second edition with the same title keeps its own row
            con.execute("DELETE FROM %s WHERE book_key=?%s" % (table, who), (old,) + args)


def adopt_title_marks(hub):
    """Books added with "[Kindle]" at the end of the title, before there was a way to say so: the title loses
    it and the book is marked as a Kindle one for whoever added it. Returns how many were put right."""
    from . import outsidecopy
    con = hub.con()
    ready(con)
    known = {db.make_key(book["title"], book["author"]): book["key"] for book in hub.library.books()}
    done = 0
    for row in con.execute("SELECT * FROM book_meta WHERE title LIKE '%[kindle]%'").fetchall():
        title, marked = split_mark(row["title"])
        if not marked:
            continue
        key = db.make_key(title, row["author"])
        key = known.get(key, key)
        if key == row["book_key"]:
            continue
        hub.ensure_meta(key, title, row["author"], pages=row["pages"], source="library" if key in known.values() else "outside")
        readers = {found["profile_id"] for table in ("reading", "ratings")
                   for found in con.execute("SELECT profile_id FROM %s WHERE book_key=?" % table, (row["book_key"],))}
        _move(con, row["book_key"], key)
        for profile_id in readers:
            con.execute("INSERT OR IGNORE INTO kindle_marks(profile_id, book_key) VALUES(?,?)", (profile_id, key))
        con.execute("DELETE FROM book_meta WHERE book_key=?", (row["book_key"],))
        con.commit()
        outsidecopy.rekey(hub, row["book_key"], key, title, row["author"], in_library=key in known.values())
        done += 1
    if done:
        hub.touch()
    return done


def reconcile(hub):
    """A Kindle book may since have been added to the library, under the library's own key. Move what was
    recorded for it (the Kindle entry, reading, rating, own tags) onto the library's book, so it stops being
    listed as "on Kindle only". Returns how many moved."""
    from . import outsidecopy
    con = hub.con()
    ready(con)
    keys = hub.library.keys()
    known = {db.make_key(book["title"], book["author"]): book["key"] for book in hub.library.books()}
    moved = 0
    rows = con.execute("SELECT book_key, title, author FROM kindle_books UNION "
                       "SELECT k.book_key, m.title, m.author FROM kindle_marks k JOIN book_meta m ON m.book_key=k.book_key").fetchall()
    for row in rows:
        if row["book_key"] in keys:
            continue
        first = re.split(r"\s*&\s*", row["author"])[0]
        new = next((known[key] for key in (db.make_key(row["title"], row["author"]),
                                           db.make_key(outsidecopy.plain_title(row["title"]), first)) if key in known), None)
        if not new or new == row["book_key"]:
            continue
        hub.ensure_meta(new)
        _move(con, row["book_key"], new)
        moved += 1
    con.commit()
    if moved:
        hub.touch()
    return moved


def _days_read(rows):
    """The days a book's place moved on, from its diary rows in date order."""
    days, last = [], None
    for row in rows:
        if last is not None and row["position"] > last:
            days.append(row["day"])
        last = row["position"] if last is None else max(last, row["position"])
    return days


def library(hub, profile_id):
    """Every book in this person's Kindle library with what is known of their reading of it, newest read first."""
    con = hub.con()
    ready(con)
    reading = {row["book_key"]: row for row in hub.reading_rows(profile_id)}
    diary = {}
    for row in con.execute("SELECT asin, day, position FROM kindle_seen WHERE profile_id=? ORDER BY day", (profile_id,)):
        diary.setdefault(row["asin"], []).append(row)
    books = []
    for row in con.execute("SELECT * FROM kindle_books WHERE profile_id=?", (profile_id,)):
        progress = reading.get(row["book_key"])
        status = progress["status"] if progress else ("reading" if row["position"] > 1 else "none")
        books.append({
            "asin": row["asin"], "key": row["book_key"], "title": row["title"], "author": row["author"],
            "unlimited": row["origin"] == "KINDLE_UNLIMITED", "position": row["position"], "status": status,
            "started": progress["started"] if progress else None, "finished": progress["finished"] if progress else None,
            "days": _days_read(diary.get(row["asin"], [])), "first_seen": row["first_seen"], "last_seen": row["last_seen"],
            "in_library": bool(hub.library.by_key(row["book_key"])),
        })
    # reading first, then finished, then not started; inside each, the one read most recently first
    order = {"reading": 0, "finished": 1, "none": 2}
    books.sort(key=lambda book: book["title"].lower())
    books.sort(key=lambda book: book["days"][-1] if book["days"] else "", reverse=True)
    books.sort(key=lambda book: order.get(book["status"], 3))
    last = con.execute("SELECT MAX(last_seen) AS day FROM kindle_books WHERE profile_id=?", (profile_id,)).fetchone()["day"]
    return {"books": books, "last_import": last}


def keys(hub, profile_id):
    """{book key: (title, author)} of this person's Kindle books, for the library listing."""
    con = hub.con()
    ready(con)
    return {row["book_key"]: (row["title"], row["author"]) for row in con.execute(
        "SELECT book_key, title, author FROM kindle_books WHERE profile_id=? UNION "
        "SELECT k.book_key, COALESCE(m.title, k.book_key), COALESCE(m.author, '') FROM kindle_marks k "
        "LEFT JOIN book_meta m ON m.book_key=k.book_key WHERE k.profile_id=?", (profile_id, profile_id))}
