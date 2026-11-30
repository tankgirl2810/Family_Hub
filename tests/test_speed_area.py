"""Download speed: quiet hours on qBittorrent's timetable, and pausing every download then resuming only those."""
import json

import pytest

from test_app import app, client, login  # noqa: F401

from bookhub import db, integrations, media


class Reply:
    def __init__(self, body=None, text="", status=200):
        self.body, self.text, self.status_code = body, text, status

    def json(self):
        return self.body


class FakeQbit:
    def __init__(self, torrents, prefs=None):
        self.torrents = torrents
        self.prefs = dict({"dl_limit": 0, "up_limit": 0, "alt_dl_limit": 0, "alt_up_limit": 0, "scheduler_enabled": False,
                           "schedule_from_hour": 8, "schedule_from_min": 0, "schedule_to_hour": 20, "schedule_to_min": 0,
                           "scheduler_days": 0, "max_active_downloads": 3, "add_stopped_enabled": False}, **(prefs or {}))
        self.started, self.stopped, self.forced, self.alt = [], [], [], False

    def get(self, url, params=None, timeout=None):
        if url.endswith("/app/preferences"):
            return Reply(dict(self.prefs))
        if url.endswith("/transfer/info"):
            return Reply({"dl_info_speed": 5, "up_info_speed": 1})
        if url.endswith("/transfer/speedLimitsMode"):
            return Reply(text="1" if self.alt else "0")
        return Reply([dict(torrent) for torrent in self.torrents])

    def post(self, url, data=None, timeout=None, **kw):
        hashes = (data or {}).get("hashes", "").split("|")
        if url.endswith("/app/setPreferences"):
            self.prefs.update(json.loads(data["json"]))
        elif url.endswith("/torrents/stop"):
            self.stopped += hashes
            for torrent in self.torrents:
                if torrent["hash"] in hashes:
                    torrent["state"] = "stoppedDL"
        elif url.endswith("/torrents/start"):
            self.started += hashes
        elif url.endswith("/torrents/setForceStart"):
            self.forced += hashes
        elif url.endswith("/transfer/toggleSpeedLimitsMode"):
            self.alt = not self.alt
        return Reply(text="Ok.")


@pytest.fixture
def qbit(app, monkeypatch):
    app.hub.config.qbit_url = "http://qbit:8080"
    fake = FakeQbit([
        {"hash": "aaa", "state": "downloading", "progress": 0.2, "added_on": 1},
        {"hash": "bbb", "state": "forcedDL", "progress": 0.5, "added_on": 1},
        {"hash": "ccc", "state": "stoppedDL", "progress": 0.1, "added_on": 1},   # paused by hand before: left alone
        {"hash": "ddd", "state": "queuedDL", "progress": 0, "added_on": 1},
        {"hash": "eee", "state": "stoppedUP", "progress": 1, "added_on": 1},    # finished
    ])
    monkeypatch.setattr(integrations, "qbit_session", lambda config: fake)
    return fake


def test_quiet_hours_go_on_qbittorrents_timetable(app, qbit):
    with app.app_context():
        got = app.hub.media.set_speed({"quiet_on": True, "quiet_from": "02:00", "quiet_to": "06:00", "down_limit": 0, "up_limit": 0,
                                       "slow_down": 20 * 1048576, "slow_up": 2 * 1048576})
    # slow mode's limits apply from the end of the quiet hours to their start, every day
    assert qbit.prefs["scheduler_enabled"] is True and qbit.prefs["scheduler_days"] == 0
    assert (qbit.prefs["schedule_from_hour"], qbit.prefs["schedule_to_hour"]) == (6, 2)
    assert qbit.prefs["alt_dl_limit"] == 20 * 1048576 and qbit.prefs["dl_limit"] == 0
    assert got["quiet"] == {"on": True, "from": "02:00", "to": "06:00", "every_day": True}


def test_quiet_hours_need_real_times(app, qbit):
    with app.app_context():
        for bad in ({"quiet_from": "25:00"}, {"quiet_from": "2am"}, {"quiet_from": "03:00", "quiet_to": "03:00"}):
            with pytest.raises(media.MediaError):
                app.hub.media.set_speed(bad)


def test_pause_all_then_resume_starts_only_those(app, qbit):
    with app.app_context():
        m = app.hub.media
        assert m.pause_all("Nicky") == {"paused": 3, "held": 3}
        assert sorted(qbit.stopped) == ["aaa", "bbb", "ddd"] and qbit.prefs["add_stopped_enabled"] is True
        held = m.speed()["held"]
        assert held["count"] == 3 and held["by"] == "Nicky"
        # a download added while paused comes in paused, and goes with the rest
        qbit.torrents.append({"hash": "fff", "state": "stoppedDL", "progress": 0, "added_on": 4102444800})
        assert m.resume_all() == {"resumed": 4}
        assert sorted(qbit.started) == ["aaa", "bbb", "ddd", "fff"]  # not ccc, paused by hand before
        assert qbit.forced == ["bbb"] and qbit.prefs["add_stopped_enabled"] is False
        assert m.speed()["held"] is None
        assert m.resume_all() == {"resumed": 0}


def test_pausing_needs_a_profile_that_may_download(client, qbit):
    login(client, "Nan")
    assert client.post("/api/media/torrents/pause-all").status_code == 403
    client.post("/api/logout")
    login(client, "You")
    assert client.post("/api/media/torrents/pause-all").get_json()["paused"] == 3
    assert client.post("/api/media/torrents/resume-all").get_json()["resumed"] == 3
