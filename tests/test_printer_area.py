"""The 3D printer page: what the printer says about itself, and its camera passed through (printer.py)."""
import pytest

from test_app import app, client, login  # noqa: F401

from bookhub import printer

REPORT = {
    "gcode_state": "RUNNING", "subtask_name": "planter-large", "mc_percent": 45, "mc_remaining_time": 84,
    "layer_num": 142, "total_layer_num": 318, "nozzle_temper": 219.6, "nozzle_target_temper": 220,
    "bed_temper": 65, "bed_target_temper": 65, "chamber_temper": 38, "spd_lvl": 2, "cooling_fan_speed": "15",
    "wifi_signal": "-48dBm", "nozzle_diameter": "0.4", "lights_report": [{"node": "chamber_light", "mode": "on"}],
    "ams": {"tray_now": "0", "ams": [{"id": "0", "tray": [
        {"id": "0", "tray_type": "PLA", "tray_sub_brands": "PLA Basic", "tray_color": "8FD6BFFF", "remain": 62},
        {"id": "1", "tray_type": "PETG", "tray_color": "F08A24FF", "remain": -1},
        {"id": "2"}, {"id": "3"}]}]},
}


def test_a_running_print_is_read_as_the_page_shows_it():
    read = printer.reading(REPORT, now=1_000_000)
    assert read["state"] == "printing"
    assert read["job"] == {"file": "planter-large", "percent": 45, "layer": 142, "layers": 318, "minutes_left": 84,
                           "finish": 1_000_000 + 84 * 60, "started": None}
    assert read["heat"] == [{"part": "Nozzle", "now": 220, "target": 220}, {"part": "Bed", "now": 65, "target": 65},
                            {"part": "Chamber", "now": 38, "target": None}]
    assert read["speed"] == "Standard" and read["fan"] == 100 and read["light"] is True
    assert read["wifi"] == "Strong" and read["nozzle"] == "0.4" and read["problems"] == []
    first, second, third, fourth = read["spools"]
    assert first == {"slot": "1", "empty": False, "kind": "PLA Basic", "colour": "#8fd6bf", "left": 62, "using": True}
    assert second["kind"] == "PETG" and second["left"] is None and second["using"] is False  # the printer could not weigh it
    assert third == {"slot": "3", "empty": True} and fourth == {"slot": "4", "empty": True}


def test_states_problems_and_the_newer_packed_temperatures():
    assert printer.reading({"gcode_state": "IDLE", "subtask_name": "old-job"})["job"] is None
    assert printer.reading({})["state"] == "idle"
    done = printer.reading({"gcode_state": "FINISH", "subtask_name": "a", "mc_percent": 97, "mc_remaining_time": 3})
    assert done["state"] == "finished" and done["job"]["percent"] == 100 and done["job"]["finish"] is None
    paused = printer.reading({"gcode_state": "PAUSE", "subtask_name": "a"})
    assert paused["state"] == "paused"
    stuck = printer.reading({"gcode_state": "PAUSE", "subtask_name": "a", "hms": [{"attr": 0x07002000, "code": 0x00020001}]})
    assert stuck["state"] == "problem" and stuck["problems"] == ["0700-2000-0002-0001"]
    # newer printers: now in the low half, the target in the high half
    packed = {"device": {"extruder": {"info": [{"id": 0, "temp": (220 << 16) | 215}]}, "bed": {"info": {"temp": (65 << 16) | 60}},
                         "ctc": {"info": {"temp": 35}}}}
    assert printer.heat(packed) == [{"part": "Nozzle", "now": 215, "target": 220}, {"part": "Bed", "now": 60, "target": 65},
                                    {"part": "Chamber", "now": 35, "target": None}]
    # rubbish from the printer is left out, not passed on
    assert printer.reading({"gcode_state": 7, "ams": "none", "hms": "x", "lights_report": [3], "nozzle_temper": "warm"})["heat"] == []


def test_reports_that_only_say_what_changed_are_laid_over_the_rest():
    known = printer.merge({}, REPORT)
    printer.merge(known, {"mc_percent": 46, "ams": {"tray_now": "1"}})
    assert known["mc_percent"] == 46 and known["layer_num"] == 142
    assert known["ams"]["tray_now"] == "1" and len(known["ams"]["ams"][0]["tray"]) == 4


