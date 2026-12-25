"""The household's 3D printer (a Bambu Lab printer on the home network): what it is printing, and its camera.

Family Hub only watches. It listens to what the printer says about itself over the home network (the same
feed Bambu Studio shows, MQTT on port 8883, signed in with the access code from the printer's screen) and
never sends it a command beyond "tell me everything once". Nothing goes through Bambu's cloud.

The camera is RTSP video a browser cannot play, so a small converter (go2rtc, the "printer" profile in
docker-compose.yml) turns it into MP4 and still pictures. The converter has no sign-in of its own and is not
published outside Docker: the browser gets the video through Family Hub, behind the usual sign-in. See docs/23.
"""
import json
import secrets
import ssl
import threading
import time
from urllib.parse import quote

import requests

STREAM = "printer"  # the camera's name inside the converter
QUIET = 45  # seconds without a word before the printer counts as out of touch
SPEEDS = {1: "Silent", 2: "Standard", 3: "Sport", 4: "Ludicrous"}
# the printer's own words for what it is doing -> the page's states
STATES = {"RUNNING": "printing", "PREPARE": "preparing", "SLICING": "preparing", "INIT": "preparing",
          "PAUSE": "paused", "FAILED": "problem", "FINISH": "finished", "IDLE": "idle"}


class PrinterError(Exception):
    pass


def _number(value, default=None):
    try:
        return float(str(value).strip().rstrip("%").replace("dBm", ""))
    except (TypeError, ValueError):
        return default


def _whole(value, default=None):
    number = _number(value)
    return default if number is None else int(round(number))


def merge(into, new):
    """Lay a report over what is already known. Some printers only send what changed, so nothing is dropped."""
    for key, value in new.items():
        if isinstance(value, dict) and isinstance(into.get(key), dict):
            merge(into[key], value)
        else:
            into[key] = value
    return into


def _packed(value):
    """Newer printers send a temperature and its target as one number: the low half is now, the high half the target."""
    number = _whole(value)
    if number is None:
        return None, None
    return number & 0xFFFF, number >> 16


def _inside(report, *path):
    for key in path:
        if isinstance(report, list):
            report = report[key] if isinstance(key, int) and len(report) > key else None
        else:
            report = report.get(key) if isinstance(report, dict) else None
        if report is None:
            return None
    return report


def heat(report):
    """Nozzle, bed and chamber: [{part, now, target}]. A target of None means that part has no heater to set."""
    rows = []
    nozzle, nozzle_target = _whole(report.get("nozzle_temper")), _whole(report.get("nozzle_target_temper"))
    if nozzle is None:
        nozzle, nozzle_target = _packed(_inside(report, "device", "extruder", "info", 0, "temp"))
    bed, bed_target = _whole(report.get("bed_temper")), _whole(report.get("bed_target_temper"))
    if bed is None:
        bed, bed_target = _packed(_inside(report, "device", "bed", "info", "temp"))
    chamber = _whole(report.get("chamber_temper"))
    if chamber is None:
        chamber = _packed(_inside(report, "device", "ctc", "info", "temp"))[0]
    if nozzle is not None:
        rows.append({"part": "Nozzle", "now": nozzle, "target": nozzle_target or 0})
    if bed is not None:
        rows.append({"part": "Bed", "now": bed, "target": bed_target or 0})
    if chamber is not None and 0 < chamber < 200:  # printers without a chamber sensor send 0 or nonsense
        rows.append({"part": "Chamber", "now": chamber, "target": None})
    return rows


def _colour(value):
    text = str(value or "")
    return "#" + text[:6].lower() if len(text) >= 6 and all(char in "0123456789abcdefABCDEF" for char in text[:6]) else ""


def _spool(tray, slot, using):
    kind = str(tray.get("tray_sub_brands") or tray.get("tray_type") or "").strip()
    if not kind:
        return {"slot": slot, "empty": True}
    left = _number(tray.get("remain"))
    return {"slot": slot, "empty": False, "kind": kind[:40], "colour": _colour(tray.get("tray_color")),
            "left": None if left is None or left < 0 else min(100, int(left)), "using": using}


