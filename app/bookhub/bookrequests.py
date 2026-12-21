"""Asking for a book by name (Discover): look it up in a catalogue, press Ask for it, and the hub finds a copy.

The way Films and TV has always worked, for books. A search asks a catalogue of books (Hardcover when the library
has its key, Open Library otherwise) and shows what it finds as covers. Asking for one looks for the best shared
copy there and then and sends it to the download client. When nobody is sharing it, the request stays: the
background jobs look again once a day for two weeks. A request is "looking", "sent" (a copy is downloading),
"arrived" (the library has the book) or "gave_up".
"""

import calendar
import json
import re
import time
from datetime import date

from . import catalogues, db, goodreads, integrations, outsidecopy

LOOK_HOURS = 24
MAX_LOOKS = 14
OPEN = ("looking", "sent")
FIELDS = "key,title,author_name,first_publish_year,cover_i,language,number_of_pages_median,ratings_average,ratings_count,alternative_title"
POPULAR_KEY, POPULAR_HOURS = "discover:popular", 12
OPEN_LIBRARY = "https://openlibrary.org/search.json"


class Off(Exception):
    """Looking things up outside is switched off: there is no catalogue to ask."""


def _about(text):
    text = re.sub(r"<[^>]+>", " ", text or "")
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= 280 else text[:277].rsplit(" ", 1)[0] + "…"


def _from_hardcover(doc):
    names = [name for name in doc.get("author_names") or [] if isinstance(name, str) and name.strip()]
    picture = (doc.get("image") or {}).get("url") if isinstance(doc.get("image"), dict) else None
    rating = doc.get("rating") if isinstance(doc.get("rating"), (int, float)) and doc.get("ratings_count") else None
    series = next((name for name in doc.get("series_names") or [] if isinstance(name, str) and name), "")
    return {"title": doc.get("title") or "", "author": " & ".join(names[:2]), "year": doc.get("release_year") if isinstance(doc.get("release_year"), int) else None,
            "cover": picture if isinstance(picture, str) and picture.startswith("https://assets.hardcover.app/") else "",
            "about": _about(doc.get("description")), "pages": doc.get("pages") if isinstance(doc.get("pages"), int) else None,
            "rating": round(rating, 1) if rating else None, "readers": doc.get("users_count") if isinstance(doc.get("users_count"), int) else 0,
            "series": series, "others": [title for title in doc.get("alternative_titles") or [] if isinstance(title, str) and title.strip()][:12]}


def _from_open_library(doc):
    names = [name for name in doc.get("author_name") or [] if isinstance(name, str)]
    rating = doc.get("ratings_average") if isinstance(doc.get("ratings_average"), (int, float)) and doc.get("ratings_count") else None
    return {"title": doc.get("title") or "", "author": " & ".join(names[:2]), "year": doc.get("first_publish_year"),
            "cover": "https://covers.openlibrary.org/b/id/%s-M.jpg" % doc["cover_i"] if doc.get("cover_i") else "",
            "about": "", "pages": doc.get("number_of_pages_median"), "rating": round(rating, 1) if rating else None,
            "readers": doc.get("ratings_count") or 0, "series": "",
            "others": [title for title in doc.get("alternative_title") or [] if isinstance(title, str)][:12]}


CRIBS = re.compile(r"\b(summary|study guide|analysis of|workbook|sparknotes|cliffs ?notes|trivia)\b", re.I)


def _tidy(found, query=""):
    """One entry a book, the books people read first: a catalogue also lists summaries and study guides of a
    well-known book, which are left out unless they were asked for, and editions nobody has, which go last."""
    books, seen = [], set()
    for book in found:
        key = db.make_key(book["title"], book["author"])
        if book["title"] and book["author"] and key not in seen and (CRIBS.search(query) or not CRIBS.search(book["title"])):
            seen.add(key)
            books.append(book)
    most = max([book["readers"] for book in books] + [0])
    # the catalogue's own order within each group: widely read (a twentieth of the most read or more), then the rest
    return sorted(books, key=lambda book: book["readers"] * 20 < most)


def find(config, query):
    """Books a catalogue knows by these words, best match first: ([book], the catalogue's name).
    Raises Off when lookups are switched off, catalogues.LookupError_ when the catalogue cannot be asked."""
    if config.tag_lookups != "on":
        raise Off("Looking things up outside is switched off.")
    if (config.hardcover_key or "").strip():
        try:
            found = _tidy((_from_hardcover(doc) for doc in catalogues.hardcover_search(config, query, per_page=20)), query)
            if found:
                return found, "Hardcover"
        except catalogues.LookupError_:
            pass  # Hardcover is away or refused the key: Open Library is asked instead
    docs = catalogues._get(OPEN_LIBRARY, {"q": query, "fields": FIELDS, "limit": 20}).get("docs") or []
    return _tidy((_from_open_library(doc) for doc in docs), query), "Open Library"


