"""Books read elsewhere, looked for on the download sites so a copy can be saved to the server.

A book added under Dashboard, Add a book read elsewhere, has no copy in the library. Once it is added the
background jobs ask Prowlarr for it: straight away, then once a day for a week. A copy that is found is only
offered (on the Dashboard); nothing is downloaded until the person presses Save. Prowlarr forgets a search after
half an hour, so pressing Save looks again and sends whatever is the best copy at that moment.

Books brought in from a Kindle library are looked for too, but once a week, and for as long as the library has
no copy: there can be hundreds of them, and a book nobody shares this week may be shared next month.
"""

import calendar
import json
import re
import threading
import time

from . import bookswap, db, integrations

KEY = "outside:copies"  # {"profile id|book key": entry}
LOOK_HOURS = 24
MAX_LOOKS = 7           # a week of looking, then it is dropped
KINDLE = "kindle"       # an entry's source: brought in from a Kindle library, not typed in
KINDLE_HOURS = 7 * 24   # Kindle books: once a week, with no last look
AUDIO = {"M4B", "MP3"}
_lock = threading.Lock()  # the list is read, changed and written back by the pages and the background jobs


def _load(hub):
    return json.loads(db.kv_get(hub.con(), KEY) or "{}")


def _change(hub, change):
    """Read the list, let change(entries) alter it, write it back; one at a time."""
    with _lock:
        entries = _load(hub)
        result = change(entries)
        db.kv_set(hub.con(), KEY, json.dumps(entries))
        return result


def _id(profile_id, book_key):
    return "%s|%s" % (profile_id, book_key)


def plain_title(title):
    """A shop's title as people and release names have it: "Emma (Penguin Classics Book 4): A Novel" is "Emma"."""
    plain = re.sub(r"\s*[\(\[][^\)\]]*[\)\]]", "", title or "").split(":")[0].strip()
    return plain or (title or "").strip()


def _entry(profile_id, book_key, title, author, source):
    kindle = source == KINDLE
    return {"profile_id": profile_id, "book_key": book_key, "title": title, "author": author or "", "source": source,
            # what the sites are asked for: a Kindle title without its series and subtitle, and its first author
            "ask_title": plain_title(title) if kindle else title,
            "ask_author": re.split(r"\s*&\s*", author or "")[0] if kindle else (author or ""),
            "added": db.now(), "checked": "", "looks": 0, "found": None}


def queue(hub, profile_id, book_key, title, author, source="manual"):
    """Start looking for a book that was just added. Adding it a second time does not start the week again."""
    _change(hub, lambda entries: entries.setdefault(_id(profile_id, book_key), _entry(profile_id, book_key, title, author, source)))


def queue_many(hub, profile_id, books, source=KINDLE):
    """Start looking for each of [(book key, title, author)] that is not on the list yet. Returns how many were new."""
    def add(entries):
        before = len(entries)
        for book_key, title, author in books:
            entries.setdefault(_id(profile_id, book_key), _entry(profile_id, book_key, title, author, source))
        return len(entries) - before
    return _change(hub, add)


def remove(hub, profile_id, book_key):
    """The book itself was removed: it is not looked for, and a later Kindle file may list it afresh."""
    return _change(hub, lambda entries: entries.pop(_id(profile_id, book_key), None)) is not None


def rekey(hub, old_key, new_key, title, author, in_library=False):
    """A book's title was put right, which changes its key: whoever was having it looked for still is, as a
    Kindle book and by its real title. Nothing is looked for once the library has it."""
    def move(entries):
        for entry_id in [entry_id for entry_id, entry in entries.items() if entry["book_key"] == old_key]:
            profile_id = entries.pop(entry_id)["profile_id"]
            if not in_library:
                entries.setdefault(_id(profile_id, new_key), _entry(profile_id, new_key, title, author, KINDLE))
    _change(hub, move)


def _ask(entry):
    return entry.get("ask_title") or entry["title"], entry.get("ask_author", entry["author"])


def matches(title, author, release):
    """True when a release name is this book: most of the title's words, its numbers, and the author's surname."""
    want, have = bookswap.words(title), bookswap.words(release)
    if not want:
        return False
    if not bookswap._numbers(want) <= bookswap._numbers(have):  # "Volume 3" is not answered by volume 4
        return False
    letters = bookswap._letters(want)
    if len(letters & set(have)) < 0.8 * len(letters):
        return False
    surname = bookswap.words(author)[-1:]
    return not surname or surname[0] in have


