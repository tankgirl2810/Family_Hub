"""The Kindle diary: a file from the export script, brought in now and then, says how far each book is."""
from datetime import date

from test_app import app, client, login  # noqa: F401

from bookhub import kindle


def export(*books):
    return {"source": "kindle-web", "exported": "2026-11-08T00:00:00Z", "books": [
        {"asin": asin, "title": title, "authors": [author], "origin": origin, "position": position}
        for asin, title, author, origin, position in books]}


def me(app, name="You"):
    return next(profile["id"] for profile in app.hub.profiles() if profile["name"] == name)


def test_each_file_brought_in_is_a_day_in_the_diary(app):
    with app.app_context():
        pid = me(app)
        first = export(("B0BN96R1M5", "Desire in His Blood (Brides of the Kylorr Book 1)", "Draven, Zoey:", "KINDLE_UNLIMITED", 2523),
                       ("B000000001", "Court of Tricksters", "Prater, S. L.:", "PURCHASE", 1))
        counts = kindle.bring_in(app.hub, pid, first, today=date(2026, 11, 1))
        assert counts == {"books": 2, "new": 2, "moved": 0, "started": 1}
        shelf = {book["asin"]: book for book in kindle.library(app.hub, pid)["books"]}
        started = shelf["B0BN96R1M5"]
        # "Draven, Zoey:" is how Amazon writes it
        assert started["author"] == "Zoey Draven" and started["status"] == "reading" and started["unlimited"]
        assert started["days"] == [] and shelf["B000000001"]["status"] == "none"  # nothing to compare the first file with

        # a week later one moved on, the other was opened
        kindle.bring_in(app.hub, pid, export(("B0BN96R1M5", "Desire in His Blood (Brides of the Kylorr Book 1)", "Draven, Zoey:", "", 4100),
                                              ("B000000001", "Court of Tricksters", "Prater, S. L.:", "", 60)), today=date(2026, 11, 8))
        # the same day twice keeps the furthest place, and a file where Amazon did not answer for a book keeps its place
        kindle.bring_in(app.hub, pid, export(("B0BN96R1M5", "Desire in His Blood (Brides of the Kylorr Book 1)", "Draven, Zoey:", "", 3000)),
                        today=date(2026, 11, 8))
        kindle.bring_in(app.hub, pid, export(("B0BN96R1M5", "Desire in His Blood (Brides of the Kylorr Book 1)", "Draven, Zoey:", "", None)),
                        today=date(2026, 11, 9))
        shelf = {book["asin"]: book for book in kindle.library(app.hub, pid)["books"]}
        assert shelf["B0BN96R1M5"]["days"] == ["2026-11-08"]
        assert shelf["B000000001"]["days"] == ["2026-11-08"] and shelf["B000000001"]["status"] == "reading"


def test_a_file_that_is_not_from_the_script_is_refused(client):
    login(client, "You")
    for bad in (None, [], {"books": []}, {"source": "kindle-web", "books": "lots"}, {"source": "kindle-web", "books": [{"asin": "x", "title": "y"}]}):
        assert client.post("/api/me/kindle", json=bad).status_code == 400
    assert client.post("/api/me/kindle/B0BN96R1M5/finished", json={}).status_code == 404


def test_finished_is_pressed_and_the_book_is_in_the_library_search(client):
    login(client, "You")
    got = client.post("/api/me/kindle", json=export(("B0BN96R1M5", "Desire in His Blood", "Draven, Zoey:", "KINDLE_UNLIMITED", 2523),
                                                    ("B000000002", "A Girl Like Her", "Gibson, Ava:", "PURCHASE", 1))).get_json()
    assert got["books"] and got["new"] == 2
    listed = {book["title"]: book for book in client.get("/api/books").get_json()["books"]}
    # both are found in the library search, marked Kindle, the started one as being read
    assert listed["A Girl Like Her"]["kindle"] and not listed["A Girl Like Her"]["in_library"]
    assert listed["Desire in His Blood"]["status"] == "reading"

    reply = client.post("/api/me/kindle/B0BN96R1M5/finished", json={"day": "2026-11-07"}).get_json()
    shelf = reply["books"]
    # it says where the book comes in the year (as Finished on a library book does), but only when that day is this year
    assert ("finished" in reply) == (date.today().year == 2026)
    assert "finished" not in client.post("/api/me/kindle/B000000002/finished", json={"day": "2020-05-01"}).get_json()
    done = next(book for book in shelf if book["asin"] == "B0BN96R1M5")
    assert done["status"] == "finished" and done["finished"] == "2026-11-07"
    # a later file does not undo it
    client.post("/api/me/kindle", json=export(("B0BN96R1M5", "Desire in His Blood", "Draven, Zoey:", "", 2600)))
    again = next(book for book in client.get("/api/me/kindle").get_json()["books"] if book["asin"] == "B0BN96R1M5")
    assert again["status"] == "finished"
    undone = client.post("/api/me/kindle/B0BN96R1M5/finished", json={"finished": False}).get_json()["books"]
    assert next(book for book in undone if book["asin"] == "B0BN96R1M5")["status"] == "reading"


