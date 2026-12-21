"""Discover: looking a book up in a catalogue, asking for it by name, and the copy the hub finds for it."""

from test_app import app, client, login  # noqa: F401


def _release(integrations, title, seeders=5, guid="g1"):
    return {"guid": guid, "indexer_id": 3, "indexer": "Site", "title": title, "size": 1, "seeders": seeders,
            "protocol": "torrent", "age_days": 1, "format": integrations.guess_format(title)}


def test_a_search_asks_a_catalogue_and_says_what_the_library_has(app, client, monkeypatch):
    from bookhub import bookrequests, catalogues
    asked = []

    def hardcover(config, wanted, **options):
        asked.append(wanted)
        book = {"author_names": ["Susanna Clarke"], "release_year": 2020, "users_count": 4000, "rating": 4.3, "ratings_count": 900, "pages": 272,
                "description": "<p>Piranesi lives in   the House.</p>", "image": {"url": "https://assets.hardcover.app/editions/1/p.jpg"}}
        return [dict(book, title="Summary of Piranesi", author_names=["Crib Notes"], users_count=40),            # a study guide
                dict(book, title="Piranesi & Other Stories", users_count=2, image={"url": "https://elsewhere.example/p.jpg"}),  # hardly read
                dict(book, title="Piranesi"),
                dict(book, title="Piranesi"),                                                                    # listed twice
                dict(book, title="Orgullo y prejuicio", author_names=["Jane Austen"], users_count=900, alternative_titles=["Pride and Prejudice"]),
                dict(book, title="No author", author_names=[])]

    monkeypatch.setattr(catalogues, "hardcover_search", hardcover)
    app.hub.config.tag_lookups, app.hub.config.hardcover_key = "on", "abc"
    login(client, "You")
    assert client.get("/api/discover/books?q=p").status_code == 400
    data = client.get("/api/discover/books?q=piranesi").get_json()
    assert data["source"] == "Hardcover" and asked == ["piranesi"]
    # the book people read first, no study guide, nothing twice, the hardly read edition last
    assert [book["title"] for book in data["books"]] == ["Piranesi", "Orgullo y prejuicio", "Piranesi & Other Stories"]
    first, austen, rare = data["books"]
    assert first["about"] == "Piranesi lives in the House." and first["rating"] == 4.3 and first["pages"] == 272
    assert first["cover"].startswith("https://assets.hardcover.app/") and rare["cover"] == ""  # only Hardcover's own picture store
    assert first["library_id"] is None and first["request"] is None
    assert austen["library_id"]  # the library has it under its English name
    # Hardcover with nothing to say, or away: Open Library answers
    monkeypatch.setattr(catalogues, "hardcover_search", lambda config, wanted, **options: [])
    monkeypatch.setattr(catalogues, "_get", lambda url, params, headers=None: {"docs": [
        {"title": "Piranesi", "author_name": ["Susanna Clarke"], "first_publish_year": 2020, "cover_i": 7, "ratings_average": 4.26, "ratings_count": 12}]})
    data = client.get("/api/discover/books?q=piranesi").get_json()
    assert data["source"] == "Open Library" and data["books"][0]["cover"] == "https://covers.openlibrary.org/b/id/7-M.jpg"
    # with lookups switched off there is no catalogue to ask, and the page falls back to the download sites
    app.hub.config.tag_lookups = "off"
    assert client.get("/api/discover/books?q=piranesi").status_code == 409
    assert bookrequests.popular(app.hub) == []


def test_asking_for_a_book_sends_the_best_copy_or_keeps_looking(app, client, monkeypatch):
    from bookhub import bookrequests, integrations
    shared, grabbed = [], []
    monkeypatch.setattr(integrations, "prowlarr_search", lambda config, query, limit=60: [dict(release) for release in shared])
    monkeypatch.setattr(integrations, "prowlarr_grab", lambda config, guid, indexer_id: grabbed.append(guid) or True)
    login(client, "You")
    book = {"title": "Piranesi", "author": "Susanna Clarke", "year": 2020, "cover": "https://assets.hardcover.app/editions/1/p.jpg"}
    assert client.post("/api/discover/request", json=book).status_code == 409  # downloading is not set up
    app.hub.config.prowlarr_url, app.hub.config.prowlarr_api_key = "http://prowlarr:9696", "k"
    assert client.post("/api/discover/request", json={"author": "Nobody"}).status_code == 400
    # the library has it already: nothing is asked for
    here = client.post("/api/discover/request", json={"title": "Dracula", "author": "Bram Stoker"}).get_json()
    assert here["library_id"] and here["request"] is None and not grabbed

    # somebody shares it: the EPUB goes to the download client, and the request says so
    shared[:] = [_release(integrations, "Susanna Clarke - Piranesi (2020) PDF", guid="pdf"), _release(integrations, "Susanna Clarke - Piranesi (2020) EPUB", guid="epub"),
                 _release(integrations, "Susanna Clarke - Piranesi audiobook m4b", guid="audio")]
    got = client.post("/api/discover/request", json=book).get_json()
    assert grabbed == ["epub"] and got["request"]["state"] == "sent" and got["request"]["release"].endswith("EPUB") and not got["already"]
    assert got["request"]["cover"] == book["cover"] and got["request"]["mine"] is True
    with app.app_context():
        assert app.hub.con().execute("SELECT COUNT(*) FROM requests WHERE guid='epub'").fetchone()[0] == 1  # Downloads knows of it
    # asking again does not download it twice
    again = client.post("/api/discover/request", json=book).get_json()
    assert again["already"] is True and again["request"]["id"] == got["request"]["id"] and grabbed == ["epub"]

    # nobody shares this one: it stays on the list and is looked for once a day
    shared[:] = []
    wanted = {"title": "The Starless Sea", "author": "Erin Morgenstern", "cover": "https://evil.example/x.jpg"}
    kept = client.post("/api/discover/request", json=wanted).get_json()["request"]
    assert kept["state"] == "looking" and kept["looks"] == 1 and kept["cover"] == ""  # a picture from anywhere else is not kept
    with app.app_context():
        assert bookrequests.run(app.hub) == 0  # looked for a moment ago
        app.hub.con().execute("UPDATE book_requests SET checked='2020-01-01T00:00:00Z' WHERE id=?", (kept["id"],))
        app.hub.con().commit()
        shared[:] = [_release(integrations, "Erin Morgenstern - The Starless Sea epub", guid="sea")]
        assert bookrequests.run(app.hub) == 1
    listed = {request["title"]: request for request in client.get("/api/discover/requests").get_json()["requests"]}
    assert grabbed == ["epub", "sea"] and listed["The Starless Sea"]["state"] == "sent" and listed["Piranesi"]["by"] == "You"
    # a search now says who asked for it
    monkeypatch.setattr(bookrequests, "find", lambda config, query: ([{"title": "Piranesi", "author": "Susanna Clarke", "others": []}], "Hardcover"))
    marked = client.get("/api/discover/books?q=piranesi").get_json()["books"][0]
    assert marked["request"] == {"id": got["request"]["id"], "state": "sent", "by": "You"}