@pytest.fixture()
def quiet(monkeypatch):
    """No real listener: the tests put the printer's words in themselves."""
    monkeypatch.setattr(printer.Printer, "listen", lambda self: None)


def set_up(client):
    r = client.post("/api/admin/connections", json={"values": {
        "printer_host": "192.168.0.58", "printer_serial": "01p00a000000001", "printer_access_code": "12345678"}})
    assert r.status_code == 200


def test_the_printer_page_is_for_the_household(app, client, quiet):
    login(client, "You")
    assert client.get("/api/state").get_json()["printer"] is False  # not set up yet
    assert client.get("/api/printer").get_json() == {"configured": False}
    set_up(client)
    assert client.get("/api/state").get_json()["printer"] is True
    groups = {g["id"]: g for g in client.get("/api/admin/connections").get_json()["groups"]}
    code = next(f for f in groups["printer"]["fields"] if f["name"] == "printer_access_code")
    assert code["set"] is True and code["value"] == ""  # the access code is never sent back

    status = client.get("/api/printer").get_json()
    assert status["configured"] is True and status["state"] == "off" and status["in_touch"] is False
    app.hub.printer._hear(dict(REPORT))
    status = client.get("/api/printer").get_json()
    assert status["state"] == "printing" and status["in_touch"] is True and status["job"]["layer"] == 142
    assert status["address"] == "192.168.0.58" and "12345678" not in str(status)
    app.hub.printer._hear({"gcode_state": "FINISH"})
    status = client.get("/api/printer").get_json()
    assert status["state"] == "finished" and status["job"]["finished"]  # Family Hub noted when it saw it finish

    login(client, "Nan")  # a member who cannot ask for things: not one of the people who run the household
    assert client.get("/api/state").get_json()["printer"] is False
    assert client.get("/api/printer").status_code == 403
    assert client.get("/api/printer/camera.mp4").status_code == 403
    client.post("/api/logout")
    assert client.get("/api/printer").status_code == 401
    assert client.get("/api/printer/snapshot.jpg").status_code == 401


class Reply:
    def __init__(self, status=200, content=b""):
        self.status_code, self.content, self.closed = status, content, False

    def raise_for_status(self):
        pass

    def iter_content(self, size):
        yield self.content

    def close(self):
        self.closed = True


def test_the_camera_is_passed_on_from_the_converter(app, client, quiet, monkeypatch):
    asked, forgets = [], [True]  # the converter has been restarted once and does not know the camera

    def put(url, params=None, timeout=None):
        asked.append(("PUT", url, params))
        return Reply()

    def get(url, params=None, stream=False, timeout=None):
        asked.append(("GET", url, params))
        if forgets and forgets.pop():
            return Reply(404)
        return Reply(200, b"picture")

    monkeypatch.setattr(printer.requests, "put", put)
    monkeypatch.setattr(printer.requests, "get", get)
    login(client, "You")
    assert client.get("/api/printer/snapshot.jpg").status_code == 502  # no printer set up: nothing to show
    set_up(client)
    r = client.get("/api/printer/snapshot.jpg")
    assert r.status_code == 200 and r.data == b"picture" and r.headers["Content-Type"] == "image/jpeg"
    # told where the camera is (with the access code, inside Docker only), asked, told again after the 404, asked again
    assert [kind for kind, _, _ in asked] == ["PUT", "GET", "PUT", "GET"]
    assert asked[0][1] == "http://go2rtc:1984/api/streams"
    assert asked[0][2] == {"name": "printer", "src": "rtspx://bblp:12345678@192.168.0.58:322/streaming/live/1"}
    asked.clear()
    r = client.get("/api/printer/camera.mp4")
    assert r.status_code == 200 and r.data == b"picture" and r.headers["Content-Type"] == "video/mp4"
    assert [kind for kind, _, _ in asked] == ["GET"]  # the converter already knows the camera

    def down(url, **kw):
        raise printer.requests.ConnectionError("no converter")
    monkeypatch.setattr(printer.requests, "get", down)
    r = client.get("/api/printer/camera.mp4")
    assert r.status_code == 502 and "converter" in r.get_json()["error"]


def test_admin_test_button_says_what_is_missing(client, quiet):
    login(client, "You")
    r = client.post("/api/admin/connections/test", json={"group": "printer", "values": {"printer_host": "192.168.0.58"}}).get_json()
    assert r["ok"] is False and "serial number" in r["message"]