def spools(report):
    """The filament loaded: every slot of every feeder box, then a spool on the outside holder if one is set."""
    boxes = _inside(report, "ams", "ams") or []
    now = _whole(_inside(report, "ams", "tray_now"), 255)
    found = []
    for box_at, box in enumerate(box for box in boxes if isinstance(box, dict)):
        for tray_at, tray in enumerate(tray for tray in (box.get("tray") or []) if isinstance(tray, dict)):
            slot = "%s%d" % ("ABCD"[box_at % 4] if len(boxes) > 1 else "", tray_at + 1)
            found.append(_spool(tray, slot, now == box_at * 4 + tray_at))
    outside = report.get("vt_tray")
    if isinstance(outside, dict) and (now == 254 or not found):
        spool = _spool(outside, "Outside", now == 254)
        if not spool["empty"]:
            found.append(spool)
    return found


def problems(report):
    """What the printer says is wrong, as its own codes (its screen and Bambu's site explain each one)."""
    codes = []
    for item in report.get("hms") or []:
        if isinstance(item, dict):
            attr, code = _whole(item.get("attr"), 0), _whole(item.get("code"), 0)
            codes.append("%04X-%04X-%04X-%04X" % (attr >> 16 & 0xFFFF, attr & 0xFFFF, code >> 16 & 0xFFFF, code & 0xFFFF))
    error = _whole(report.get("print_error"), 0)
    if error:
        codes.append("%04X-%04X" % (error >> 16 & 0xFFFF, error & 0xFFFF))
    return codes[:6]


def _signal(value):
    strength = _number(value)
    if strength is None:
        return ""
    return "Strong" if strength >= -60 else "Fair" if strength >= -72 else "Weak"


def _light(report):
    for lamp in report.get("lights_report") or []:
        if isinstance(lamp, dict) and lamp.get("node") == "chamber_light":
            return lamp.get("mode") == "on"
    return None


def _job_name(report):
    name = str(report.get("subtask_name") or report.get("gcode_file") or "").strip()
    return name.rsplit("/", 1)[-1][:120]


def reading(report, now=None):
    """The printer's report as the page shows it. Everything is optional: printers differ in what they say."""
    now = now or time.time()
    said = str(report.get("gcode_state") or "").upper()
    state = STATES.get(said, "idle")
    wrong = problems(report)
    if state == "paused" and wrong:
        state = "problem"
    name = _job_name(report)
    job = None
    if name and state != "idle":
        percent = max(0, min(100, _whole(report.get("mc_percent"), 0)))
        minutes = max(0, _whole(report.get("mc_remaining_time"), 0))
        started = _whole(report.get("gcode_start_time"), 0)
        job = {"file": name, "percent": 100 if state == "finished" else percent,
               "layer": max(0, _whole(report.get("layer_num"), 0)), "layers": max(0, _whole(report.get("total_layer_num"), 0)),
               "minutes_left": 0 if state == "finished" else minutes,
               "finish": int(now + minutes * 60) if state in ("printing", "preparing") and minutes else None,
               "started": started if started > 1_000_000_000 else None}
    fan = _number(report.get("cooling_fan_speed"))
    nozzle = str(report.get("nozzle_diameter") or "").strip()
    return {
        "state": state, "job": job, "heat": heat(report), "spools": spools(report), "problems": wrong,
        "speed": SPEEDS.get(_whole(report.get("spd_lvl"))) or "",
        "fan": None if fan is None else min(100, int(round(fan / 15 * 100))),
        "light": _light(report), "wifi": _signal(report.get("wifi_signal")),
        "nozzle": nozzle if _number(nozzle) else "",
    }


def _tls():
    # The printer signs its own certificate, for its serial number, not its address. There is nothing to check
    # it against, and the connection never leaves the home network.
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    return context