def test_a_request_is_given_up_on_after_two_weeks_and_can_be_looked_for_again(app, client, monkeypatch):
    from bookhub import bookrequests, integrations
    shared, grabbed = [], []
    monkeypatch.setattr(integrations, "prowlarr_search", lambda config, query, limit=60: [dict(release) for release in shared])
    monkeypatch.setattr(integrations, "prowlarr_grab", lambda config, guid, indexer_id: grabbed.append(guid) or True)
    app.hub.config.prowlarr_url, app.hub.config.prowlarr_api_key = "http://prowlarr:9696", "k"
    login(client, "You")
    asked = client.post("/api/discover/request", json={"title": "The Starless Sea", "author": "Erin Morgenstern"}).get_json()["request"]
    with app.app_context():
        con = app.hub.con()
        con.execute("UPDATE book_requests SET looks=?, checked='2020-01-01T00:00:00Z' WHERE id=?", (bookrequests.MAX_LOOKS - 1, asked["id"]))
        con.commit()
        assert bookrequests.run(app.hub) == 1
        assert con.execute("SELECT state FROM book_requests WHERE id=?", (asked["id"],)).fetchone()["state"] == "gave_up"
        assert bookrequests.run(app.hub) == 0  # given up on: not looked for by itself any more
    # Look again starts it afresh, and finds the copy that has since turned up
    shared[:] = [_release(integrations, "Erin Morgenstern - The Starless Sea epub", guid="sea")]
    again = client.post("/api/discover/requests/%d/again" % asked["id"]).get_json()["request"]
    assert again["state"] == "sent" and grabbed == ["sea"]

    # somebody else cannot take my request away; an admin can
    client.post("/api/logout")
    login(client, "Nan")
    assert client.delete("/api/discover/requests/%d" % asked["id"]).status_code == 404
    client.post("/api/logout")
    login(client, "Partner")
    assert client.delete("/api/discover/requests/%d" % asked["id"]).status_code == 200
    assert asked["id"] not in [request["id"] for request in client.get("/api/discover/requests").get_json()["requests"]]


def test_a_request_is_done_once_the_library_has_the_book(app, client, monkeypatch):
    from bookhub import bookrequests, integrations
    monkeypatch.setattr(integrations, "prowlarr_search", lambda config, query, limit=60: [])
    app.hub.config.prowlarr_url, app.hub.config.prowlarr_api_key = "http://prowlarr:9696", "k"
    login(client, "You")
    with app.app_context():
        con = app.hub.con()
        # asked for before the library had it (as if it has just been imported)
        from bookhub import db, goodreads
        key = goodreads.key_for(app.hub, "Dracula", "Bram Stoker")
        con.execute("INSERT INTO book_requests(profile_id, book_key, title, author, state, created) VALUES(1,?,?,?,'sent',?)", (key, "Dracula", "Bram Stoker", db.now()))
        con.commit()
    listed = client.get("/api/discover/requests").get_json()["requests"]
    assert listed[0]["state"] == "arrived" and listed[0]["library_id"]


def test_hardcover_covers_are_passed_through_small(client, monkeypatch):
    import io
    from PIL import Image
    from bookhub import covers
    big = io.BytesIO()
    Image.new("RGB", (1000, 1500), "#335577").save(big, "JPEG")
    monkeypatch.setattr(covers, "fetch", lambda url: big.getvalue())
    login(client, "You")
    reply = client.get("/api/covers/preview?url=https://assets.hardcover.app/editions/1/p.jpg")
    assert reply.status_code == 200 and Image.open(io.BytesIO(reply.data)).size == (360, 540)
    assert covers._allowed("https://assets.hardcover.app/editions/1/p.jpg") and not covers._allowed("https://assets.hardcover.app/../x.jpg")
    assert not covers._allowed("https://assets.hardcover.app.evil.example/x.jpg")
