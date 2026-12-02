"""A film or TV download nobody is sharing: back of the line after two hours, another version after six."""
from test_app import app  # noqa: F401

from bookhub import integrations, mediaswap

HOUR = 3600


class Reply:
    status_code = 200

    def __init__(self, body=None):
        self.body = body

    def json(self):
        return self.body


class Qbit:
    def __init__(self, torrents):
        self.torrents, self.posts = torrents, []

    def get(self, url, **more):
        return Reply(self.torrents)

    def post(self, url, data=None, **more):
        self.posts.append((url.rsplit("/", 1)[1], data))
        return Reply()


class Arr:
    def __init__(self, records):
        self.records, self.calls = records, []

    def get(self, path, **params):
        return {"records": self.records}

    def __call__(self, method, path, params=None, json=None):
        self.calls.append((method, path, params, json))


def _setup(app, monkeypatch, torrents, films=(), shows=()):
    qbit, radarr, sonarr = Qbit(torrents), Arr(list(films)), Arr(list(shows))
    app.hub.config.qbit_url = "http://qbit:8080"
    monkeypatch.setattr(integrations, "qbit_session", lambda config: qbit)
    monkeypatch.setattr(app.hub.media, "configured", lambda kind: True)
    monkeypatch.setattr(app.hub.media, "arr", lambda kind: radarr if kind == "film" else sonarr)
    return qbit, radarr, sonarr


def test_a_stalled_film_goes_to_the_back_then_gets_another_version(app, monkeypatch):
    torrent = {"hash": "aa", "category": "movies", "state": "stalledDL", "progress": 0.4, "name": "Film.2160p"}
    films = [{"id": 7, "downloadId": "AA", "movieId": 3, "movie": {"title": "The Film"}}]
    with app.app_context():
        qbit, radarr, _ = _setup(app, monkeypatch, [torrent], films)
        mediaswap.run(app.hub, now=1000)
        mediaswap.run(app.hub, now=1000 + HOUR)
        assert qbit.posts == [] and radarr.calls == []  # an hour is not too long
        mediaswap.run(app.hub, now=1000 + 2 * HOUR)
        mediaswap.run(app.hub, now=1000 + 3 * HOUR)
        assert qbit.posts == [("bottomPrio", {"hashes": "aa"})]  # once
        torrent["state"] = "queuedDL"  # at the back of the line it still counts
        mediaswap.run(app.hub, now=1000 + 6 * HOUR)
        assert radarr.calls == [
            ("DELETE", "queue/bulk", {"removeFromClient": "true", "blocklist": "true", "skipRedownload": "true"}, {"ids": [7]}),
            ("POST", "command", None, {"name": "MoviesSearch", "movieIds": [3]})]
        assert mediaswap.watched(app.hub) == {}


def test_a_stalled_season_looks_for_its_episodes_again(app, monkeypatch):
    torrent = {"hash": "bb", "category": "tv", "state": "stalledDL", "progress": 0, "name": "Show.S01"}
    shows = [{"id": 1, "downloadId": "bb", "seriesId": 5, "episodeId": 51, "series": {"title": "The Show"}},
             {"id": 2, "downloadId": "bb", "seriesId": 5, "episodeId": 52, "series": {"title": "The Show"}},
             {"id": 3, "downloadId": "cc", "seriesId": 6, "episodeId": 61}]
    with app.app_context():
        _, radarr, sonarr = _setup(app, monkeypatch, [torrent], shows=shows)
        mediaswap.run(app.hub, now=1000)
        mediaswap.run(app.hub, now=1000 + 6 * HOUR)
    assert radarr.calls == []
    assert sonarr.calls[0][3] == {"ids": [1, 2]}
    assert sonarr.calls[1][3] == {"name": "EpisodeSearch", "episodeIds": [51, 52]}


def test_downloads_that_are_not_stuck_are_left_alone(app, monkeypatch):
    torrents = [{"hash": "aa", "category": "movies", "state": "stalledDL", "progress": 0.1, "dlspeed": 0},
                {"hash": "bb", "category": "movies", "state": "pausedDL", "progress": 0.1},   # paused by someone
                {"hash": "cc", "category": "movies", "state": "queuedDL", "progress": 0},     # waiting its turn, never stalled
                {"hash": "dd", "category": "books", "state": "stalledDL", "progress": 0},     # books have bookswap
                {"hash": "ee", "category": "movies", "state": "stalledUP", "progress": 1}]
    with app.app_context():
        qbit, radarr, sonarr = _setup(app, monkeypatch, torrents)
        mediaswap.run(app.hub, now=1000)
        assert list(mediaswap.watched(app.hub)) == ["aa"]
        torrents[0].update(state="downloading", dlspeed=5000)  # someone turned up: the clock starts again
        mediaswap.run(app.hub, now=1000 + 5 * HOUR)
        torrents[0].update(state="stalledDL", dlspeed=0)
        mediaswap.run(app.hub, now=1000 + 6 * HOUR)
        assert qbit.posts == [] and radarr.calls == [] and sonarr.calls == []
        # one Radarr and Sonarr do not know is not asked about every minute
        mediaswap.run(app.hub, now=1000 + 13 * HOUR)
        assert mediaswap.watched(app.hub)["aa"]["left"] is True