def popular(hub):
    """What Hardcover's readers are reading most, a series once, kept for half a day. Empty without its key."""
    config = hub.config
    if config.tag_lookups != "on" or not (config.hardcover_key or "").strip():
        return []
    kept = json.loads(db.kv_get(hub.con(), POPULAR_KEY) or "{}")
    if kept.get("books") and time.time() - kept.get("at", 0) < POPULAR_HOURS * 3600:
        return kept["books"]
    try:
        docs = catalogues.hardcover_search(config, "*", per_page=25, sort="activities_count:desc")
    except catalogues.LookupError_:
        return kept.get("books") or []
    books, series = [], set()
    for book in (_from_hardcover(doc) for doc in docs):
        if not book["title"] or not book["author"] or (book["series"] and book["series"].lower() in series):
            continue
        series.add(book["series"].lower())
        books.append(book)
    db.kv_set(hub.con(), POPULAR_KEY, json.dumps({"at": time.time(), "books": books[:12]}))
    hub.con().commit()
    return books[:12]


def _keys(hub, book, index):
    """Every key this book could be filed under: by its title, without its subtitle, and by its other names."""
    names = (book["title"],) + tuple(book.get("others") or ())
    return {db.make_key(variant, book["author"]) for name in names for variant in goodreads._titles(name)} | {
        goodreads.key_for(hub, book["title"], book["author"], index=index)}


def mark(hub, books):
    """Say of each catalogue book whether the library has it and whether somebody has asked for it."""
    index = goodreads.library_index(hub)
    library = hub.library.keys()
    names = hub.profile_names()
    asked = {row["book_key"]: row for row in hub.con().execute(
        "SELECT * FROM book_requests WHERE state IN ('looking','sent') ORDER BY id")}
    for book in books:
        keys = _keys(hub, book, index)
        here = next((index[key] for key in keys if key in index), None) or next((key for key in keys if key in library), None)
        book["library_id"] = library[here]["id"] if here in library else None
        row = next((asked[key] for key in keys if key in asked), None)
        book["request"] = {"id": row["id"], "state": row["state"], "by": names.get(row["profile_id"], "?")} if row else None
        book.pop("others", None)
    return books


def _said(row, names, me=None):
    return {"id": row["id"], "title": row["title"], "author": row["author"], "year": row["year"], "cover": row["cover"] or "",
            "state": row["state"], "release": row["release"] or "", "looks": row["looks"], "checked": row["checked"],
            "created": row["created"], "by": names.get(row["profile_id"], "?"), "mine": me is not None and row["profile_id"] == me,
            "tries_left": max(0, MAX_LOOKS - row["looks"])}


def _look(hub, row):
    """Look for a copy of one request now and send the best one. Returns its new state.
    Raises IntegrationError when the download sites cannot be asked; the look is then not counted."""
    con = hub.con()
    title, author = outsidecopy.plain_title(row["title"]), re.split(r"\s*&\s*", row["author"] or "")[0]
    pick = outsidecopy.look(hub.config, title, author)
    if pick:
        integrations.prowlarr_grab(hub.config, pick["guid"], pick["indexer_id"])
        con.execute("UPDATE book_requests SET state='sent', release=?, looks=looks+1, checked=? WHERE id=?", (pick["title"][:300], db.now(), row["id"]))
        # the same note a hand-picked download leaves, so Downloads and the tracker in the corner know of it
        con.execute("INSERT INTO requests(profile_id, title, indexer, guid, status, created) VALUES(?,?,?,?,?,?)",
                    (row["profile_id"], pick["title"][:300], str(pick.get("indexer") or "")[:80], str(pick["guid"])[:500], "sent", db.now()))
        con.commit()
        return "sent"
    state = "gave_up" if row["looks"] + 1 >= MAX_LOOKS else "looking"
    con.execute("UPDATE book_requests SET state=?, looks=looks+1, checked=? WHERE id=?", (state, db.now(), row["id"]))
    con.commit()
    return state


