"""What to read next, worked out from what each person has finished and rated.

Two things come from the same picture of a person's taste:

* an order for the unread books in the library ("Similar to what I've read"), and
* once a week, a short list of books the library does not have, found on
  Open Library by the authors and subjects the person rates highest.

Nothing is worked out until a person has finished or rated a handful of
books; before that there is too little to go on. A person can also say which
authors they like (counted as strongly as a five-star book, and asked about
first) and which they do not (never suggested). Those lists are theirs alone. What is sent to Open Library
is an author's name or a subject, never who is asking.
"""
import json
import math
import random
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

from . import catalogues, db, goodreads, kinds

MIN_BOOKS = 5            # books finished or rated before any of this starts
PER_WEEK = 12
DAYS = 7
AUTHORS, SUBJECTS = 4, 4  # how many favourite authors and subjects are asked about
SUBJECT_TRIES = 8        # family tags such as "Comfort re-read" are not subjects anywhere else, so try a few more
RATING_WEIGHT = {5: 3, 4: 2, 3: 1, 2: -1, 1: -2}
TOO_BROAD = {"fiction", "non-fiction", "nonfiction", "general", "novels", "literature", "books"}
SEARCH = "https://openlibrary.org/search.json"
FIELDS = "key,title,author_name,first_publish_year,cover_i,language,alternative_title"


LIKED_WEIGHT = 6  # an author someone says they like counts as two five-star books


def _authors(text):
    return [name.strip() for name in (text or "").split("&") if catalogues.author_known(name.strip())]


def author_prefs(hub, profile_id):
    """{"like": [names], "dislike": [names]}: authors this person has said they like or do not."""
    kept = db.kv_get(hub.con(), "authors:%d" % profile_id)
    try:
        got = json.loads(kept) if kept else {}
    except ValueError:
        got = {}
    return {"like": list(got.get("like") or []), "dislike": list(got.get("dislike") or [])}


def set_author_pref(hub, profile_id, author, how):
    """how: "like", "dislike" or "none" (take it off both lists)."""
    name = " ".join(str(author or "").split())[:120]
    if not name:
        return author_prefs(hub, profile_id)
    prefs = author_prefs(hub, profile_id)
    for which in ("like", "dislike"):
        prefs[which] = [listed for listed in prefs[which] if listed.lower() != name.lower()]
    if how in ("like", "dislike"):
        prefs[how].append(name)
        prefs[how].sort(key=str.lower)
    db.kv_set(hub.con(), "authors:%d" % profile_id, json.dumps(prefs))
    return prefs


def _disliked(author_text, dislikes):
    """Is any of a book's authors one this person does not want suggested?"""
    # checked both ways round, so "Rowling" catches "J. K. Rowling" and vice versa
    return any(_wrote(author, [dislike]) or _wrote(dislike, [author])
               for author in (author_text or "").split("&") for dislike in dislikes if author.strip())


def _tags_of(index, key, extra=()):
    """A book's tags from every group, each once whatever its case: {lower: as written}."""
    return {tag.lower(): tag for tag in list(extra) + [tag for group in index.get(key, {}).values() for tag in group]}


def taste(hub, profile_id, index=None):
    """{"have": books finished or rated, "ready": bool, "tags": {tag: weight}, "authors": {name: weight}}
    index: this person's hub.tag_index, when the caller has it already."""
    con = hub.con()
    ratings = {row["book_key"]: row["rating"] for row in con.execute(
        "SELECT book_key, rating FROM ratings WHERE profile_id=?", (profile_id,))}
    reading = hub.reading_rows(profile_id)
    finished = {row["book_key"] for row in reading if row["status"] == "finished"}
    index = hub.tag_index(profile_id) if index is None else index
    meta = {row["book_key"]: row["author"] for row in con.execute("SELECT book_key, author FROM book_meta")}
    keys = hub.library.keys()
    tags, authors, names = defaultdict(float), defaultdict(float), {}
    followed = _followed(hub, profile_id, ratings)
    followed_keys = {key for key, *_ in followed}

    def count(found_tags, author_text, weight):
        for lower, tag in found_tags.items():
            tags[lower] += weight
            names.setdefault(lower, tag)
        for name in _authors(author_text):
            authors[name] += weight

    for key in (set(ratings) | finished) - followed_keys:
        weight = RATING_WEIGHT.get(ratings.get(key), 1)  # finished but never rated = "yeah it was fine"
        count(_tags_of(index, key), keys[key]["author"] if key in keys else meta.get(key, ""), weight)
    # Series followed chapter by chapter count too, with the reading site's tags and the series' own.
    for key, author, weight, site_tags, _title in followed:
        count(_tags_of(index, key, site_tags), author, weight)
    prefs = author_prefs(hub, profile_id)
    for name in prefs["like"]:
        authors[name] += LIKED_WEIGHT
    for name in prefs["dislike"]:
        authors.pop(name, None)
    # Authors someone likes count towards having enough to go on.
    have = len(set(ratings) | finished | followed_keys) + len(prefs["like"])
    return {"have": have, "need": MIN_BOOKS, "ready": have >= MIN_BOOKS, "tags": dict(tags), "authors": dict(authors),
            "names": names, "dislike": prefs["dislike"], "seen": set(ratings) | {row["book_key"] for row in reading}}