def outside_books(client):
    return {book["title"]: book for book in client.get("/api/books?filter=outside").get_json()["books"]}


def test_kindle_in_the_title_becomes_a_mark_and_stays_when_a_copy_arrives(app, client):
    login(client, "You")
    # said in the title (a script that can only send a title), or said outright
    added = client.post("/api/me/outside", json={"title": "North and South [Kindle]", "author": "Elizabeth Gaskell"}).get_json()
    client.post("/api/me/outside", json={"title": "Cranford", "author": "Elizabeth Gaskell", "kindle": True})
    client.post("/api/me/outside", json={"title": "Ruth", "author": "Elizabeth Gaskell"})
    books = outside_books(client)
    assert "North and South [Kindle]" not in books and added["book_key"] == "ta:north-and-south|elizabeth-gaskell"
    assert books["North and South"]["kindle"] and books["Cranford"]["kindle"] and not books["Ruth"]["kindle"]
    # a book the library holds, read on Kindle: the copy is there and the card still says where it was read
    client.post("/api/me/outside", json={"title": "Dracula [Kindle]", "author": "Bram Stoker"})
    dracula = next(book for book in client.get("/api/books").get_json()["books"] if book["title"] == "Dracula")
    assert dracula["in_library"] and dracula["kindle"]
    assert client.get("/api/books/%d" % dracula["id"]).get_json()["kindle"] is True


def test_titles_already_saved_with_kindle_on_the_end_are_put_right(app, client):
    from bookhub import db, outsidecopy
    login(client, "You")
    with app.app_context():
        pid = me(app)
        # as the build before this one saved them
        key = db.make_key("Freeing Luka [Kindle]", "Victoria Aveline")
        app.hub.save_reading(pid, key, status="finished", finished="2025-10-15", title="Freeing Luka [Kindle]", author="Victoria Aveline")
        app.hub.set_rating(key, pid, 5)
        outsidecopy.queue(app.hub, pid, key, "Freeing Luka [Kindle]", "Victoria Aveline")
        assert kindle.adopt_title_marks(app.hub) == 1 and kindle.adopt_title_marks(app.hub) == 0
        entry, = outsidecopy._load(app.hub).values()
        assert entry["title"] == "Freeing Luka" and entry["source"] == outsidecopy.KINDLE
    book = outside_books(client)["Freeing Luka"]
    assert book["kindle"] and book["rating"] == 5 and book["finished"] == "2025-10-15" and book["status"] == "finished"


def test_not_finished_is_kept_but_not_counted(app, client):
    login(client, "You")
    before = client.get("/api/stats/me").get_json()
    assert client.post("/api/me/outside", json={"title": "Ruth", "author": "Elizabeth Gaskell", "status": "dnf",
                                                "finished": "2026-03-14"}).status_code == 200
    after = client.get("/api/stats/me").get_json()
    assert after["read_year"] == before["read_year"] and after["read_books"] == before["read_books"]
    assert len(after["reading_now"]) == len(before["reading_now"])
    book = outside_books(client)["Ruth"]
    assert book["status"] == "dnf" and book["finished"] is None


