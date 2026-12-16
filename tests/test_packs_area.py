"""Whole-show downloads, the book search that does not wait for slow sites, and film suggestions."""
import json
import time

from test_app import app, client, login  # noqa: F401

from bookhub import db, integrations, media


# ------------------------------------------------------------------ reading a release name

VOYAGER = {"title": "Star Trek: Voyager", "sortTitle": "star trek voyager", "alternateTitles": [],
           "seasons": [{"seasonNumber": n, "statistics": {"totalEpisodeCount": 0 if n == 0 else 20}} for n in range(0, 8)]}


def test_the_seasons_in_a_release_name():
    assert media._pack_seasons("Star Trek Voyager.1995.S01-S07.1080p.H265", 7) == set(range(1, 8))
    assert media._pack_seasons("Star Trek Voyager Complete S01-7 480p x264", 7) == set(range(1, 8))
    assert media._pack_seasons("Star Trek Voyager Complete Season 1 7 480p x264 aac 2 0 (MKV)", 7) == set(range(1, 8))
    assert media._pack_seasons("Star Trek Voyager (1995) Seasons 1 to 3 DVD", 7) == {1, 2, 3}
    assert media._pack_seasons("Star Trek Voyager - The Complete Series 1080p", 7) == set(range(1, 8))
    assert media._pack_seasons("STAR TREK VOYAGER - Season 1-2-3-4-5-6-7 Complete x264", 7) == set(range(1, 8))
    assert media._pack_seasons("Star Trek Voyager (1995) Season 1 7 S01 S07 (480p DVD", 7) == set(range(1, 8))
    # one season, or one episode, is not a pack of several
    assert media._pack_seasons("Star Trek Voyager S01 AI Upscale 720p", 7) is None
    assert media._pack_seasons("Star Trek Voyager Complete Season 3 720p", 7) is None
    assert media._pack_seasons("Star Trek Voyager S01E01-E05 1080p", 7) is None
    assert media._pack_seasons("Star Trek Voyager S03 1080p", 7) is None


def test_a_release_is_only_about_the_show_it_names():
    names = media._show_names(VOYAGER)
    assert media._about_show("Star Trek Voyager.1995.S01-S07.1080p", names)
    assert media._about_show("[Group] Star.Trek.Voyager.S01-S07", names)
    assert media._about_show("Star Trek - Voyager Complete Series", names)
    original = media._show_names({"title": "Star Trek", "alternateTitles": [{"title": "Star Trek: The Original Series"}]})
    assert not media._about_show("Star Trek Voyager S01-S07", original)  # a different show that starts the same way
    assert media._about_show("Star Trek 1966 S01-S03 1080p", original)
    assert media._about_show("Star Trek The Original Series S01-S03", original)


def test_aired_seasons_leave_out_specials_and_empty_seasons():
    show = {"seasons": [{"seasonNumber": 0, "statistics": {"totalEpisodeCount": 4}}, {"seasonNumber": 1, "statistics": {"totalEpisodeCount": 10}},
                        {"seasonNumber": 2, "statistics": {"totalEpisodeCount": 0}}]}
    assert media._aired_seasons(show) == {1}


# ------------------------------------------------------------------ the whole show in one download

class FakeSonarr:
    name = "sonarr"

    def __init__(self, show, queue=(), scan=()):
        self.show, self.queue, self.scan, self.calls = show, list(queue), list(scan), []

    def __call__(self, method, path, **kw):
        self.calls.append((method, path, kw))
        if method == "GET" and path == "manualimport":
            return self.scan
        if method == "POST" and path == "command":
            return {"id": 77}
        if method == "PUT" and path.startswith("series/"):
            self.show = kw["json"]
        return None

    def get(self, path, **params):
        self.calls.append(("GET", path, params))
        if path.startswith("series/"):
            return dict(self.show)
        if path == "queue":
            return {"records": self.queue}
        if path.startswith("command/"):
            return {"status": "completed"}
        return []