def _followed(hub, profile_id, ratings):
    """Series followed chapter by chapter this person has enjoyed: [(series key, author, weight, site tags, title)].
    A rated series counts by its rating; an unrated one as mildly liked once a fifth of it (at least three
    chapters) has been read."""
    from . import series
    if not hub.series.configured or profile_id in series.blocked_ids(hub):
        return []
    enjoyed = []
    for followed in hub.series.shelf_cached()["series"]:
        key = db.series_key(followed["title"])
        rated = ratings.get(key)
        read_lots = followed["read"] >= max(3, followed["chapters"] // 5)
        weight = RATING_WEIGHT.get(rated, 0) if rated else (1 if read_lots else 0)
        if weight:
            enjoyed.append((key, followed["author"], weight, list(followed["genres"]), followed["title"]))
    return enjoyed


def _rarity(hub, index):
    """A tag on every other book says little; one on a handful says a lot."""
    books = hub.library.books()
    counts = defaultdict(int)
    for book in books:
        for tag in _tags_of(index, book["key"]):
            counts[tag] += 1
    total = max(1, len(books))
    # basically TF-IDF's "IDF" half: log(books / books with the tag). "Fiction" ~ 0, "Cozy cat detective" ~ big
    return lambda tag: math.log(1 + total / counts[tag]) if counts.get(tag) else math.log(1 + total)


def _languages_read(books, seen):
    """The languages this person reads: those of the library books they have opened or rated, or, with none of
    those to go by, the one most of the library is in. Empty when the library does not say."""
    mine = {book["language"] for book in books if book["key"] in seen and book.get("language")}
    if mine:
        return mine
    known = defaultdict(int)
    for book in books:
        if book.get("language"):
            known[book["language"]] += 1
    return {max(known, key=known.get)} if known else set()


def for_you(hub, profile_id, index=None):
    """Unread library books, scored against this person's taste: {book key: {"score", "why"}}.
    index: this person's hub.tag_index, when the caller has it already."""
    index = hub.tag_index(profile_id) if index is None else index
    mine = taste(hub, profile_id, index)
    result = {"have": mine["have"], "need": mine["need"], "ready": mine["ready"], "books": {}}
    if not mine["ready"]:
        return result
    rarity = _rarity(hub, index)
    # The words of each author in their taste, worked out once rather than for every book (see _wrote).
    liked_words = [(author, weight, set(catalogues._words(author))) for author, weight in mine["authors"].items()]
    books = hub.library.books()
    reads = _languages_read(books, mine["seen"])
    for book in books:
        if book["key"] in mine["seen"] or _disliked(book["author"], mine["dislike"]):
            continue
        if book.get("language") and reads and book["language"] not in reads:
            continue  # the French copy of a book is no suggestion for someone who reads in English
        tag_scores = [(mine["tags"][lower] * rarity(lower), tag) for lower, tag in _tags_of(index, book["key"]).items()
                      if mine["tags"].get(lower, 0)]
        author_weights = {}
        for name in _authors(book["author"]):
            words = {word for word in catalogues._words(name) if len(word) > 2}
            author_weights.update((author, weight) for author, weight, theirs in liked_words if words and words <= theirs)
        liked = [author for author, weight in author_weights.items() if weight > 0]
        # a favourite author is worth 3x a matching tag. a rule of thumb, fiddle if it feels off
        score = sum(points for points, _ in tag_scores) + 3 * sum(author_weights.values())
        if score <= 0:
            continue
        why = (["More by " + liked[0]] if liked else []) + [tag for points, tag in sorted(tag_scores, reverse=True) if points > 0][:3]
        result["books"][book["key"]] = {"score": round(score, 2), "why": why[:3]}
    return result


def _picture(items, liked, disliked, rarity):
    """One scope of a taste profile, from the titles in it. Each item: {"tags": {lower: as written}, "sorts": {lower:
    sort of tag}, "authors": [names], "rating": stars or None, "weight": how much it counts, "series": name or None}."""
    stars_given = [item["rating"] for item in items if item["rating"]]
    spread = [sum(1 for stars in stars_given if stars == wanted) for wanted in (1, 2, 3, 4, 5)]
    average = lambda stars: round(sum(stars) / len(stars), 1) if stars else None  # noqa: E731
    overall = average(stars_given)
    tag_books, tag_stars, tag_weight, tag_sort, tag_name = defaultdict(int), defaultdict(list), defaultdict(float), {}, {}
    author_books, author_stars, author_weight = defaultdict(int), defaultdict(list), defaultdict(float)
    for item in items:
        for lower, name in item["tags"].items():
            tag_books[lower] += 1
            tag_weight[lower] += item["weight"]
            tag_name.setdefault(lower, name)
            tag_sort.setdefault(lower, item["sorts"].get(lower, "community"))
            if item["rating"]:
                tag_stars[lower].append(item["rating"])
        for name in item["authors"]:
            author_books[name] += 1
            author_weight[name] += item["weight"]
            if item["rating"]:
                author_stars[name].append(item["rating"])
    liked_lower = {name.lower() for name in liked}
    for name in list(author_weight):
        if name.lower() in liked_lower:
            author_weight[name] += LIKED_WEIGHT
        if name in disliked:
            author_weight.pop(name)
    author_names = {name.lower() for name in author_books}
    said = lambda lower: {"tag": tag_name[lower], "kind": tag_sort[lower], "books": tag_books[lower],  # noqa: E731
                          "average": average(tag_stars[lower])}
    # with stars to go by, only tags on rated titles; with none at all, what is read most stands in
    ranked = sorted(((weight * rarity(lower), lower) for lower, weight in tag_weight.items()
                     if weight > 0 and lower not in TOO_BROAD and lower not in author_names and (tag_stars.get(lower) or not stars_given)),
                    reverse=True)
    # read a good deal of, rated under their own average: at least two rated titles, half a star or more below
    cooler = sorted((lower for lower, stars in tag_stars.items()
                     if len(stars) >= 2 and overall is not None and average(stars) <= overall - 0.5 and lower not in TOO_BROAD),
                    key=lambda lower: (average(tag_stars[lower]), -tag_books[lower]))
    best = sorted(((weight, name) for name, weight in author_weight.items() if weight > 0), reverse=True)
    series = sorted((item for item in items if item["series"] and item["weight"] > 0),
                    key=lambda item: (-(item["rating"] or 0), -item["weight"], item["series"].lower()))
    return {"titles": len(items), "ratings": {"count": len(stars_given), "average": overall, "spread": spread},
            "likes": [said(lower) for _, lower in ranked[:8]], "cooler": [said(lower) for lower in cooler[:4]],
            "authors": [{"name": name, "books": author_books[name], "average": average(author_stars[name]),
                         "liked": name.lower() in liked_lower} for _, name in best[:6]],
            "series": [{"name": item["series"], "rating": item["rating"]} for item in series[:6]]}


def profile(hub, profile_id):
    """A person's taste, for them to look at (Dashboard): how their stars spread, the tags and authors they rate
    best, and the ones they read a good deal of but rate lower. Worked out from the same picture as the suggestions:
    everything finished or rated, and the series followed chapter by chapter that they have read a good deal of.

    {"ready", "have", "need", "titles", "ratings": {"count", "average", "spread": [ones..fives]},
     "likes": [{"tag", "kind", "books", "average"}], "cooler": [the same], "authors": [{"name", "books", "average", "liked"}],
     "series": [{"name", "rating"}], "liked_authors": [names], "disliked_authors": [names],
     "followed": series followed by chapter that count,
     "scopes": {"books": the same picture of the books alone, "graphic": of the graphic novels and series alone}}"""
    con = hub.con()
    index = hub.tag_index(profile_id)
    mine = taste(hub, profile_id, index)
    ratings = {row["book_key"]: row["rating"] for row in con.execute(
        "SELECT book_key, rating FROM ratings WHERE profile_id=?", (profile_id,))}
    finished = {row["book_key"] for row in hub.reading_rows(profile_id) if row["status"] == "finished"}
    keys = hub.library.keys()
    kind_of = hub.kind_index()
    meta = {row["book_key"]: row["author"] for row in con.execute("SELECT book_key, author FROM book_meta")}
    followed = {key: (author, site_tags, title) for key, author, _weight, site_tags, title in _followed(hub, profile_id, ratings)}
    # a series rated as a whole: its name and author, and whether its volumes are graphic novels
    library_series = {}
    for book in hub.library.books():
        if book.get("series"):
            entry = library_series.setdefault(db.series_key(book["series"]), {"name": book["series"], "author": book["author"], "graphic": False})
            entry["graphic"] = entry["graphic"] or kind_of.get(book["key"]) == kinds.GRAPHIC
    items = []
    for key in set(ratings) | finished | set(followed):
        whole = library_series.get(key)
        if key in followed:
            author, site_tags, name = followed[key]
            graphic, series = True, name
        elif whole:
            author, site_tags, graphic, series = whole["author"], (), whole["graphic"], whole["name"]
        else:
            author = keys[key]["author"] if key in keys else meta.get(key, "")
            # a series key the library and the reading site no longer have was a series followed by chapter
            site_tags, graphic, series = (), kind_of.get(key) == kinds.GRAPHIC or key.startswith("series:"), None
        sorts = {tag.lower(): sort for sort, found in index.get(key, {}).items() for tag in reversed(found)}
        rating = ratings.get(key)
        # read a good deal of a followed series but never rated it, or finished and never rated: "it was fine"
        items.append({"tags": _tags_of(index, key, site_tags), "sorts": sorts, "authors": _authors(author), "rating": rating,
                      "weight": RATING_WEIGHT.get(rating, 1), "series": series, "graphic": graphic})
    rarity = _rarity(hub, index)
    prefs = author_prefs(hub, profile_id)
    picture = lambda chosen: _picture(chosen, prefs["like"], prefs["dislike"], rarity)  # noqa: E731
    result = {"ready": mine["ready"], "have": mine["have"], "need": mine["need"],
              "liked_authors": prefs["like"], "disliked_authors": prefs["dislike"], "followed": len(followed)}
    result.update(picture(items))
    result["scopes"] = {"books": picture([item for item in items if not item["graphic"]]),
                        "graphic": picture([item for item in items if item["graphic"]])}
    return result


# -------------------------------------------------- books the library lacks

def favourites(hub, profile_id, mine=None, index=None):
    """The authors and subjects worth asking Open Library about, best first."""
    index = hub.tag_index(profile_id) if index is None else index
    mine = mine or taste(hub, profile_id, index)
    rarity = _rarity(hub, index)
    by_weight = sorted(mine["authors"].items(), key=lambda pair: (-pair[1], pair[0]))
    authors = [author for author, weight in by_weight if weight >= 2][:AUTHORS]
    author_names = {author.lower() for author in mine["authors"]}
    scored = sorted(((weight * rarity(tag), mine["names"][tag]) for tag, weight in mine["tags"].items()
                     if weight > 0 and tag not in TOO_BROAD and tag not in author_names), reverse=True)
    return authors, [name for _, name in scored[:SUBJECT_TRIES]]


def _wrote(author, names):
    """Is ``author`` one of ``names``, give or take initials and spacing?"""
    # words of 3+ letters only, so initials ("J. K.") don't get a vote
    mine = {word for word in catalogues._words(author) if len(word) > 2}
    return bool(mine) and mine <= {word for name in names for word in catalogues._words(name)}


def _english(doc):
    return not doc.get("language") or "eng" in doc["language"]


# What a Hardcover book needs before it is offered as "because you like X". Hardcover gives at most 25 books a page.
HARDCOVER_PAGES, HARDCOVER_PAGE = 2, 25
WELL_FILED = 6      # the word is among the first six genres, moods or tags readers gave it, not an afterthought
WELL_READ = 20      # at least this many Hardcover readers have it, so a book nobody has heard of stays out
WELL_LIKED = 3.4    # and, where it has a rating, readers did not dislike it
PER_AUTHOR = 2


def _other_titles(found):
    """The other names a catalogue has for a book (its title in other languages, mostly), a few of them."""
    return tuple(title for title in found or [] if isinstance(title, str) and title.strip())[:12]


def _hardcover_subject(config, subject, since=None):
    """Books Hardcover's readers file under this genre, mood or tag, most read first: [(title, author, year, other titles)].
    Kept: books that really carry the word and carry it prominently (so a liking for "Pining" brings no books
    about pine trees), first published since `since` (the same rule Open Library's answers follow, so no
    Othello for "Drama"), read by enough people, the first book of a series only, and two books an author at most."""
    since = date.today().year - 35 if since is None else since
    word, found, series_at, by_author = subject.lower(), [], {}, defaultdict(int)
    for page in range(1, HARDCOVER_PAGES + 1):
        docs = catalogues.hardcover_search(config, subject, per_page=HARDCOVER_PAGE, fields="genres,moods,tags",
                                           weights="3,2,1", sort="users_count:desc", page=page)
        for doc in docs:
            filed = any(word in [str(given).lower() for given in (doc.get(name) or [])[:WELL_FILED] if isinstance(given, str)]
                        for name in ("genres", "moods", "tags"))
            names = [name for name in (doc.get("author_names") or []) if isinstance(name, str)]
            year, readers, rating = doc.get("release_year"), doc.get("users_count"), doc.get("rating")
            if not (filed and doc.get("title") and names and isinstance(year, int) and year >= since):
                continue
            if not isinstance(readers, int) or readers < WELL_READ:
                continue
            if isinstance(rating, (int, float)) and rating < WELL_LIKED:
                continue
            series = next((name.lower() for name in doc.get("series_names") or [] if isinstance(name, str) and name), None)
            place = doc.get("featured_series_position")
            place = place if isinstance(place, (int, float)) else 1e9
            author, pick = names[0].lower(), (doc["title"], names[0], year, _other_titles(doc.get("alternative_titles")))
            if series in series_at:
                # the series is on the list already: keep whichever volume comes first in it
                at, kept_place = series_at[series]
                if place < kept_place:
                    found[at], series_at[series] = pick, (at, place)
                continue
            if by_author[author] >= PER_AUTHOR:
                continue
            if series:
                series_at[series] = (len(found), place)
            by_author[author] += 1
            found.append(pick)
        if len(docs) < HARDCOVER_PAGE:
            break
    return found


def candidates(authors, subjects, config=None):
    """Ask the catalogues. Yields (title, author, year, cover id, reason, other titles). The other titles are the
    book's names in other languages, so one the library has under another name is not offered. Authors come from Open Library. Subjects
    come from Hardcover when the library has a Hardcover key (its readers' genres and moods fit "books like this"
    better than a catalogue's subject headings), and from Open Library otherwise or when Hardcover has nothing."""
    for author in authors:
        docs = catalogues._get(SEARCH, {"author": author, "fields": FIELDS, "sort": "editions", "limit": 15}).get("docs") or []
        for doc in docs:
            names = doc.get("author_name") or []
            # Their own books, not anthologies with a story of theirs in.
            if len(names) <= 2 and _english(doc) and _wrote(author, names):
                yield (doc.get("title"), names[0], doc.get("first_publish_year"), doc.get("cover_i"), "More by " + author,
                       _other_titles(doc.get("alternative_title")))
    since, useful = date.today().year - 35, 0
    for subject in subjects:
        if useful >= SUBJECTS:
            break
        if config is not None and (config.hardcover_key or "").strip():
            try:
                liked = _hardcover_subject(config, subject, since)
            except catalogues.LookupError_:
                liked = []  # Hardcover is out of reach or refused the key: Open Library is asked instead
            if liked:
                useful += 1
                for title, author, year, others in liked:
                    yield title, author, year, None, "Because you like " + subject, others
                continue
        query = 'subject:"%s" first_publish_year:[%d TO %d] language:eng' % (subject.replace('"', ""), since, date.today().year + 1)
        docs = catalogues._get(SEARCH, {"q": query, "fields": FIELDS, "sort": "readinglog", "limit": 20}).get("docs") or []
        useful += bool(docs)
        for doc in docs:
            names = doc.get("author_name") or []
            if names and _english(doc):
                yield (doc.get("title"), names[0], doc.get("first_publish_year"), doc.get("cover_i"), "Because you like " + subject,
                       _other_titles(doc.get("alternative_title")))


def refresh(hub, profile_id):
    """Make this week's list for one person. Returns how many books are on it, or None
    when there is nothing to go on yet or outside lookups are switched off."""
    con = hub.con()
    tagged = hub.tag_index(profile_id)
    mine = taste(hub, profile_id, tagged)
    if not mine["ready"] or hub.config.tag_lookups != "on":
        return None
    authors, subjects = favourites(hub, profile_id, mine, tagged)
    index = goodreads.library_index(hub)
    keys = hub.library.keys()
    skip = {row["book_key"] for row in con.execute(
        "SELECT book_key FROM recommendations WHERE profile_id=? AND dismissed=1", (profile_id,))} | mine["seen"]
    by_reason, taken = defaultdict(list), set()
    for title, author, year, cover, reason, others in candidates(authors, subjects, hub.config):
        if not title or not author or _disliked(author, mine["dislike"]):
            continue
        key = goodreads.key_for(hub, title, author, index=index)
        # "Villette, a novel" is the "Villette" they have already read, and "Culpa mía" is the "My Fault" on the server:
        # every name the catalogue has for the book is tried against the library and against what they have read.
        names = {db.make_key(variant, author) for known in (title,) + tuple(others) for variant in goodreads._titles(known)} | {key}
        if key in keys or names & set(index) or names & skip or names & taken:
            continue
        taken |= names
        by_reason[reason].append((key, title, author, year, cover, reason))
    # round robin: one from each author/subject in turn, so it's not twelve books by whoever answered first.
    # the random seed is person + week, so the list stays put all week instead of reshuffling every refresh
    picks, rng = [], random.Random("%s-%s" % (profile_id, date.today().isocalendar()[:2]))
    lists = list(by_reason.values())
    for group in lists:
        head, tail = group[:6], group[6:]
        rng.shuffle(head)
        group[:] = head + tail
    while lists and len(picks) < PER_WEEK:
        for group in list(lists):
            if group and len(picks) < PER_WEEK:
                picks.append(group.pop(0))
            if not group:
                lists.remove(group)
    con.execute("DELETE FROM recommendations WHERE profile_id=? AND dismissed=0", (profile_id,))
    for key, title, author, year, cover, reason in picks:
        con.execute("INSERT OR IGNORE INTO recommendations(profile_id, book_key, title, author, year, cover_id, reason, at, dismissed) "
                    "VALUES(?,?,?,?,?,?,?,?,0)", (profile_id, key, title, author, year, cover, reason, db.now()))
    db.kv_set(con, "recommended:%d" % profile_id, db.now())
    con.commit()
    return len(picks)


def refresh_due(hub, log=None):
    """Once a week for everyone who has read enough."""
    con = hub.con()
    cutoff = (datetime.now(timezone.utc) - timedelta(days=DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    for profile in hub.profiles():
        last = db.kv_get(con, "recommended:%d" % profile["id"])
        if last and last > cutoff:
            continue
        try:
            refresh(hub, profile["id"])
        except catalogues.LookupError_ as exc:
            if log:
                log("suggestions for %s could not be fetched: %s", profile["name"], exc)


def listing(hub, profile_id):
    """This week's list, without anything that has since arrived in the library or been started."""
    con = hub.con()
    keys = hub.library.keys()
    index = goodreads.library_index(hub)
    seen = {row["book_key"] for row in hub.reading_rows(profile_id)}
    dislikes = author_prefs(hub, profile_id)["dislike"]
    books = []
    for row in con.execute("SELECT * FROM recommendations WHERE profile_id=? AND dismissed=0 ORDER BY rowid", (profile_id,)):
        arrived = goodreads.key_for(hub, row["title"], row["author"], index=index) in keys
        if row["book_key"] in seen or _disliked(row["author"], dislikes) or arrived:
            continue
        books.append({"key": row["book_key"], "title": row["title"], "author": row["author"], "year": row["year"],
                      "cover_id": row["cover_id"], "reason": row["reason"]})
    return {"books": books, "updated": db.kv_get(con, "recommended:%d" % profile_id)}


def dismiss(hub, profile_id, book_key):
    con = hub.con()
    con.execute("UPDATE recommendations SET dismissed=1 WHERE profile_id=? AND book_key=?", (profile_id, book_key))
    con.commit()


def forget_profile(hub, profile_id):
    hub.con().execute("DELETE FROM recommendations WHERE profile_id=?", (profile_id,))
    hub.con().execute("DELETE FROM kv WHERE key=?", ("authors:%d" % profile_id,))