def test_a_book_read_elsewhere_can_be_edited_and_removed(app, client):
    login(client, "You")
    key = client.post("/api/me/outside", json={"title": "Nroth and South", "author": "E Gaskell", "rating": 2}).get_json()["book_key"]
    fixed = client.post("/api/me/outside/edit", json={"book_key": key, "title": "North and South", "author": "Elizabeth Gaskell", "pages": 521,
                                                      "status": "finished", "finished": "2026-02-01", "rating": 5, "kindle": True}).get_json()
    books = outside_books(client)
    book = books["North and South"]
    assert "Nroth and South" not in books and fixed["book_key"] == book["key"] != key
    assert (book["rating"], book["pages"], book["finished"], book["kindle"], book["editable"]) == (5, 521, "2026-02-01", True, True)
    # same book, small changes: the key stays, the day is kept when left blank, the rating and mark can be taken off
    client.post("/api/me/outside/edit", json={"book_key": book["key"], "title": "North and South", "author": "Elizabeth Gaskell",
                                              "status": "finished", "finished": "", "rating": 0, "kindle": False})
    book = outside_books(client)["North and South"]
    assert (book["rating"], book["finished"], book["kindle"]) == (0, "2026-02-01", False)
    # not a library book, and not somebody else's
    dracula = next(item for item in client.get("/api/books").get_json()["books"] if item["title"] == "Dracula")
    assert not dracula["editable"]
    assert client.post("/api/me/outside/remove", json={"book_key": dracula["key"]}).status_code == 404
    login(client, "Partner")
    assert client.post("/api/me/outside/edit", json={"book_key": book["key"], "title": "X"}).status_code == 404
    assert client.post("/api/me/outside/remove", json={"book_key": book["key"]}).status_code == 404
    login(client, "You")
    assert client.post("/api/me/outside/remove", json={"book_key": book["key"]}).status_code == 200
    assert "North and South" not in outside_books(client)


def test_kindle_books_are_looked_for_once_a_week_until_found(app, client, monkeypatch):
    import json
    from bookhub import db, integrations, outsidecopy
    app.hub.config.prowlarr_url, app.hub.config.prowlarr_api_key = "http://prowlarr:9696", "k"
    asked = []
    monkeypatch.setattr(integrations, "prowlarr_search", lambda config, query, limit=60: asked.append(query) or [])
    login(client, "You")
    client.post("/api/me/kindle", json=export(("B0BN96R1M5", "Desire in His Blood (Brides of the Kylorr Book 1)", "Draven, Zoey:", "KINDLE_UNLIMITED", 20)))
    client.post("/api/me/outside", json={"title": "Cranford [Kindle]", "author": "Elizabeth Gaskell"})
    copies = client.get("/api/me/outside/copies").get_json()
    assert copies["kindle_looking"] == 2 and copies["looking"] == []

    with app.app_context():
        assert outsidecopy.run(app.hub, limit=5) == 2
        # asked for by the title people use, not the shop's
        assert "Desire in His Blood Zoey Draven" in asked
        assert outsidecopy.run(app.hub, limit=5) == 0
        state = outsidecopy._load(app.hub)
        for entry in state.values():  # two days on: a typed-in book would be due, a Kindle one is not
            entry["checked"], entry["looks"] = "2026-12-14T00:00:00Z", 50
        db.kv_set(app.hub.con(), outsidecopy.KEY, json.dumps(state))
        monkeypatch.setattr(outsidecopy.time, "time", lambda: 1797379200.0)  # 2026-12-16
        assert outsidecopy.run(app.hub, limit=5) == 0
        monkeypatch.setattr(outsidecopy.time, "time", lambda: 1797379200.0 + 6 * 86400)
        assert outsidecopy.run(app.hub, limit=5) == 2      # a week on, and still on the list after fifty looks
        assert len(outsidecopy._load(app.hub)) == 2
    # No thanks sticks: the next Kindle file does not start the looking again
    key = next(book["key"] for book in client.get("/api/me/kindle").get_json()["books"])
    client.post("/api/me/outside/copies/dismiss", json={"book_key": key})
    client.post("/api/me/kindle", json=export(("B0BN96R1M5", "Desire in His Blood (Brides of the Kylorr Book 1)", "Draven, Zoey:", "KINDLE_UNLIMITED", 30)))
    assert client.get("/api/me/outside/copies").get_json()["kindle_looking"] == 1


