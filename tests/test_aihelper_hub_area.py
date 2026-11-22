"""The AI helper inside Family Hub: when it reads, what it changes by itself, what waits for a person, and Undo."""
import json

import pytest

from test_app import app, client, login  # noqa: F401
from bookhub import aihelper, kinds


def _answering(monkeypatch, answers, spilled=0.0):
    """Ollama stood in for: every book gets the answer for its library title (or a default)."""
    asked = []

    def ask(model, system, user, address="", tags=(), **more):
        asked.append({"model": model, "system": system, "user": user, "tags": list(tags)})
        title = next((name for name in answers if "Title: %s\n" % name in user), None)
        return aihelper.tidy(dict({"kind": "Fiction", "why": "Read off the title page."}, **answers.get(title, {})), tags), {"seconds": 1}

    monkeypatch.setattr(aihelper, "ask", ask)
    monkeypatch.setattr(aihelper, "loaded", lambda address="": [{"name": "qwen3.5:9b-q4_K_M", "gb": 8.0, "spilled_gb": spilled}])
    monkeypatch.setattr(aihelper, "unload", lambda model, address="": asked.append({"unloaded": model}))
    return asked


def _on(app, **more):
    with app.app_context():
        return app.hub.aihelper.save(dict({"on": True, "start": 0, "end": 0}, **more))  # the same hour twice: all day


def test_it_is_off_until_switched_on_and_keeps_to_its_hours(app, monkeypatch):
    asked = _answering(monkeypatch, {})
    with app.app_context():
        helper = app.hub.aihelper
        assert helper.settings()["on"] is False and helper.run() == [] and helper.state() == "off" and not asked
        helper.save({"on": True, "start": 23, "end": 7})
        assert helper.in_hours(23) and helper.in_hours(2) and not helper.in_hours(7) and not helper.in_hours(15)
        helper.save({"start": 9, "end": 17})
        assert helper.in_hours(9) and not helper.in_hours(17) and not helper.in_hours(3)
        monkeypatch.setattr(helper, "in_hours", lambda hour=None: False)
        assert helper.run() == [] and not asked            # outside its hours it leaves the PC alone
        assert len(helper.run(limit=1, force=True)) == 1   # Run now ignores the hours
        helper.save({"paused": True})
        assert helper.run(force=True) == [] and helper.state() == "paused"   # but never the pause
        with pytest.raises(aihelper.HelperError):
            helper.save({"address": "not an address"})


def test_without_the_library_managers_sign_in_everything_is_a_suggestion(app, client, monkeypatch):
    login(client, "You")
    book = next(b for b in client.get("/api/books").get_json()["books"] if "EPUB" in b["formats"])
    _answering(monkeypatch, {book["title"]: {"title": "A Better Title", "authors": ["Real Author"], "publisher": "Small Press",
                                            "tags": ["Fantasy", "Nonsense"], "description": "What it is about."}})
    _on(app)
    with app.app_context():
        hub = app.hub
        target = hub.library.get(book["id"])
        monkeypatch.setattr(hub.aihelper, "pending", lambda: [target])
        assert hub.aihelper.run() == [(book["id"], aihelper.SUGGESTED)]
        row = hub.con().execute("SELECT * FROM ai_learnings WHERE book_id=?", (book["id"],)).fetchone()
        assert json.loads(row["shown"])["title"] == target["title"] and row["model"] == "qwen3.5:9b-q4_K_M" and len(row["guide"]) == 10
        assert hub.library.get(book["id"])["title"] == target["title"]          # the library was not touched
        assert hub.con().execute("SELECT COUNT(*) FROM ai_log").fetchone()[0] == 0
        suggestion = hub.aihelper.suggestions()[book["id"]]
        assert suggestion["title"] == "A Better Title" and suggestion["tags"] == ["Fantasy"]   # only tags on the list
        item = hub.review.item_for(book["id"])
        assert item["suggest"]["title"] == "A Better Title" and item["suggest"]["authors"] == ["Real Author"]
        assert any(line.startswith("Suggested by AI (qwen3.5:9b-q4_K_M): Read off the title page.") for line in item["why"])
        assert any(change["field"] == "title" and change["to"] == "A Better Title" for change in item["changes"])
        # a person settles it their own way: that is kept beside what the model said, as a correction
        hub.aihelper.settled(book["id"], {"title": "The Right Title", "authors": ["Real Author"], "series": "", "publisher": "Small Press", "kind": "Fiction"})
        row = hub.con().execute("SELECT accepted, corrected, status FROM ai_learnings WHERE book_id=?", (book["id"],)).fetchone()
        assert json.loads(row["accepted"])["title"] == "The Right Title" and row["corrected"] == 1 and row["status"] == aihelper.READ
        assert book["id"] not in hub.aihelper.suggestions()
        kind = hub.con().execute("SELECT kind FROM ai_learnings").fetchone()[0]
        assert "The Right Title" in hub.aihelper.examples(kind) and hub.aihelper.examples(kind, skip=book["id"]) == ""  # the next book like it sees this one
    summary = client.get("/api/admin/ai-helper").get_json()
    assert summary["read"] == 1 and summary["settled"] == 1 and summary["corrected"] == 1 and summary["blocked"]