def look(config, title, author):
    """The best shared copy of a book, or None. Raises IntegrationError when Prowlarr cannot be asked."""
    wanted = len(bookswap.words(title)) + len(bookswap.words(author))
    for query in dict.fromkeys([("%s %s" % (title, author)).strip(), title]):  # with the author, then without
        picks = [result for result in integrations.prowlarr_search(config, query)
                 if (result["seeders"] or 0) > 0 and (result["protocol"] or "torrent") == "torrent"
                 and result["format"] not in AUDIO and matches(title, author, result["title"])]
        if picks:
            # the name closest to just this book first ("Dune", not "Dune Messiah"), then EPUB, then the busiest
            picks.sort(key=lambda result: (max(0, len(bookswap.words(result["title"])) - wanted),
                                           result["format"] != "EPUB", -(result["seeders"] or 0)))
            return picks[0]
    return None


def _due(entry):
    if entry.get("found") or entry.get("done"):
        return False
    if not entry.get("checked"):
        return True
    try:
        stamp = calendar.timegm(time.strptime(entry["checked"][:19], "%Y-%m-%dT%H:%M:%S"))  # db.now() is UTC
    except ValueError:
        return True
    return time.time() - stamp >= (KINDLE_HOURS if entry.get("source") == KINDLE else LOOK_HOURS) * 3600


def _in_library(hub, entry):
    keys = {entry["book_key"], db.make_key(*_ask(entry))}
    return bool(hub.library.by_key(entry["book_key"])) or any(
        db.make_key(book["title"], book["author"]) in keys for book in hub.library.books())


def _shown(pick):
    return {name: pick.get(name) for name in ("title", "indexer", "format", "size", "seeders")}


def run(hub, limit=1):
    """Look for a book or two that are due; run every minute by the background jobs. Returns how many were looked for."""
    if not hub.config.discover_configured:
        return 0
    from .api import can_request
    due = [(entry_id, entry) for entry_id, entry in _load(hub).items() if _due(entry)]
    due.sort(key=lambda pair: pair[1].get("checked") or "")
    looked = 0
    for entry_id, entry in due[:limit]:
        who = hub.con().execute("SELECT * FROM profiles WHERE id=?", (entry["profile_id"],)).fetchone()
        if not who or not can_request(who) or _in_library(hub, entry):
            _change(hub, lambda entries, entry_id=entry_id: entries.pop(entry_id, None))
            continue
        try:
            pick = look(hub.config, *_ask(entry))
        except integrations.IntegrationError:
            return looked  # Prowlarr is away: the look is not counted, and the rest wait too
        looked += 1

        def note(entries, entry_id=entry_id, pick=pick):
            kept = entries.get(entry_id)
            if not kept:  # dismissed while the sites were being asked
                return
            kept.update(checked=db.now(), looks=kept.get("looks", 0) + 1, found=_shown(pick) if pick else None)
            if not pick and kept["looks"] >= MAX_LOOKS and kept.get("source") != KINDLE:
                del entries[entry_id]
        _change(hub, note)
    return looked


def mine(hub, profile_id):
    """What the Dashboard shows: the copies found, and how many books are still being looked for."""
    entries = [entry for entry in _load(hub).values() if entry["profile_id"] == profile_id and not entry.get("done")]
    waiting = [entry for entry in entries if not entry.get("found")]
    return {"found": [{"book_key": entry["book_key"], "title": entry["title"], "author": entry["author"],
                       "release": entry["found"]} for entry in entries if entry.get("found")],
            "looking": [entry["title"] for entry in waiting if entry.get("source") != KINDLE],
            # a Kindle library can be hundreds of books: a number, not a list of names
            "kindle_looking": sum(1 for entry in waiting if entry.get("source") == KINDLE)}


def dismiss(hub, profile_id, book_key):
    """Stop looking for a book. A Kindle book stays on the list, marked done: the next Kindle file would
    otherwise put it straight back."""
    def drop(entries):
        entry = entries.get(_id(profile_id, book_key))
        if entry is None:
            return False
        if entry.get("source") == KINDLE:
            entry.update(done=True, found=None)
        else:
            del entries[_id(profile_id, book_key)]
        return True
    return _change(hub, drop)


def save(hub, profile_id, book_key):
    """Send the best copy there is right now to the download client. Returns the release that was sent.
    Raises LookupError when the book is not on the list or its copy has gone, IntegrationError for Prowlarr."""
    entry = _load(hub).get(_id(profile_id, book_key))
    if not entry or entry.get("done"):
        raise LookupError("That book is not being looked for.")
    pick = look(hub.config, *_ask(entry))
    if not pick:
        def lost(entries):
            kept = entries.get(_id(profile_id, book_key))
            if kept:
                kept.update(found=None, checked=db.now())
        _change(hub, lost)
        raise LookupError("That copy is no longer being shared. The hub will keep looking.")
    integrations.prowlarr_grab(hub.config, pick["guid"], pick["indexer_id"])
    dismiss(hub, profile_id, book_key)
    return pick