class FakeQbit:
    """qBittorrent's add, info (by tag), queue moves and delete."""

    def __init__(self):
        self.torrents, self.moves, self.deleted = [], [], []

    def get(self, url, params=None, timeout=None):
        tag = (params or {}).get("tag")
        found = [torrent for torrent in self.torrents if not tag or tag in torrent["tags"]]
        return type("Reply", (), {"json": lambda self: found, "status_code": 200})()

    def post(self, url, data=None, files=None, timeout=None):
        if url.endswith("/torrents/add"):
            self.torrents.append({"hash": "ABC123", "name": "Show.S01-S03", "tags": data.get("tags", ""), "progress": 0, "state": "metaDL",
                                  "content_path": "/data/torrents/tv/Show.S01-S03", "size": 10})
        elif url.endswith("/torrents/topPrio"):
            self.moves.append(data["hashes"])
        elif url.endswith("/torrents/delete"):
            self.deleted.append(data["hashes"])
            self.torrents = [torrent for torrent in self.torrents if torrent["hash"].lower() != data["hashes"]]
        return type("Reply", (), {"status_code": 200, "text": "Ok."})()


def _setup(app, monkeypatch, sonarr, qbit):
    from bookhub import integrations as hub_integrations
    app.hub.config.qbit_url = "http://qbit:8080"
    m = app.hub.media
    monkeypatch.setattr(m, "arr", lambda kind: sonarr)
    monkeypatch.setattr(m, "configured", lambda kind: kind == "show")
    monkeypatch.setattr(hub_integrations, "qbit_session", lambda config: qbit)
    monkeypatch.setattr(media._time, "sleep", lambda seconds: None)
    return m


def test_a_whole_show_download_replaces_the_single_episodes_and_files_itself(app, monkeypatch):
    show = dict(VOYAGER, id=19, title="Show", monitored=True)
    queue = [{"id": 1, "seriesId": 19, "downloadId": "EP1", "title": "Show S01E01", "episode": {"seasonNumber": 1}},
             {"id": 2, "seriesId": 19, "downloadId": "EP9", "title": "Show S09E01", "episode": {"seasonNumber": 9}}]
    scan = [{"path": "/data/torrents/tv/Show.S01-S03/Show.S01E01.mkv", "seasonNumber": 1, "episodes": [{"id": 501}],
             "quality": {"quality": {"name": "HDTV-1080p"}}, "rejections": []},
            {"path": "/data/torrents/tv/Show.S01-S03/sample.mkv", "seasonNumber": 1, "episodes": [{"id": 501}],
             "quality": {"quality": {"name": "HDTV-1080p"}}, "rejections": [{"type": "permanent", "reason": "Sample"}]}]
    sonarr, qbit = FakeSonarr(show, queue, scan), FakeQbit()
    with app.app_context():
        m = _setup(app, monkeypatch, sonarr, qbit)
        monkeypatch.setattr(m, "_send_direct", lambda link, category, tags="": qbit.post("x/torrents/add", data={"tags": tags}) and qbit)
        sent = m._send_pack(19, {"title": "Show.S01-S03", "link": "magnet:?xt=urn:btih:abc123", "seasons": [1, 2, 3]}, "Nicky")
        assert sent["pack"] and qbit.moves == ["abc123"]  # first in line
        removed = [call for call in sonarr.calls if call[0] == "DELETE"]
        assert removed and removed[0][2]["json"] == {"ids": [1]}  # season 9 is not in the pack: kept
        assert sonarr.show["monitored"] is False  # Sonarr waits meanwhile
        # not finished yet: nothing filed
        m.file_packs(background=False)
        assert not [call for call in sonarr.calls if call[1] == "manualimport"]
        # finished: every episode Sonarr can place is filed in one go, the sample stays behind
        qbit.torrents[0].update(progress=1, state="stoppedUP")
        m.file_packs(background=False)
        command = [call for call in sonarr.calls if call[0] == "POST" and call[1] == "command"][-1][2]["json"]
        assert command["name"] == "ManualImport" and [entry["path"] for entry in command["files"]] == [scan[0]["path"]]
        assert command["files"][0]["seriesId"] == 19 and command["files"][0]["episodeIds"] == [501]
        # filing done: qBittorrent lets go of it, and Sonarr looks after the show again
        m.file_packs(background=False)
        assert qbit.deleted == ["abc123"]
        m.file_packs(background=False)
        assert sonarr.show["monitored"] is True
        assert json.loads(db.kv_get(app.hub.con(), "media:packs")) == {}


