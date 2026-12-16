"""Books read elsewhere, looked for on the download sites so a copy can be saved to the server.

A book added under Dashboard, Add a book read elsewhere, has no copy in the library. Once it is added the
background jobs ask Prowlarr for it: straight away, then once a day for a week. A copy that is found is only
offered (on the Dashboard); nothing is downloaded until the person presses Save. Prowlarr forgets a search after
half an hour, so pressing Save looks again and sends whatever is the best copy at that moment.
"""

import calendar
import json
import threading
import time

from . import bookswap, db, integrations

KEY = "outside:copies"  # {"profile id|book key": entry}
LOOK_HOURS = 24
MAX_LOOKS = 7           # a week of looking, then it is dropped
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


def queue(hub, profile_id, book_key, title, author):
    """Start looking for a book that was just added. Adding it a second time does not start the week again."""
    def add(entries):
        entries.setdefault(_id(profile_id, book_key), {
            "profile_id": profile_id, "book_key": book_key, "title": title, "author": author or "",
            "added": db.now(), "checked": "", "looks": 0, "found": None})
    _change(hub, add)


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
    if entry.get("found"):
        return False
    if not entry.get("checked"):
        return True
    try:
        stamp = calendar.timegm(time.strptime(entry["checked"][:19], "%Y-%m-%dT%H:%M:%S"))  # db.now() is UTC
    except ValueError:
        return True
    return time.time() - stamp >= LOOK_HOURS * 3600


def _in_library(hub, entry):
    key = entry["book_key"]
    return bool(hub.library.by_key(key)) or any(
        db.make_key(book["title"], book["author"]) == key for book in hub.library.books())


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
            pick = look(hub.config, entry["title"], entry["author"])
        except integrations.IntegrationError:
            return looked  # Prowlarr is away: the look is not counted, and the rest wait too
        looked += 1

        def note(entries, entry_id=entry_id, pick=pick):
            kept = entries.get(entry_id)
            if not kept:  # dismissed while the sites were being asked
                return
            kept.update(checked=db.now(), looks=kept.get("looks", 0) + 1, found=_shown(pick) if pick else None)
            if not pick and kept["looks"] >= MAX_LOOKS:
                del entries[entry_id]
        _change(hub, note)
    return looked


def mine(hub, profile_id):
    """What the Dashboard shows: the copies found, and how many books are still being looked for."""
    entries = [entry for entry in _load(hub).values() if entry["profile_id"] == profile_id]
    return {"found": [{"book_key": entry["book_key"], "title": entry["title"], "author": entry["author"],
                       "release": entry["found"]} for entry in entries if entry.get("found")],
            "looking": [entry["title"] for entry in entries if not entry.get("found")]}


def dismiss(hub, profile_id, book_key):
    return _change(hub, lambda entries: entries.pop(_id(profile_id, book_key), None)) is not None


def save(hub, profile_id, book_key):
    """Send the best copy there is right now to the download client. Returns the release that was sent.
    Raises LookupError when the book is not on the list or its copy has gone, IntegrationError for Prowlarr."""
    entry = _load(hub).get(_id(profile_id, book_key))
    if not entry:
        raise LookupError("That book is not being looked for.")
    pick = look(hub.config, entry["title"], entry["author"])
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