class _Manager:
    def __init__(self):
        self.wrote = []

    def set_field(self, book_id, field, value):
        self.wrote.append((book_id, field, value))


def test_an_ordinary_book_is_changed_only_when_a_catalogue_agrees_and_can_be_undone(app, client, monkeypatch):
    login(client, "You")
    books = [b for b in client.get("/api/books").get_json()["books"] if "EPUB" in b["formats"]][:2]
    agreed, alone = books
    _answering(monkeypatch, {agreed["title"]: {"title": "Agreed Title", "authors": ["Ann Author"], "description": "A story."},
                             alone["title"]: {"title": "Lonely Title", "authors": ["Solo Writer"]}})
    _on(app)
    with app.app_context():
        hub = app.hub
        applied, manager = [], _Manager()
        monkeypatch.setattr(hub.bookfix, "ready", lambda: None)
        monkeypatch.setattr(hub.bookfix, "apply", lambda book_id, title, authors, **more: applied.append((book_id, title, authors)) or {"key": "k"})
        monkeypatch.setattr(hub.bookfix, "leave", lambda book_id: applied.append(("left", book_id)))
        monkeypatch.setattr(hub, "manager", manager, raising=False)
        monkeypatch.setattr(hub.duplicates, "backup", lambda: None)
        monkeypatch.setattr(hub.aihelper, "_locked", lambda book: False)
        monkeypatch.setattr(hub.aihelper, "_facts", lambda book: {"kind": kinds.FICTION, "role": "", "origin": ""})
        targets = [dict(hub.library.get(b["id"]), synopsis="") for b in books]
        monkeypatch.setattr(hub.aihelper, "pending", lambda: targets)
        hub.con().execute("INSERT OR REPLACE INTO identities(book_id, book_key, status, best, why, at) VALUES(?,?,?,?,?,?)",
                          (agreed["id"], "k", "doubt", json.dumps({"title": "agreed title", "authors": ["Ann Author"]}), "", "2026-11-22T00:00:00Z"))
        hub.con().commit()
        done = dict(hub.aihelper.run())
        assert done[agreed["id"]] == aihelper.APPLIED and done[alone["id"]] == aihelper.SUGGESTED   # one voice is not enough
        assert applied == [(agreed["id"], "Agreed Title", ["Ann Author"])]
        assert manager.wrote == [(agreed["id"], "synopsis", "<p>A story.</p><p><em>AI generated by Qwen (qwen3.5:9b-q4_K_M)</em></p>")]
    changes = client.get("/api/admin/ai-helper").get_json()["changes"]
    assert [change["what"] for change in changes] == ["description", "details"] and changes[1]["why"].startswith("The AI and a catalogue agree.")
    run = changes[0]["run"]
    assert client.post("/api/admin/ai-helper/undo/%d" % changes[1]["id"]).get_json()["ok"]
    assert applied[-2][0] == agreed["id"] and applied[-2][1] == agreed["title"] and applied[-1] == ("left", agreed["id"])   # put back, then left alone
    assert "Put back 1 changes" in client.post("/api/admin/ai-helper/undo-run", json={"run": run}).get_json()["message"]
    assert manager.wrote[-1] == (agreed["id"], "synopsis", "")
    assert all(change["undone"] for change in client.get("/api/admin/ai-helper").get_json()["changes"])
    assert client.post("/api/admin/ai-helper/undo/99999").status_code == 404