def test_a_whole_show_search_lists_only_packs_of_that_show(app, monkeypatch):
    show = dict(VOYAGER, id=19)
    sonarr = FakeSonarr(show)
    answers = {"/api/v1/indexer": [{"id": 3, "name": "Site", "enable": True}],
               "/api/v1/search": [{"guid": "a", "title": "Star Trek Voyager.1995.S01-S07.1080p", "magnetUrl": "magnet:a", "seeders": 9, "size": 5},
                                  {"guid": "b", "title": "Star Trek Voyager S01 720p", "magnetUrl": "magnet:b"},
                                  {"guid": "c", "title": "Star Trek Picard S01-S03 1080p", "magnetUrl": "magnet:c"},
                                  {"guid": "d", "title": "Star Trek Voyager Seasons 1 to 3 DVD", "magnetUrl": "magnet:d", "seeders": 50}]}
    app.hub.config.prowlarr_url = "http://prowlarr:9696"
    with app.app_context():
        m = app.hub.media
        monkeypatch.setattr(m, "arr", lambda kind: sonarr)
        monkeypatch.setattr(m, "_key", lambda service: "k")
        monkeypatch.setattr(media, "_call", lambda method, url, headers, **kw: answers[url.replace("http://prowlarr:9696", "")])
        job = m.start_pack_search(19)
        for _ in range(100):
            found = m.pack_search(job)
            if found["done"]:
                break
            time.sleep(0.02)
    assert [entry["guid"] for entry in found["found"]] == ["a", "d"]  # the whole show first, then the most seasons
    assert found["found"][0]["whole"] and found["found"][1]["seasons"] == [1, 2, 3]


def test_sonarr_loses_its_size_cap(app, monkeypatch):
    sizes = [{"id": 1, "quality": {"name": "HDTV-1080p"}, "minSize": 4, "maxSize": 125}, {"id": 2, "quality": {"name": "WEBDL-2160p"}, "minSize": 35, "maxSize": None}]
    sonarr = FakeSonarr({})
    sonarr.get = lambda path, **params: sizes
    with app.app_context():
        m = app.hub.media
        monkeypatch.setattr(m, "arr", lambda kind: sonarr)
        assert m._ensure_no_size_cap() == "Took the size cap off 1 qualities"
    put = [call for call in sonarr.calls if call[0] == "PUT"][0]
    assert put[1] == "qualitydefinition/update" and put[2]["json"] == [dict(sizes[0], maxSize=None)]
    assert put[2]["json"][0]["minSize"] == 4  # samples and fakes are still turned down


# ------------------------------------------------------------------ the book search

def test_the_book_search_does_not_wait_for_a_slow_site(app, monkeypatch):
    app.hub.config.prowlarr_url, app.hub.config.prowlarr_api_key = "http://prowlarr:9696", "k"
    monkeypatch.setattr(integrations, "SITE_DEADLINE", 0.5)

    class Reply:
        def __init__(self, body):
            self.body = body

        def raise_for_status(self):
            pass

        def json(self):
            return self.body

    def fake_get(url, params=None, headers=None, timeout=None):
        if url.endswith("/indexer"):
            return Reply([{"id": 1, "enable": True}, {"id": 2, "enable": True}, {"id": 3, "enable": False}])
        if params["indexerIds"] == 2:
            time.sleep(3)  # stuck behind a Cloudflare check
            return Reply([{"guid": "slow", "title": "Dune.epub"}])
        return Reply([{"guid": "fast", "title": "Dune.epub", "seeders": 4}, {"guid": "fast", "title": "Dune.epub"}])

    monkeypatch.setattr(integrations.requests, "get", fake_get)
    started = time.monotonic()
    results = integrations.prowlarr_search(app.hub.config, "dune")
    assert time.monotonic() - started < 2.5
    assert [result["guid"] for result in results] == ["fast"]  # once, and without waiting for the slow site


# ------------------------------------------------------------------ film suggestions

