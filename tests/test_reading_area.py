"""Reading apps: the OPDS catalogue, KOReader sync and Komga."""
import base64
import hashlib
import xml.etree.ElementTree as ET

from test_app import FakeKomga, _komga_book, app, client, login, series_server  # noqa: F401

ATOM = "{http://www.w3.org/2005/Atom}"
YOU = {"Authorization": "Basic " + base64.b64encode(b"You:demo").decode()}


def test_a_komga_book_with_no_pages_is_left_alone(app, client, series_server, monkeypatch):
    from bookhub import komga
    # chapter 1 is read on the series server, but Komga couldn't open its file (0 pages, media status ERROR).
    # Komga refuses progress on such a book, and that refusal used to stop everyone's chapter sync.
    fake = FakeKomga(series=[{"id": "s7", "name": "Tower Climber", "url": "/data/mangas/Reading Site (EN)/Tower Climber"}],
                     books=[_komga_book("c1", "/data/x/Chapter 1.cbz", name="Chapter 1", pages=0),
                            _komga_book("c2", "/data/x/Chapter 2.cbz", name="Chapter 2", progress={"completed": True, "page": 10})])
    monkeypatch.setattr(komga, "_call", fake)
    with app.app_context():
        you = app.hub.con().execute("SELECT * FROM profiles WHERE name='You'").fetchone()
        assert komga.sync_chapter_history(app.hub, {"id": "lib"}, you, ("you@x", "pw")) == (0, 1)
    assert fake.written == {}


def test_a_graphic_novel_with_no_pages_is_not_pushed(app, monkeypatch):
    from pathlib import Path
    from bookhub import komga
    with app.app_context():
        hub = app.hub
        you = hub.con().execute("SELECT * FROM profiles WHERE name='You'").fetchone()
        read = {row["book_key"] for row in hub.con().execute("SELECT book_key FROM reading WHERE profile_id=?", (you["id"],))}
        book = next(b for b in hub.library.books() if b["key"] not in read)
        hub.save_reading(you["id"], book["key"], status="finished", source="device")
        monkeypatch.setattr(komga, "placed", lambda hub: {"Moon/Moon - Volume 001.cbz": (Path("x"), [book["key"]])})
        fake = FakeKomga(books=[_komga_book("v1", "/comics/Moon/Moon - Volume 001.cbz", pages=0)])
        monkeypatch.setattr(komga, "_call", fake)
        assert komga.sync_graphic_history(hub, {"id": "lib"}, you, ("you@x", "pw")) == (0, 0)
    assert fake.written == {}


def test_only_admins_are_told_to_edit_komga_accounts(app, client, monkeypatch):
    for name, value in (("komga_url", "http://komga:25600"), ("komga_user", "bookhub@x"), ("komga_pass", "pw"),
                        ("komga_accounts", ""), ("comics_app", "paperback")):
        monkeypatch.setattr(app.hub.config, name, value)
    login(client, "You")
    message = client.get("/api/me/comics-app").get_json()["message"]
    assert "no Komga login" in message and "KOMGA_ACCOUNTS" in message
    client.post("/api/logout")
    login(client, "Nan")
    message = client.get("/api/me/comics-app").get_json()["message"]
    assert "no Komga login" in message and "KOMGA_ACCOUNTS" not in message and "admin" in message


def test_two_library_books_sharing_a_key_get_their_own_entry_ids(app, client, monkeypatch):
    # the library can hold two different files that come out as the same book (same title and author, no ISBN).
    # Atom ids must be unique in a feed, or reading apps fold the two into one
    real_books = app.hub.library.books
    with app.app_context():
        emma = next(b for b in real_books() if b["title"] == "Emma")
    monkeypatch.setattr(app.hub.library, "books", lambda: real_books() + [dict(emma, id=9999)])
    feed = ET.fromstring(client.get("/opds/search?q=emma", headers=YOU).data)
    ids = [entry.find(ATOM + "id").text for entry in feed.findall(ATOM + "entry")]
    assert len(ids) == 2 and len(set(ids)) == 2
    # books with a key of their own keep the id they always had, so apps don't see them as new
    feed = ET.fromstring(client.get("/opds/search?q=persuasion", headers=YOU).data)
    with app.app_context():
        persuasion = next(b for b in real_books() if b["title"] == "Persuasion")
    assert [entry.find(ATOM + "id").text for entry in feed.findall(ATOM + "entry")] == ["urn:bookhub:book:" + persuasion["key"]]


def test_my_books_count_leaves_out_graphic_novels_read_elsewhere(app, client, monkeypatch):
    from bookhub import kinds
    with app.app_context():
        you = app.hub.con().execute("SELECT id FROM profiles WHERE name='You'").fetchone()["id"]
        emma, persuasion = [next(b for b in app.hub.library.books() if b["title"] == t) for t in ("Emma", "Persuasion")]
        for book in (emma, persuasion):
            app.hub.devices.set_shelf(you, book, True)
        shelved = len(app.hub.devices.shelf(you))
    real_index = app.hub.kind_index
    monkeypatch.setattr(app.hub, "kind_index", lambda: dict(real_index(), **{emma["key"]: kinds.GRAPHIC}))
    monkeypatch.setattr(app.hub.config, "comics_app", "paperback")
    root = client.get("/opds", headers=YOU).data.decode()
    assert "%d chosen for You" % (shelved - 1) in root