def ask(hub, who, book):
    """Ask for a book. Returns {"request": it, "already": somebody had asked, "library_id": the library has it,
    "note": why no copy was looked for just now}."""
    con = hub.con()
    title, author = (book.get("title") or "").strip()[:300], (book.get("author") or "").strip()[:200]
    index = goodreads.library_index(hub)
    key = goodreads.key_for(hub, title, author, index=index)
    library = hub.library.keys()
    names = hub.profile_names()
    if key in library:
        return {"request": None, "already": False, "library_id": library[key]["id"], "note": ""}
    row = con.execute("SELECT * FROM book_requests WHERE book_key=? AND state IN ('looking','sent') ORDER BY id LIMIT 1", (key,)).fetchone()
    if row:
        return {"request": _said(row, names, who["id"]), "already": True, "library_id": None, "note": ""}
    year = book.get("year") if isinstance(book.get("year"), int) and 0 < book["year"] <= date.today().year + 2 else None
    cover = book.get("cover") if isinstance(book.get("cover"), str) and len(book["cover"]) < 400 else ""
    from . import covers
    cover = cover if cover and covers._allowed(cover) else ""
    made = con.execute("INSERT INTO book_requests(profile_id, book_key, title, author, year, cover, state, created) VALUES(?,?,?,?,?,?,'looking',?)",
                       (who["id"], key, title, author, year, cover, db.now())).lastrowid
    con.commit()
    note = ""
    try:
        _look(hub, con.execute("SELECT * FROM book_requests WHERE id=?", (made,)).fetchone())
    except integrations.IntegrationError as exc:
        note = "The download sites could not be asked just now (%s). The hub tries again within the hour." % str(exc)[:120]
    row = con.execute("SELECT * FROM book_requests WHERE id=?", (made,)).fetchone()
    return {"request": _said(row, names, who["id"]), "already": False, "library_id": None, "note": note}


def _arrive(hub):
    """A request whose book the library now has is done."""
    con = hub.con()
    rows = con.execute("SELECT * FROM book_requests WHERE state IN ('looking','sent')").fetchall()
    if not rows:
        return
    index = goodreads.library_index(hub)
    library = hub.library.keys()
    for row in rows:
        if row["book_key"] in library or goodreads.key_for(hub, row["title"], row["author"], index=index) in library:
            con.execute("UPDATE book_requests SET state='arrived', checked=? WHERE id=?", (db.now(), row["id"]))
    con.commit()


def listing(hub, who, limit=30):
    """The family's requests, newest first, each with where it stands and the library's book once it is there."""
    _arrive(hub)
    names = hub.profile_names()
    index = goodreads.library_index(hub)
    library = hub.library.keys()
    listed = []
    for row in hub.con().execute("SELECT * FROM book_requests ORDER BY id DESC LIMIT ?", (limit,)):
        entry = _said(row, names, who["id"])
        key = row["book_key"] if row["book_key"] in library else goodreads.key_for(hub, row["title"], row["author"], index=index)
        entry["library_id"] = library[key]["id"] if key in library else None
        listed.append(entry)
    return listed


def _mine_or_admin(hub, who, request_id):
    row = hub.con().execute("SELECT * FROM book_requests WHERE id=?", (request_id,)).fetchone()
    if not row or not (who["role"] == "admin" or row["profile_id"] == who["id"]):
        return None
    return row


def cancel(hub, who, request_id):
    """Take a request away (one's own, or any for an admin). A copy already downloading is left to finish."""
    row = _mine_or_admin(hub, who, request_id)
    if not row:
        return False
    hub.con().execute("DELETE FROM book_requests WHERE id=?", (request_id,))
    hub.con().commit()
    return True


def again(hub, who, request_id):
    """Look for a request's book once more, now: for one that was given up on, or whose download never came."""
    row = _mine_or_admin(hub, who, request_id)
    if not row or row["state"] == "arrived":
        return None
    con = hub.con()
    con.execute("UPDATE book_requests SET state='looking', looks=0 WHERE id=?", (request_id,))
    con.commit()
    _look(hub, con.execute("SELECT * FROM book_requests WHERE id=?", (request_id,)).fetchone())
    return _said(con.execute("SELECT * FROM book_requests WHERE id=?", (request_id,)).fetchone(), hub.profile_names(), who["id"])


def _due(row):
    if not row["checked"]:
        return True
    try:
        stamp = calendar.timegm(time.strptime(row["checked"][:19], "%Y-%m-%dT%H:%M:%S"))  # db.now() is UTC
    except ValueError:
        return True
    return time.time() - stamp >= LOOK_HOURS * 3600


def run(hub, limit=1):
    """Look again for a request or two that are due; run every minute by the background jobs."""
    if not hub.config.discover_configured:
        return 0
    _arrive(hub)
    due = [row for row in hub.con().execute("SELECT * FROM book_requests WHERE state='looking' ORDER BY checked") if _due(row)]
    looked = 0
    for row in due[:limit]:
        try:
            _look(hub, row)
        except integrations.IntegrationError:
            return looked  # the sites are away: the look is not counted, and the rest wait too
        looked += 1
    return looked