def test_game_books_and_confirmed_books_are_never_changed_by_themselves(app, client, monkeypatch):
    login(client, "You")
    book = next(b for b in client.get("/api/books").get_json()["books"] if "EPUB" in b["formats"])
    _answering(monkeypatch, {book["title"]: {"title": "Another Title", "authors": ["Someone Else"], "description": "Rules for a game."}})
    _on(app)
    with app.app_context():
        hub = app.hub
        applied = []
        monkeypatch.setattr(hub.bookfix, "ready", lambda: None)
        monkeypatch.setattr(hub.bookfix, "apply", lambda *a, **k: applied.append(a))
        monkeypatch.setattr(hub, "manager", _Manager(), raising=False)
        monkeypatch.setattr(hub.duplicates, "backup", lambda: None)
        monkeypatch.setattr(hub.aihelper, "_second_voice", lambda book, answer: True)
        target = dict(hub.library.get(book["id"]), synopsis="")
        monkeypatch.setattr(hub.aihelper, "pending", lambda: [target])
        monkeypatch.setattr(hub.aihelper, "_facts", lambda book: {"kind": kinds.TABLETOP, "role": "Rulebook", "origin": ""})
        assert hub.aihelper.run() == [(book["id"], aihelper.SUGGESTED)] and not applied and not hub.manager.wrote   # tabletop: suggestions only
        hub.con().execute("DELETE FROM ai_learnings")
        monkeypatch.setattr(hub.aihelper, "_facts", lambda book: {"kind": kinds.FICTION, "role": "", "origin": ""})
        monkeypatch.setattr(hub.aihelper, "_locked", lambda book: True)   # a person said what it is
        hub.aihelper.run()
        assert not applied                                                 # its title and authors stay theirs
        assert [field for _, field, _ in hub.manager.wrote] == ["synopsis"]  # an empty description is still filled


def test_a_busy_graphics_card_or_ollama_being_off_makes_it_rest(app, monkeypatch):
    asked = _answering(monkeypatch, {}, spilled=3.0)
    _on(app)
    with app.app_context():
        helper = app.hub.aihelper
        assert helper.run(limit=2) == [] and {"unloaded": "qwen3.5:9b-q4_K_M"} in asked and helper.state() == "resting"
        assert "graphics card was busy" in helper.last_problem
        before = len(asked)
        assert helper.run() == [] and len(asked) == before       # it stays away for a while
        assert app.hub.con().execute("SELECT COUNT(*) FROM ai_learnings").fetchone()[0] == 0   # the spilled answer is not kept

        def away(*a, **k):
            raise aihelper.HelperError("Ollama could not be reached at http://pc:11434")

        helper.save({"on": True})   # saving settings ends the rest
        monkeypatch.setattr(aihelper, "ask", away)
        assert helper.run() == [] and helper.state() == "resting" and "could not be reached" in helper.last_problem


def test_only_an_admin_sees_the_card_and_what_was_learned_is_in_the_export(app, client, monkeypatch):
    login(client, "Nan")
    assert client.get("/api/admin/ai-helper").status_code == 403 and client.post("/api/admin/ai-helper/run").status_code == 403
    login(client, "You")
    assert client.post("/api/admin/ai-helper", json={"on": True, "model": "qwen3.5:4b", "start": 22, "end": 6}).get_json()["settings"]["model"] == "qwen3.5:4b"
    assert client.post("/api/admin/ai-helper", json={"address": "ftp://nope"}).status_code == 400
    _answering(monkeypatch, {})
    with app.app_context():
        assert len(app.hub.aihelper.run(limit=2, force=True)) == 2
        data = app.hub.export_data()
        assert len(data["ai_learnings"]) == 2 and data["ai_learnings"][0]["model"] == "qwen3.5:4b"
        assert aihelper.credit("qwen3.5:9b") == "AI generated by Qwen (qwen3.5:9b)" and aihelper.credit("llama4") == "AI generated by llama4"