def test_kosync_shrugs_off_a_body_that_is_not_an_object(client):
    headers = {"x-auth-user": "You", "x-auth-key": hashlib.md5(b"demo").hexdigest()}
    r = client.put("/kosync/syncs/progress", headers=headers, json=["not", "a", "dict"])
    assert r.status_code == 403  # "document not provided", not a crash


def test_a_book_read_elsewhere_takes_the_day_finished_and_a_rating(client):
    login(client, "You")
    add = lambda **more: client.post("/api/me/outside", json=dict({"title": "North and South", "author": "Elizabeth Gaskell"}, **more))  # noqa: E731
    assert add(finished="March").status_code == 400
    assert add(finished="2999-01-01").status_code == 400  # not a day still to come
    assert add(rating=9).status_code == 400 and add(rating="lots").status_code == 400
    added = add(finished="2026-03-14", rating=4).get_json()
    assert added["looking"] is False  # no Prowlarr: nothing to look with
    book = next(b for b in client.get("/api/books?filter=outside").get_json()["books"] if b["title"] == "North and South")
    assert book["rating"] == 4
    with client.application.app_context():
        row = client.application.hub.con().execute("SELECT started, finished FROM reading WHERE book_key=?", (added["book_key"],)).fetchone()
    assert row["finished"] == "2026-03-14" and row["started"] == "2026-03-14"  # not started after it was finished


def test_a_book_read_elsewhere_is_looked_for_and_only_saved_when_asked(app, client, monkeypatch):
    from bookhub import integrations, outsidecopy
    app.hub.config.prowlarr_url, app.hub.config.prowlarr_api_key = "http://prowlarr:9696", "k"
    release = lambda title, seeders=5, guid="g1": {"guid": guid, "indexer_id": 3, "indexer": "Site", "title": title, "size": 1,  # noqa: E731
                                                   "seeders": seeders, "protocol": "torrent", "age_days": 1,
                                                   "format": integrations.guess_format(title)}
    shared, grabbed = [], []
    monkeypatch.setattr(integrations, "prowlarr_search", lambda config, query, limit=60: [dict(r) for r in shared])
    monkeypatch.setattr(integrations, "prowlarr_grab", lambda config, guid, indexer_id: grabbed.append(guid) or True)
    login(client, "You")
    added = client.post("/api/me/outside", json={"title": "North and South", "author": "Elizabeth Gaskell"}).get_json()
    assert added["looking"] is True
    # a book the library already has is not looked for
    assert client.post("/api/me/outside", json={"title": "Dracula", "author": "Bram Stoker"}).get_json()["looking"] is False
    copies = lambda: client.get("/api/me/outside/copies").get_json()  # noqa: E731
    assert copies() == {"found": [], "looking": ["North and South"], "kindle_looking": 0}

    # another book, an audiobook and a copy nobody shares are not it
    shared[:] = [release("Elizabeth Gaskell - Wives and Daughters epub"), release("Elizabeth Gaskell - North and South m4b"),
                 release("Elizabeth Gaskell - North and South epub", seeders=0), release("John Jakes - North and South epub")]
    with app.app_context():
        assert outsidecopy.run(app.hub) == 1 and outsidecopy.run(app.hub) == 0  # looked for once, then not for a day
    assert copies()["found"] == [] and not grabbed

    shared.append(release("Elizabeth Gaskell - North and South (retail) (epub)", guid="g2"))
    with app.app_context():
        state = outsidecopy._load(app.hub)
        for entry in state.values():
            entry["checked"] = "2020-01-01T00:00:00Z"
        from bookhub import db
        db.kv_set(app.hub.con(), outsidecopy.KEY, __import__("json").dumps(state))
        assert outsidecopy.run(app.hub) == 1
    found = copies()["found"]
    assert [book["release"]["title"] for book in found] == ["Elizabeth Gaskell - North and South (retail) (epub)"]
    assert not grabbed  # found is only an offer

    assert client.post("/api/me/outside/copies/save", json={"book_key": "nope"}).status_code == 404
    assert client.post("/api/me/outside/copies/save", json={"book_key": added["book_key"]}).status_code == 200
    assert grabbed == ["g2"] and copies() == {"found": [], "looking": [], "kindle_looking": 0}
    with app.app_context():
        assert app.hub.con().execute("SELECT COUNT(*) FROM requests WHERE guid='g2'").fetchone()[0] == 1

    # No thanks takes a book off the list without fetching anything
    added = client.post("/api/me/outside", json={"title": "Cranford", "author": "Elizabeth Gaskell"}).get_json()
    assert client.post("/api/me/outside/copies/dismiss", json={"book_key": added["book_key"]}).status_code == 200
    assert copies()["looking"] == [] and grabbed == ["g2"]