def test_kindle_books_get_tags_and_pages_without_a_copy(app, client, monkeypatch):
    from bookhub import catalogues
    login(client, "You")
    client.post("/api/me/outside", json={"title": "Cranford [Kindle]", "author": "Elizabeth Gaskell"})
    client.post("/api/me/outside", json={"title": "Ruth", "author": "Elizabeth Gaskell"})  # not a Kindle book: left alone
    asked = []
    monkeypatch.setattr(catalogues, "SOURCES", [("openlibrary", lambda config, book: asked.append(book["title"]) or ["Villages", "Classic fiction"])])
    monkeypatch.setattr(catalogues, "open_library_doc", lambda book, fields: {"number_of_pages_median": 257})
    monkeypatch.setattr(catalogues.time, "sleep", lambda s: None)
    with app.app_context():
        app.hub.catalogues.run()
        assert "Cranford" in asked and "Ruth" not in asked
        asked.clear()
        app.hub.catalogues.run()
        assert asked == []  # asked once, not every minute
    books = outside_books(client)
    assert books["Cranford"]["pages"] == 257 and {"Villages", "Classic fiction"} <= set(books["Cranford"]["tags"]["community"])
    assert not books["Ruth"]["pages"]


def test_a_csv_of_kindle_books_is_shown_first_and_brought_in_on_a_yes(app, client):
    login(client, "You")
    client.post("/api/me/outside", json={"title": "Freeing Luka [Kindle]", "author": "Victoria Aveline"})  # already here
    sheet = ("ASIN,Product Name,Author,End_Time\n"
             "B01,Freeing Luka (Clecanian Series Book 1),\"Aveline, Victoria\",2025-10-15T08:00:00Z\n"
             "B02,A Darkness So Sweet,Emma Hamm,2025-10-01T08:00:00Z\n"
             "B02,A Darkness So Sweet,Emma Hamm,2025-10-19T21:00:00Z\n"
             "B03,These Eternal Bones (Bones Book 2),Maggie Fern,\n"
             "B04,Not Available,,\n")
    seen = client.post("/api/me/outside/import", json={"text": sheet}).get_json()
    assert (seen["books"], seen["already"], seen["new"], seen["finished"], seen["dnf"], seen["saved"]) == (3, 1, 2, 1, 1, False)
    assert "A Darkness So Sweet" not in outside_books(client)  # only a look so far
    assert client.post("/api/me/outside/import", json={"text": sheet, "save": True}).get_json()["saved"] is True
    books = outside_books(client)
    sweet, bones = books["A Darkness So Sweet"], books["These Eternal Bones"]
    assert (sweet["status"], sweet["finished"], sweet["kindle"], sweet["author"]) == ("finished", "2025-10-19", True, "Emma Hamm")
    assert bones["status"] == "dnf" and bones["kindle"] and bones["editable"]
    # a second time there is nothing new, and a file without titles says which columns it has
    assert client.post("/api/me/outside/import", json={"text": sheet, "save": True}).get_json()["new"] == 0
    refused = client.post("/api/me/outside/import", json={"text": "ASIN,start_timestamp\nB01,2025-01-01\n"})
    assert refused.status_code == 400 and "asin" in refused.get_json()["error"]
    assert client.post("/api/me/outside/import", json={"text": ["x"]}).status_code == 400


def test_a_title_with_by_or_in_is_found_as_a_title_and_the_library_can_show_only_kindle_books(app, client):
    import json
    login(client, "You")
    client.post("/api/me/outside", json={"title": "Stolen by an Alien [Kindle]", "author": "Amanda Milo"})
    client.post("/api/me/outside", json={"title": "Desire in His Blood", "author": "Zoey Draven", "status": "dnf"})
    term = lambda fields, value: {"fields": fields, "value": value, "sign": "+"}  # noqa: E731
    words = ["title", "author", "series", "tag"]

    def search(terms, plain=None):
        query = {"terms": json.dumps(terms)}
        if plain:
            query["plain"] = json.dumps(plain)
        got = client.get("/api/books", query_string=query).get_json()
        return [book["title"] for book in got["books"]], got["plain_used"]
    # as the page reads what was typed: "Stolen" by the author "an Alien", "Desire" with the tag "His Blood"
    typed = [term(words, "Stolen"), term(["author"], "an Alien")]
    assert search(typed) == ([], False)
    assert search(typed, [term(words, "Stolen by an Alien")]) == (["Stolen by an Alien"], True)
    assert search([term(words, "Desire"), term(["tag"], "His Blood")], [term(words, "Desire in His Blood")]) == (["Desire in His Blood"], True)
    # "by" meant as an author still works: no title or author has all of "dracula by stoker"
    assert search([term(words, "dracula"), term(["author"], "stoker")], [term(words, "dracula by stoker")]) == (["Dracula"], False)

    titles = lambda show: {book["title"] for book in client.get("/api/books?filter=" + show).get_json()["books"]}  # noqa: E731
    assert titles("kindle") == {"Stolen by an Alien"} and titles("dnf") == {"Desire in His Blood"}
    assert {"Stolen by an Alien", "Desire in His Blood"} <= titles("outside") and "Dracula" not in titles("outside")


