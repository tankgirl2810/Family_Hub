"""The AI helper's groundwork: what a model is shown of a book, asking Ollama, and marking a trial."""
import json
import sys
import zipfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from bookhub import aihelper, calibre, demo, kinds  # noqa: E402


def _pdf(path, pages):
    """A PDF with one line of words on each page."""
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", None, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    kids = []
    for text in pages:
        stream = "BT /F1 14 Tf 40 700 Td (%s) Tj ET" % text
        objects.append("<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream))
        objects.append("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents %d 0 R /Resources << /Font << /F1 3 0 R >> >> >>" % len(objects))
        kids.append("%d 0 R" % len(objects))
    objects[1] = "<< /Type /Pages /Kids [%s] /Count %d >>" % (" ".join(kids), len(kids))
    out, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += ("%d 0 obj\n%s\nendobj\n" % (number, body)).encode()
    xref = len(out)
    out += ("xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)).encode()
    out += "".join("%010d 00000 n \n" % offset for offset in offsets).encode()
    out += ("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)).encode()
    Path(path).write_bytes(out)


def _answer(**fields):
    return aihelper.tidy(dict({"title": "", "authors": [], "kind": "Fiction"}, **fields))


def test_a_pdf_gives_its_front_its_contents_page_and_its_last_page(tmp_path):
    words = "A sentence long enough to count as something a person could read on the page"
    pages = ["Rise of the Runelords by James Jacobs. " + words, "Credits. " + words, "Dedication. " + words, "Foreword. " + words,
             "Nothing to see. " + words, "Contents  Chapter One 7  Chapter Two 40", "Chapter One. " + words, "Back cover blurb. " + words]
    path = tmp_path / "book.pdf"
    _pdf(path, pages)
    parts = aihelper.pdf_parts(path)
    assert parts["pages"] == 8
    assert "Rise of the Runelords" in parts["front"] and "Foreword" in parts["front"] and "Nothing to see" not in parts["front"]
    assert parts["contents"].startswith("Contents") and "Back cover blurb" in parts["back"]
    assert aihelper.pdf_parts(tmp_path / "missing.pdf") == {"front": "", "contents": "", "back": "", "pages": 0}


def test_an_extract_says_what_the_library_says_and_whether_there_are_words_to_read(tmp_path):
    folders = demo.build(tmp_path / "demo")
    library = calibre.Library(folders["library"])
    books = library.books()
    epub = next(book for book in books if "EPUB" in book["own_formats"])
    shown = aihelper.extract(library, epub, {"kind": kinds.FICTION, "role": "", "origin": "Novels/Box 1"})
    assert shown["id"] == epub["id"] and shown["title"] == epub["title"] and shown["format"] == "EPUB"
    assert shown["kind"] == "Fiction" and shown["folder"] == "Novels/Box 1" and shown["file"].endswith(".epub")
    assert shown["readable"] and shown["front"]
    asked = aihelper.question(shown)
    assert "WHAT THE LIBRARY SAYS NOW" in asked and "FIRST PAGES" in asked and "Arrived in folder: Novels/Box 1" in asked
    comic = tmp_path / "pictures.cbz"
    with zipfile.ZipFile(comic, "w") as archive:
        archive.writestr("page1.jpg", b"x")
    no_file = dict(epub, own_formats={}, formats={})
    shown = aihelper.extract(library, no_file)
    assert not shown["readable"] and shown["kind"] == "Unsorted" and "no words that can be read" in aihelper.question(shown)


def test_guides_are_the_common_one_then_the_kinds_own(tmp_path):
    (tmp_path / "common.md").write_text("For every book.", encoding="utf-8")
    (tmp_path / "tabletop.md").write_text("For game books.", encoding="utf-8")
    assert aihelper.guide(kinds.TABLETOP, tmp_path) == "For every book.\n\nFor game books.\n\nThere is no tag list: give [] for tags."
    assert aihelper.guide(kinds.FICTION, tmp_path).startswith("For every book.\n\nThere is no")  # no guide of its own yet
    assert aihelper.version("a") != aihelper.version("b") and len(aihelper.version("a")) == 10
    with pytest.raises(aihelper.HelperError):
        aihelper.guide(kinds.FICTION, tmp_path / "nowhere")
    real = aihelper.guide(kinds.TABLETOP)  # the real guides are in the package: every kind has one, and its tags
    assert "Never answer from your memory" in real and "TABLETOP GAME BOOK" in real and "TAGS YOU MAY USE (at most 5): Adventure path;" in real
    for kind in kinds.KINDS:
        assert (aihelper.GUIDES / aihelper.GUIDE_FILES[kind]).is_file() and aihelper.allowed_tags(kind)


def test_tags_come_only_from_the_list(tmp_path):
    (tmp_path / "tags.json").write_text(json.dumps({"about": "x", "Fiction": ["Fantasy", "Horror"], "Tabletop": ["Maps", "Horror"]}), encoding="utf-8")
    assert aihelper.allowed_tags(kinds.FICTION, tmp_path) == ["Fantasy", "Horror"]
    assert aihelper.allowed_tags(kinds.UNSORTED, tmp_path) == ["Fantasy", "Horror", "Maps"]   # could turn out to be any kind
    assert aihelper.allowed_tags(kinds.GRAPHIC, tmp_path) == [] and aihelper.allowed_tags(kinds.FICTION, tmp_path / "nowhere") == []
    form = aihelper.answer_form(["Fantasy", "Horror"])
    assert form["properties"]["tags"] == {"type": "array", "maxItems": 5, "items": {"type": "string", "enum": ["Fantasy", "Horror"]}}
    assert aihelper.answer_form([])["properties"]["tags"]["maxItems"] == 0 and "enum" not in aihelper.ANSWER["properties"]["tags"]["items"]
    # a model that answers off the list anyway: the stray tag becomes a suggestion, never a tag on the book
    answer = aihelper.tidy({"tags": ["fantasy", "Dragons", "Horror", "Fantasy"], "new_tags": ["Cosy", "Horror", "Heists", "Trains"]}, ["Fantasy", "Horror"])
    assert answer["tags"] == ["Fantasy", "Horror"] and answer["new_tags"] == ["Cosy", "Heists"]


class _Reply:
    def __init__(self, data, status=200):
        self.status_code, self._data, self.text = status, data, json.dumps(data)

    def json(self):
        return self._data


def test_asking_ollama_sends_the_guide_and_reads_the_answer(monkeypatch):
    sent = {}

    def post(url, json=None, timeout=None):
        sent.update(url=url, body=json)
        content = '{"title": " The  Hobbit ", "authors": "J. R. R. Tolkien", "number": 1.0, "kind": "Fiction", "unsure": ["publisher", "colour"]}'
        return _Reply({"message": {"content": content}, "total_duration": 2_500_000_000, "prompt_eval_count": 900, "eval_count": 60})

    monkeypatch.setattr(aihelper.requests, "post", post)
    answer, took = aihelper.ask("qwen-test", "GUIDE", "BOOK", address="http://pc:11434/")
    assert sent["url"] == "http://pc:11434/api/chat" and sent["body"]["model"] == "qwen-test"
    assert sent["body"]["messages"] == [{"role": "system", "content": "GUIDE"}, {"role": "user", "content": "BOOK"}]
    assert sent["body"]["think"] is False and sent["body"]["stream"] is False and sent["body"]["format"]["required"]
    assert sent["body"]["options"] == {"temperature": 0, "num_ctx": aihelper.CONTEXT} and sent["body"]["keep_alive"] == "1m"
    assert answer["title"] == "The Hobbit" and answer["authors"] == ["J. R. R. Tolkien"] and answer["number"] == "1"
    assert answer["unsure"] == ["publisher"] and answer["tags"] == [] and answer["description"] == ""
    assert took == {"seconds": 2.5, "words_in": 900, "words_out": 60}

    monkeypatch.setattr(aihelper.requests, "post", lambda url, json=None, timeout=None: _Reply({"message": {"content": "not json"}}))
    with pytest.raises(aihelper.HelperError):
        aihelper.ask("qwen-test", "GUIDE", "BOOK")
    monkeypatch.setattr(aihelper.requests, "post", lambda url, json=None, timeout=None: _Reply({"error": "no such model"}, 404))
    with pytest.raises(aihelper.HelperError):
        aihelper.ask("qwen-test", "GUIDE", "BOOK")


def test_a_model_that_spilled_off_the_graphics_card_is_noticed(monkeypatch):
    ps = {"models": [{"name": "qwen3.5:9b-q4_K_M", "size": 8_000_000_000, "size_vram": 5_000_000_000}]}
    monkeypatch.setattr(aihelper.requests, "get", lambda url, timeout=None: _Reply(ps))
    assert aihelper.loaded() == [{"name": "qwen3.5:9b-q4_K_M", "gb": 8.0, "spilled_gb": 3.0}]

    def down(url, timeout=None):
        raise aihelper.requests.ConnectionError("refused")

    monkeypatch.setattr(aihelper.requests, "get", down)
    assert aihelper.loaded() == []


def test_a_sample_is_spread_and_the_same_seed_picks_the_same_books():
    def book(number, kind, origin=""):
        return {"id": number, "key": "k%d" % number, "own_formats": {"PDF": "x.pdf"}, "formats": {"PDF": "x.pdf"}, "_kind": kind, "_origin": origin}

    books = [book(n, kinds.FICTION) for n in range(1, 31)] + [book(n, kinds.UNSORTED) for n in range(31, 41)]
    books += [book(n, kinds.TABLETOP, "Pathfinder/1st Edition/Pawns/a.pdf") for n in range(41, 91)]
    books += [book(n, kinds.TABLETOP, "D&D/5e/b.pdf") for n in range(91, 96)]
    books += [dict(book(96, kinds.GRAPHIC), own_formats={}, formats={})]  # an entry with no file is never picked
    facts = {b["key"]: {"kind": b["_kind"], "role": "", "origin": b["_origin"]} for b in books}
    counts = {"books": 10, "graphic": 5, "tabletop": 8}
    picked = aihelper.pick_sample(books, facts, counts, seed=7)
    assert [len(picked[group]) for group in ("books", "graphic", "tabletop")] == [10, 0, 8]
    assert sum(1 for b in picked["books"] if b["_kind"] == kinds.UNSORTED) == 5      # turn about, not 3 fiction to 1
    assert sum(1 for b in picked["tabletop"] if b["_origin"].startswith("D&D")) == 4  # the small folder gets its share
    again = aihelper.pick_sample(books, facts, counts, seed=7)
    assert [b["id"] for b in again["tabletop"]] == [b["id"] for b in picked["tabletop"]]
    used = [b["id"] for group in picked.values() for b in group]
    fresh = aihelper.pick_sample(books, facts, counts, seed=7, skip=used)
    assert not set(used) & {b["id"] for group in fresh.values() for b in group}


def test_marking_tells_right_from_wrong_from_invented():
    right = _answer(title="The Hobbit", authors=["J. R. R. Tolkien"], series="", publisher="Allen & Unwin")
    marks = aihelper.mark(_answer(title="the hobbit.", authors=["J.R.R. Tolkien"], series="Middle-earth", publisher="HarperCollins"), right)
    assert marks["title"] == "right" and marks["authors"] == "right" and marks["kind"] == "right"
    assert marks["series"] == "invented" and marks["publisher"] == "wrong" and marks["number"] == "right"
    assert aihelper.same("title", "Bestiary", "Bestiary 2") is False
    assert aihelper.same("title", "Homo Deus: A Brief History of Tomorrow", "Homo Deus") is True   # subtitles are kept; the sheet may lack one
    assert aihelper.same("title", "Clanbook: Assamite", "Clanbook: Ravnos") is False and aihelper.same("title", "Clanbook: Ravnos", "Clanbook") is True
    assert aihelper.same("publisher", "Wordware", "Wordware Publishing") is True
    assert aihelper.same("authors", ["B Smith", "A Jones"], ["A. Jones", "B. Smith"]) is True
    assert aihelper.same("authors", ["A Jones", "B Smith", "C Day"], ["A Jones", "B Smith"]) is True   # every writer named is fine
    assert aihelper.same("authors", ["A Jones"], ["A Jones", "B Smith"]) is False and aihelper.same("authors", ["A Jones"], []) is False
    aid = aihelper.mark(_answer(title="Maps", authors=["Paizo"], publisher="Paizo", kind="Tabletop"), _answer(title="Maps", kind="Tabletop"))
    assert aid["authors"] == "right" and aid["publisher"] == "invented"   # the publisher stands in as author; it is marked as publisher
    assert aihelper.same("number", "3.0", "3") is True


def test_a_trial_is_run_carried_on_from_and_marked(tmp_path, monkeypatch):
    def shown(number, group, kind, readable=True):
        return {"id": number, "key": "k%d" % number, "group": group, "kind": kind, "role": "", "title": "file%d.pdf" % number, "authors": ["admin"],
                "series": "", "number": "", "publisher": "", "tags": [], "has_description": False, "format": "PDF", "file": "file%d.pdf" % number,
                "folder": "", "pages": 10, "front": "words " * 60, "contents": "", "back": "", "readable": readable}

    sample = [shown(1, "books", "Fiction"), shown(2, "books", "Fiction"), shown(3, "graphic", "Graphic novel", readable=False)]
    for record in sample:
        aihelper.add_line(tmp_path / "sample.jsonl", record)
    aihelper.write_sheet(tmp_path / "answers.csv", sample, drafts={
        1: {"title": "The Hobbit", "authors": ["J. R. R. Tolkien"], "kind": "Fiction", "tags": ["Fantasy", "Classic"]},
        2: {"title": "Dune", "authors": ["Frank Herbert"], "kind": "Fiction", "tags": ["Science fiction"]}})
    key = aihelper.read_sheet(tmp_path / "answers.csv")
    assert set(key) == {1, 2} and key[1]["authors"] == ["J. R. R. Tolkien"] and key[1]["tags"] == ["Fantasy", "Classic"]  # book 3 isn't filled in

    replies = {"file1.pdf": {"title": "The Hobbit", "authors": ["J. R. R. Tolkien"], "kind": "Fiction", "tags": ["Fantasy", "Dragons"], "description": "A hobbit goes out."},
               "file2.pdf": {"title": "Dune Messiah", "authors": ["Frank Herbert"], "kind": "Fiction", "series": "Dune", "unsure": ["title"]},
               "file3.pdf": {"title": "Saga", "kind": "Graphic novel", "series": "Saga", "number": "3"}}
    calls = []

    def post(url, json=None, timeout=None):
        calls.append(url.rsplit("/", 1)[-1])
        if url.endswith("/api/generate"):
            return _Reply({})
        name = next(name for name in replies if name in json["messages"][1]["content"])
        return _Reply({"message": {"content": __import__("json").dumps(replies[name])}, "total_duration": 4_000_000_000})

    monkeypatch.setattr(aihelper.requests, "post", post)
    monkeypatch.setattr(aihelper.requests, "get", lambda url, timeout=None: _Reply({"models": []}))
    said = []
    assert aihelper.run(tmp_path, "qwen:test", say=said.append) == 3      # the one with no words is asked by its file name
    assert calls == ["chat", "chat", "chat", "generate"]                  # and the model is sent away at the end
    assert aihelper.run(tmp_path, "qwen:test", say=said.append) == 0      # nothing is asked twice
    records = aihelper.read_lines(aihelper.run_file(tmp_path, "qwen:test"))
    assert [record["readable"] for record in records] == [True, True, False]
    results = aihelper.score(tmp_path, "qwen:test")
    assert set(results) == {"books"}                                      # book 3 has no checked answer, so it isn't marked
    books = results["books"]
    assert books["books"] == 2 and books["both"] == 1 and books["share"] == 0.5 and not books["passes"]
    assert books["invented"] == 1 and books["sure_and_wrong"] == 1        # the series was invented, and said with confidence
    assert records[0]["answer"]["tags"] == ["Fantasy"] and records[0]["answer"]["new_tags"] == ["Dragons"]  # not a fiction tag
    assert books["tags_kept"] == [1.0] and books["tags_found"] == [0.5, 0.0] and books["no_description"] == 1
    assert [miss["id"] for miss in books["misses"]] == [2] and set(books["misses"][0]["fields"]) == {"title", "series"}
    lines = []
    aihelper.report(results, say=lines.append)
    assert any("below 9 in 10" in line for line in lines) and any("Dune Messiah" in line for line in lines)


def test_a_run_stops_when_the_model_is_in_ordinary_memory(tmp_path, monkeypatch):
    for number in (1, 2):
        aihelper.add_line(tmp_path / "sample.jsonl", {
            "id": number, "key": "k", "group": "books", "kind": "Fiction", "role": "", "title": "t", "authors": [], "series": "", "number": "",
            "publisher": "", "tags": [], "format": "PDF", "file": "f.pdf", "folder": "", "pages": 3, "front": "words " * 60, "contents": "",
            "back": "", "readable": True})
    gone = []

    def post(url, json=None, timeout=None):
        if url.endswith("/api/generate"):
            gone.append(json)
            return _Reply({})
        return _Reply({"message": {"content": '{"title": "T", "kind": "Fiction"}'}})

    monkeypatch.setattr(aihelper.requests, "post", post)
    monkeypatch.setattr(aihelper.requests, "get", lambda url, timeout=None: _Reply(
        {"models": [{"name": "qwen:big", "size": 9_000_000_000, "size_vram": 4_000_000_000}]}))
    with pytest.raises(aihelper.HelperError, match="did not fit on the graphics card"):
        aihelper.run(tmp_path, "qwen:big", say=lambda line: None)
    assert gone == [{"model": "qwen:big", "keep_alive": 0}]               # stopped, and the memory handed back
    assert len(aihelper.read_lines(aihelper.run_file(tmp_path, "qwen:big"))) == 1
    assert aihelper.run(tmp_path, "qwen:big", allow_spill=True, say=lambda line: None) == 1


def test_from_a_terminal_a_sample_and_its_sheet_are_made_once(tmp_path, capsys):
    folders = demo.build(tmp_path / "demo")
    trial = tmp_path / "trial"
    made = aihelper.main(["sample", "--folder", str(trial), "--library", str(folders["library"]), "--counts", "books=3,graphic=1,tabletop=1"])
    assert made == 0 and len(aihelper.read_lines(trial / "sample.jsonl")) >= 3
    assert aihelper.main(["sample", "--folder", str(trial), "--library", str(folders["library"])]) == 1  # a trial's books stay the same
    assert aihelper.main(["sheet", "--folder", str(trial)]) == 0 and (trial / "answers.csv").read_bytes().startswith(b"\xef\xbb\xbf")
    assert aihelper.main(["sheet", "--folder", str(trial)]) == 1   # a person's answers are never written over
    assert aihelper.main(["score", "--folder", str(trial), "--model", "qwen:test"]) == 1
    assert "Nothing to mark yet" in capsys.readouterr().err