def test_film_ideas_leave_out_films_here_and_ones_turned_down(app, monkeypatch):
    owned = [{"id": 1, "tmdbId": 10, "title": "Here", "genres": ["Comedy"]}, {"id": 2, "tmdbId": 11, "title": "Also here", "genres": ["Comedy"]}]
    details = {20: {"tmdbId": 20, "title": "Funny", "genres": ["Comedy"], "ratings": {"tmdb": {"value": 7, "votes": 900}}},
               30: {"tmdbId": 30, "title": "Grim", "genres": ["War"], "ratings": {"tmdb": {"value": 7.5, "votes": 900}}},
               50: {"tmdbId": 50, "title": "Twice", "genres": ["War"], "ratings": {"tmdb": {"value": 6, "votes": 900}}}}
    recommended = {10: [11, 20, 30, 40, 50], 11: [10, 50]}

    class Radarr:
        name = "radarr"

        def get(self, path, **params):
            return details.get(params["tmdbId"]) if path == "movie/lookup/tmdb" else owned

    with app.app_context():
        m = app.hub.media
        monkeypatch.setattr(m, "arr", lambda kind: Radarr())
        monkeypatch.setattr(m, "configured", lambda kind: kind == "film")
        monkeypatch.setattr(m, "_recommended_ids", lambda film, fresh=None: recommended[film["tmdbId"]])
        m.dismiss_idea(40)
        ideas = m.film_ideas()
    # recommended after two of the household's films first, then the household's taste; nothing here or turned down
    assert [idea["title"] for idea in ideas] == ["Twice", "Funny", "Grim"]
    assert ideas[0]["because"] == "Because you have Here and Also here"
    assert ideas[1]["tmdb"] == 20 and ideas[1]["in_library"] is False


# ------------------------------------------------------------------ For you: from the whole library, or a few picked

FOR_YOU_FILMS = [{"id": 1, "tmdbId": 10, "title": "Loved", "genres": ["Comedy"], "hasFile": True},
                 {"id": 2, "tmdbId": 11, "title": "Also loved", "genres": ["Comedy"], "hasFile": True},
                 {"id": 3, "tmdbId": 12, "title": "Not downloaded", "genres": ["War"], "hasFile": False}]
FOR_YOU_DETAILS = {20: {"tmdbId": 20, "title": "Funny", "genres": ["Comedy"]}, 30: {"tmdbId": 30, "title": "Grim", "genres": ["War"]},
                   50: {"tmdbId": 50, "title": "Twice", "genres": ["Comedy"]}}
FOR_YOU_RECS = {10: [11, 20, 50], 11: [50], 12: [30]}


def _for_you(app, monkeypatch):
    class Radarr:
        name = "radarr"

        def get(self, path, **params):
            return FOR_YOU_DETAILS.get(params["tmdbId"]) if path == "movie/lookup/tmdb" else FOR_YOU_FILMS

    m = app.hub.media
    monkeypatch.setattr(m, "arr", lambda kind: Radarr())
    monkeypatch.setattr(m, "configured", lambda kind: kind == "film")
    asked = []
    monkeypatch.setattr(m, "_recommended_ids", lambda film, fresh=None: asked.append(film["tmdbId"]) or FOR_YOU_RECS[film["tmdbId"]])
    return m, asked


def test_for_you_from_the_whole_library_uses_what_is_downloaded(app, monkeypatch):
    with app.app_context():
        m, asked = _for_you(app, monkeypatch)
        ideas = m.picked_ideas("film")
        again = m.picked_ideas("film")
    # only downloaded films are asked after; ones here are left out; the one after both comes first
    assert [idea["title"] for idea in ideas] == ["Twice", "Funny"]
    assert ideas[0]["because"] == "Because you have Loved and Also loved" and ideas[0]["because_count"] == 2
    assert again == ideas and sorted(asked) == [10, 11]  # kept: not worked out twice


def test_for_you_from_a_few_picked(app, monkeypatch):
    with app.app_context():
        m, asked = _for_you(app, monkeypatch)
        ideas = m.picked_ideas("film", [3])
        m.dismiss_idea(30)
        after = m.picked_ideas("film", [3])
    assert [idea["title"] for idea in ideas] == ["Grim"] and ideas[0]["because"] == "Because you have Not downloaded"
    assert after == []  # turned down: not suggested again