def test_kindle_books_get_a_cover_from_amazon_by_their_number_else_open_library(app, client, monkeypatch):
    from bookhub import covers
    login(client, "You")
    picture = covers.title_cover("A cover", "Somebody")
    asked = []
    monkeypatch.setattr(covers, "amazon", lambda asin: asked.append(asin) or (picture if asin == "B0BN96R1M5" else None))
    monkeypatch.setattr(covers, "options", lambda book: [{"url": "https://covers.openlibrary.org/b/id/1-L.jpg"}] if book["title"] == "Cranford" else [])
    monkeypatch.setattr(covers, "fetch", lambda url: picture)
    assert client.post("/api/me/outside", json={"title": "Desire in His Blood [Kindle]", "author": "Zoey Draven", "asin": "b0bn96r1m5"}).status_code == 200
    client.post("/api/me/outside", json={"title": "Cranford", "author": "Elizabeth Gaskell", "kindle": True, "asin": "not one"})
    client.post("/api/me/outside", json={"title": "Ruth", "author": "Elizabeth Gaskell", "kindle": True})
    client.post("/api/me/outside", json={"title": "Sylvia's Lovers", "author": "Elizabeth Gaskell"})  # not a Kindle book: no cover looked for
    with app.app_context():
        assert app.hub.covers.find_kindle(limit=10) == 2
        assert asked == ["B0BN96R1M5"]  # only a real Amazon number is asked about
        assert app.hub.covers.find_kindle(limit=10) == 0  # Ruth has none: not asked again every minute
    books = outside_books(client)
    assert books["Desire in His Blood"]["has_cover"] and books["Cranford"]["has_cover"]
    assert not books["Ruth"]["has_cover"] and not books["Sylvia's Lovers"]["has_cover"]
    assert books["Desire in His Blood"]["asin"] == "B0BN96R1M5" and books["Cranford"]["asin"] == ""
    shown = client.get("/api/covers/outside", query_string={"key": books["Desire in His Blood"]["key"]})
    assert shown.status_code == 200 and shown.mimetype == "image/jpeg"
    assert client.get("/api/covers/outside", query_string={"key": books["Ruth"]["key"]}).status_code == 404
    # the number turns up later (typed on the edit form): Ruth is looked for again straight away
    monkeypatch.setattr(covers, "amazon", lambda asin: picture)
    client.post("/api/me/outside/edit", json={"book_key": books["Ruth"]["key"], "title": "Ruth", "author": "Elizabeth Gaskell",
                                              "kindle": True, "asin": "B000000001"})
    with app.app_context():
        assert app.hub.covers.find_kindle(limit=10) == 1


def test_a_kindle_file_joins_the_book_already_typed_in_and_leaves_not_finished_alone(app, client):
    login(client, "You")
    key = client.post("/api/me/outside", json={"title": "Desire in His Blood [Kindle]", "author": "Zoey Draven", "status": "dnf"}).get_json()["book_key"]
    client.post("/api/me/kindle", json=export(("B0BN96R1M5", "Desire in His Blood (Brides of the Kylorr Book 1)", "Draven, Zoey:", "KINDLE_UNLIMITED", 2523)))
    books = [book for book in client.get("/api/books?filter=kindle").get_json()["books"] if book["title"].startswith("Desire")]
    assert [(book["key"], book["status"]) for book in books] == [(key, "dnf")]  # one entry, still given up on
    with app.app_context():
        assert kindle.asins(app.hub)[key] == "B0BN96R1M5"  # and the file brought its Amazon number