def _refused(reason):
    text = str(reason)
    if "authoriz" in text.lower() or "user name" in text.lower() or "password" in text.lower():
        return "The printer refused the access code. Read it off the printer's screen again."
    return "The printer refused the connection (%s)." % text


class Printer:
    def __init__(self, hub):
        self.hub = hub
        self._lock = threading.Lock()
        self._report = {}
        self._heard = 0.0
        self._error = ""
        self._client = None
        self._listening_to = None  # the (address, serial, code) the listener was started with
        self._times = {}  # when Family Hub itself saw this job start and finish, for printers that do not say
        self._camera_source = None

    # ------------------------------------------------------------ settings

    def _settings(self, config=None):
        config = config or self.hub.config
        return (config.printer_host.strip(), config.printer_serial.strip().upper(), config.printer_access_code.strip())

    @property
    def configured(self):
        return all(self._settings())

    # ------------------------------------------------------------ listening

    def _new_client(self, settings, on_report, on_trouble):
        import paho.mqtt.client as mqtt
        host, serial, code = settings
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="family-hub-" + secrets.token_hex(4))
        client.username_pw_set("bblp", code)
        client.tls_set_context(_tls())
        client.reconnect_delay_set(min_delay=2, max_delay=30)

        def connected(client, userdata, flags, reason, properties=None):
            if getattr(reason, "is_failure", False):
                on_trouble(_refused(reason))
                return
            on_trouble("")
            client.subscribe("device/%s/report" % serial)
            # ask for the whole picture once: some printers otherwise only send what changes
            client.publish("device/%s/request" % serial, json.dumps({"pushing": {"sequence_id": "0", "command": "pushall"}}))

        def message(client, userdata, msg):
            try:
                said = json.loads(msg.payload.decode("utf-8", "replace"))
            except ValueError:
                return
            if isinstance(said, dict) and isinstance(said.get("print"), dict):
                on_report(said["print"])

        def failed(client, userdata):
            on_trouble("Nothing answered at %s. The printer may be switched off, or its address has changed." % host)

        client.on_connect = connected
        client.on_message = message
        client.on_connect_fail = failed
        return client

    def _hear(self, report):
        with self._lock:
            merge(self._report, report)
            self._heard = time.time()
            self._error = ""
            self._note_times()

    def _note_times(self):
        """Remember when this job was first seen starting and finishing (called with the lock held)."""
        name, state = _job_name(self._report), STATES.get(str(self._report.get("gcode_state") or "").upper(), "idle")
        if not name or state == "idle":
            return
        if self._times.get("file") != name:
            fresh = _whole(self._report.get("mc_percent"), 0) <= 1 and state in ("printing", "preparing")
            self._times = {"file": name, "started": int(time.time()) if fresh else None, "finished": None}
        if state == "finished" and not self._times.get("finished"):
            self._times["finished"] = int(time.time())
        elif state != "finished":
            self._times["finished"] = None

    def _trouble(self, message):
        with self._lock:
            self._error = message

    def listen(self):
        """Keep one listener going for the printer in the settings; start again when the settings change."""
        settings = self._settings()
        with self._lock:
            if settings == self._listening_to:
                return
            old, self._client, self._listening_to = self._client, None, settings
            self._report, self._heard, self._error, self._times = {}, 0.0, "", {}
        if old is not None:
            try:
                old.loop_stop()
                old.disconnect()
            except Exception:  # a listener that is already gone is as stopped as it gets
                pass
        if not all(settings):
            return
        try:
            client = self._new_client(settings, self._hear, self._trouble)
            client.connect_async(settings[0], 8883, keepalive=60)
            client.loop_start()
        except Exception as exc:  # no paho-mqtt, or an address that is not one
            self._trouble("Could not start listening to the printer: %s" % str(exc)[:160])
            return
        with self._lock:
            self._client = client

    def stop(self):
        with self._lock:
            client, self._client, self._listening_to = self._client, None, None
        if client is not None:
            client.loop_stop()

    # ------------------------------------------------------------ what the page asks for

    def status(self):
        if not self.configured:
            return {"configured": False}
        self.listen()
        now = time.time()
        with self._lock:
            report, heard, error, times = json.loads(json.dumps(self._report)), self._heard, self._error, dict(self._times)
        data = reading(report, now) if report else {"state": "off", "job": None, "heat": [], "spools": [], "problems": []}
        in_touch = bool(heard) and now - heard < QUIET
        if not in_touch:
            data["state"] = "off"
        if data.get("job"):
            data["job"]["started"] = data["job"]["started"] or times.get("started")
            data["job"]["finished"] = times.get("finished") if data["state"] == "finished" else None
        data.update(configured=True, in_touch=in_touch, heard=int(now - heard) if heard else None,
                    heard_at=int(heard) if heard else None, error="" if in_touch else error,
                    address=self.hub.config.printer_host, camera=bool(self.hub.config.printer_camera_url))
        return data

    def check(self, config):
        """For Admin's Test button: sign in to the printer in ``config`` and wait for it to say something."""
        settings = self._settings(config)
        if not all(settings):
            return {"ok": False, "message": "Enter the printer's address, serial number and access code."}
        heard, said = threading.Event(), {}

        def trouble(message):
            if message:
                said["error"] = message
                heard.set()

        try:
            client = self._new_client(settings, lambda report: (said.update(report=report), heard.set()), trouble)
            client.connect_async(settings[0], 8883, keepalive=30)
            client.loop_start()
        except Exception as exc:
            return {"ok": False, "message": "Could not try the printer: %s" % str(exc)[:160]}
        try:
            heard.wait(10)
        finally:
            client.loop_stop()
            try:
                client.disconnect()
            except Exception:
                pass
        if said.get("error"):
            return {"ok": False, "message": said["error"]}
        if "report" not in said:
            return {"ok": False, "message": "The printer let Family Hub in but said nothing. Check the serial number: it is on "
                                            "the printer's screen under Settings, Device, and on the sticker at the back."}
        return {"ok": True, "message": "Connected. The printer is talking to Family Hub." + self._camera_word(config)}

    # ------------------------------------------------------------ camera

    def _camera_word(self, config):
        if not config.printer_camera_url:
            return ""
        try:
            requests.get(config.printer_camera_url + "/api", timeout=3)
        except requests.RequestException:
            return " The camera's converter is not running: start it with docker compose --profile printer up -d"
        return " The camera's converter is running."

    def _camera(self, path, wait, stream=False):
        """Ask the converter for the camera, telling it first where the camera is if it does not know (or forgot)."""
        config = self.hub.config
        if not (self.configured and config.printer_camera_url):
            raise PrinterError("The camera is not set up.")
        host, _, code = self._settings()
        source = "rtspx://bblp:%s@%s:322/streaming/live/1" % (quote(code, safe=""), host)
        reply = None
        try:
            for attempt in (1, 2):
                if self._camera_source != source or attempt == 2:
                    requests.put(config.printer_camera_url + "/api/streams", params={"name": STREAM, "src": source},
                                 timeout=5).raise_for_status()
                    self._camera_source = source
                reply = requests.get(config.printer_camera_url + path, params={"src": STREAM}, stream=stream, timeout=(5, wait))
                if reply.status_code == 200:
                    return reply
                reply.close()  # the converter was restarted and has forgotten the camera: tell it again, once
        except requests.RequestException as exc:
            self._camera_source = None
            raise PrinterError("The camera's converter did not answer.") from exc
        raise PrinterError("The camera did not send a picture (%d)." % reply.status_code)

    def video(self):
        """The live picture as MP4 that never ends, to hand on a piece at a time."""
        return self._camera("/api/stream.mp4", 20, stream=True)

    def snapshot(self):
        """One still picture, for browsers that will not play the video."""
        reply = self._camera("/api/frame.jpeg", 20)
        try:
            picture = reply.content
        finally:
            reply.close()
        if not picture:  # the converter answers "fine" with nothing in it when the camera refuses or is off
            raise PrinterError("The camera did not send a picture.")
        return picture