def test_for_you_shows_need_a_tmdb_key(app):
    app.hub.config.tmdb_key = ""
    with app.app_context():
        assert app.hub.media.picked_ideas("show") == []


def test_for_you_over_the_api(app, client, monkeypatch):  # noqa: F811
    login(client, "You")
    seen = []
    monkeypatch.setattr(type(app.hub.media), "picked_ideas", lambda self, kind, picks=None: seen.append((kind, picks)) or [])
    assert client.get("/api/media/for-you?kind=film").get_json() == {"items": []}
    client.get("/api/media/for-you?kind=show&picks=4,x,9")
    assert client.get("/api/media/for-you?kind=book").status_code == 404
    assert client.get("/api/media/for-you?kind=film&picks=").get_json() == {"items": []}
    assert seen == [("film", None), ("show", [4, 9])]


# ------------------------------------------------------------------ more like this, at the foot of a film's or show's page

def test_more_like_a_show_lists_the_ones_here_sharing_the_most_genres(app, monkeypatch):
    shows = [{"id": 1, "title": "Voyager", "genres": ["Science Fiction", "Adventure", "Drama"]},
             {"id": 2, "title": "Same three", "genres": ["Drama", "Adventure", "Science Fiction"], "ratings": {"value": 6}},
             {"id": 3, "title": "Two, well rated", "genres": ["Science Fiction", "Adventure"], "ratings": {"value": 9}},
             {"id": 4, "title": "Two, less so", "genres": ["Science Fiction", "Adventure"], "ratings": {"value": 7}},
             {"id": 5, "title": "One of many", "genres": ["Drama", "Romance", "Comedy", "Family"]},
             {"id": 6, "title": "Nothing alike", "genres": ["Cooking"]}]

    class Sonarr:
        name = "sonarr"

        def get(self, path, **params):
            return next(show for show in shows if show["id"] == 1) if path == "series/1" else shows

    app.hub.config.jellyfin_url = ""
    with app.app_context():
        m = app.hub.media
        monkeypatch.setattr(m, "arr", lambda kind: Sonarr())
        found = m.more_like("show", 1)
    # the show itself and ones with no genre in common are left out; shows get no outside suggestions
    assert [show["title"] for show in found["here"]] == ["Same three", "Two, well rated", "Two, less so", "One of many"]
    assert found["elsewhere"] == []


# ------------------------------------------------------------------ TV shows not on the server yet (TMDB)

def test_a_show_suggests_ones_not_here_from_tmdb(app, monkeypatch):
    here = [{"id": 1, "title": "Voyager", "tvdbId": 100, "tmdbId": 1855, "genres": ["Science Fiction"]},
            {"id": 2, "title": "Already here", "tvdbId": 200, "genres": ["Drama"]}]
    lookups = {300: {"title": "Deep Space Nine", "tvdbId": 300, "year": 1993, "seasons": [{"seasonNumber": 1}]},
               400: {"title": "Turned down", "tvdbId": 400}, 500: {"title": "Enterprise", "tvdbId": 500, "year": 2001}}
    tmdb = {"tv/1855/recommendations": {"results": [{"id": 11}, {"id": 12}, {"id": 13}, {"id": 14}]},
            "tv/11/external_ids": {"tvdb_id": 200}, "tv/12/external_ids": {"tvdb_id": 300},
            "tv/13/external_ids": {"tvdb_id": 400}, "tv/14/external_ids": {"tvdb_id": 500}}
    asked = []

    class Sonarr:
        name = "sonarr"

        def get(self, path, **params):
            if path == "series/1":
                return here[0]
            if path == "series/lookup":
                found = lookups.get(int(params["term"].split(":")[1]))
                return [found] if found else []
            return here

    app.hub.config.jellyfin_url = ""
    app.hub.config.tmdb_key = "k" * 32
    with app.app_context():
        m = app.hub.media
        monkeypatch.setattr(m, "arr", lambda kind: Sonarr())
        monkeypatch.setattr(m, "_tmdb", lambda path, **params: asked.append(path) or tmdb.get(path))
        m.dismiss_show_idea(400)
        found = m.more_like("show", 1)
        again = m.more_like("show", 1)
    # shows here and ones turned down are left out; each can be requested by its TVDB number
    assert [show["title"] for show in found["elsewhere"]] == ["Deep Space Nine", "Enterprise"]
    assert found["elsewhere"][0]["tvdb"] == 300 and found["elsewhere"][0]["in_library"] is False
    assert found["elsewhere"][0]["kind"] == "show" and found["elsewhere"][0]["seasons"]
    assert again["elsewhere"] == found["elsewhere"]
    assert asked.count("tv/1855/recommendations") == 1  # kept a week, not asked again


