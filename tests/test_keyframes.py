"""Connect everything has Jellyfin note where each video's pieces begin, so subtitles keep time in the browser."""
from test_app import app  # noqa: F401

from bookhub import media


def keyframes(app, monkeypatch, tasks, fail=False):
    calls = []

    def jellyfin(method, path, **more):
        calls.append((method, path, more.get("json")))
        if fail:
            raise media.MediaError("no answer")
        return tasks if method == "GET" else None
    hub = app.hub
    monkeypatch.setattr(hub.media, "jellyfin", jellyfin)
    return hub.media._ensure_keyframes(), calls


def test_the_keyframe_job_is_given_an_hourly_time_and_started(app, monkeypatch):
    said, calls = keyframes(app, monkeypatch, [{"Id": "abc", "Key": "KeyframeExtraction", "State": "Idle", "Triggers": []}])
    assert "every hour" in said
    assert calls[1:] == [("POST", "/ScheduledTasks/abc/Triggers", [{"Type": "IntervalTrigger", "IntervalTicks": 36_000_000_000}]),
                         ("POST", "/ScheduledTasks/Running/abc", None)]


def test_a_time_somebody_set_is_kept_and_a_running_job_is_left_alone(app, monkeypatch):
    said, calls = keyframes(app, monkeypatch, [{"Id": "abc", "Key": "KeyframeExtraction", "State": "Running",
                                                "Triggers": [{"Type": "DailyTrigger"}]}])
    assert "every hour" in said and len(calls) == 1


def test_no_such_job_or_no_answer_does_not_stop_the_rest(app, monkeypatch):
    assert keyframes(app, monkeypatch, [{"Id": "x", "Key": "Other"}])[0] == ""
    assert "could not" in keyframes(app, monkeypatch, [], fail=True)[0]