def test_no_tmdb_key_means_no_outside_show_suggestions(app, monkeypatch):
    app.hub.config.tmdb_key = ""
    with app.app_context():
        m = app.hub.media
        monkeypatch.setattr(m, "_tmdb", lambda path, **params: (_ for _ in ()).throw(AssertionError("asked TMDB")))
        assert m._show_recommendations({"tvdbId": 100, "tmdbId": 1855}) == []


def test_a_tmdb_read_access_token_goes_in_a_header(app, monkeypatch):
    sent = []

    class Reply:
        ok = True

        def json(self):
            return {"results": []}

    monkeypatch.setattr(media.requests, "get", lambda url, params=None, headers=None, timeout=None: sent.append((params, headers)) or Reply())
    with app.app_context():
        m = app.hub.media
        app.hub.config.tmdb_key = "eyJhbGciOiJIUzI1NiJ9.token"
        m._tmdb("tv/1/recommendations")
        app.hub.config.tmdb_key = "abc123"
        m._tmdb("tv/1/recommendations")
    assert sent[0][1]["Authorization"] == "Bearer eyJhbGciOiJIUzI1NiJ9.token" and "api_key" not in sent[0][0]
    assert sent[1][0]["api_key"] == "abc123" and "Authorization" not in sent[1][1]


# ------------------------------------------------------------------ searching by director or actor

PEOPLE = {"search/person": {"greta": {"results": [{"id": 1, "name": "Greta Gerwig"}]}, "margot": {"results": [{"id": 2, "name": "Margot Robbie"}]},
                            "nobody": {"results": []}},
          "person/1/movie_credits": {"cast": [{"id": 30, "title": "Frances Ha", "character": "Frances"}],
                                     "crew": [{"id": 10, "title": "Barbie", "job": "Director", "popularity": 90},
                                              {"id": 11, "title": "Lady Bird", "job": "Director", "popularity": 40},
                                              {"id": 30, "title": "Frances Ha", "job": "Writer", "popularity": 99}]},
          "person/2/movie_credits": {"cast": [{"id": 10, "title": "Barbie", "character": "Barbie", "popularity": 90},
                                              {"id": 20, "title": "I, Tonya", "character": "Tonya Harding", "popularity": 50},
                                              {"id": 21, "title": "A Chat Show", "character": "Self", "popularity": 99},
                                              {"id": 22, "title": "Late Talk", "character": "", "genre_ids": [10767], "popularity": 99}], "crew": []},
          "person/2/tv_credits": {"cast": [{"id": 70, "name": "Neighbours", "character": "Donna Freedman", "popularity": 5}], "crew": []},
          "tv/70/external_ids": {"tvdb_id": 700}}


def _people(app, monkeypatch):
    films = {number: {"tmdbId": number, "title": title, "year": 2020} for number, title in ((10, "Barbie"), (11, "Lady Bird"), (20, "I, Tonya"))}

    class Arr:
        name = "arr"

        def get(self, path, **params):
            if path == "movie/lookup/tmdb":
                return films.get(params["tmdbId"])
            if path == "series/lookup":
                return [{"tvdbId": 700, "title": "Neighbours", "seasons": [{"seasonNumber": 0}, {"seasonNumber": 1}]}] if params["term"] == "tvdb:700" else []
            return [{"id": 5, "tmdbId": 11, "title": "Lady Bird"}]

    def tmdb(path, **params):
        return PEOPLE[path].get(params["query"].split()[0].lower()) if path == "search/person" else PEOPLE.get(path)

    app.hub.config.tmdb_key = "k" * 32
    monkeypatch.setattr(app.hub.media, "arr", lambda kind: Arr())
    monkeypatch.setattr(app.hub.media, "_tmdb", tmdb)
    return app.hub.media


def test_films_are_found_by_who_directed_them_and_who_is_in_them(app, monkeypatch):
    with app.app_context():
        m = _people(app, monkeypatch)
        directed = m.people_lookup("film", directors=["greta gerwig"])
        acted = m.people_lookup("film", actors=["margot"])
        both = m.people_lookup("film", directors=["greta"], actors=["margot"])
        either = m.people_lookup("film", directors=["greta"], actors=["margot"], any_of=True)
        titled = m.people_lookup("film", title="lady", directors=["greta"])
        show = m.people_lookup("show", actors=["margot"])
        unknown = m.people_lookup("film", directors=["greta"], actors=["nobody at all"])
        some = m.people_lookup("film", actors=["nobody at all", "margot"], any_of=True)
        together = m.people_lookup("film", actors=["margot", "greta"])
    # only what she directed (not what she wrote or was in), best known first; the one on the list is marked
    assert [(film["title"], film["in_library"]) for film in directed["results"]] == [("Barbie", False), ("Lady Bird", True)]
    assert directed["people"] == [{"name": "Greta Gerwig", "as": "director"}] and directed["results"][0]["tmdb"] == 10
    # chat shows she was a guest on are not films she is in
    assert [film["title"] for film in acted["results"]] == ["Barbie", "I, Tonya"]
    assert [film["title"] for film in both["results"]] == ["Barbie"] and [person["as"] for person in both["people"]] == ["director", "actor"]
    # any of the names: everything either made, the one with both of them first
    assert [film["title"] for film in either["results"]] == ["Barbie", "I, Tonya", "Lady Bird"]
    assert [film["title"] for film in titled["results"]] == ["Lady Bird"]
    # a show is asked for by its TVDB number, with its seasons to pick from
    assert show["results"][0]["tvdb"] == 700 and show["results"][0]["seasons"] == [{"number": 1}]
    # all of the names: one nobody knows means nothing; any of the names: the rest still count
    assert unknown["results"] == [] and unknown["unknown"] == ["nobody at all"]
    assert [film["title"] for film in some["results"]] == ["Barbie", "I, Tonya"] and some["unknown"] == ["nobody at all"]
    # several actors: the films they are in together (the fake has no film with both in the cast)
    assert together["results"] == [] and [person["name"] for person in together["people"]] == ["Margot Robbie", "Greta Gerwig"]


def test_searching_by_people_over_the_api(app, client, monkeypatch):  # noqa: F811
    login(client, "You")
    with app.app_context():
        _people(app, monkeypatch)
    found = client.get("/api/media/search?kind=film&actor=margot&director=greta").get_json()
    assert [film["title"] for film in found["results"]] == ["Barbie"] and found["unknown"] == []
    # several names with commas between, and any one of them is enough
    any_of = client.get("/api/media/search?kind=film&actor=margot,%20nobody&director=greta&match=any").get_json()
    assert [film["title"] for film in any_of["results"]] == ["Barbie", "I, Tonya", "Lady Bird"] and any_of["unknown"] == ["nobody"]
    assert client.get("/api/media/search?kind=film&actor=margot,m").status_code == 400  # one letter is not a name
    assert client.get("/api/media/search?kind=film&actor=" + ",".join(["margot"] * 9)).status_code == 400  # nine is too many
    assert client.get("/api/media/search?kind=film&q=").status_code == 400  # and nothing at all is still not a search
    assert client.get("/api/state").get_json()["media"]["people_search"] is True
    # without a TMDB key there is nobody to ask, and the page is told so in plain words
    app.hub.config.tmdb_key = ""
    refused = client.get("/api/media/search?kind=film&actor=margot")
    assert refused.status_code == 502 and "TMDB API key" in refused.get_json()["error"]
    assert client.get("/api/state").get_json()["media"]["people_search"] is False
