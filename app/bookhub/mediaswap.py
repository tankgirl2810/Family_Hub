"""A film or TV download nobody is sharing does not sit there for ever.

Films and TV only (the downloads Radarr and Sonarr sent to qBittorrent); books have bookswap. A download with nobody
sharing it for BACK_AFTER goes to the back of qBittorrent's line, so the rest go ahead. Still nobody after SWAP_AFTER:
it is taken off Radarr's or Sonarr's queue with its unfinished files, that release is blocklisted so it is not picked
again, and every indexer is searched again. Radarr or Sonarr then take the best other version in the household
quality (2160p first, 1080p when that is all there is, never lower).

A download someone paused, or one that was waiting its turn before it ever stalled, is left alone: nobody is sharing
it only because it is not running. One sent to the back of the line by this keeps counting while it waits there.
"""
import json
import logging
import time

import requests

from . import db, integrations
from .media import MediaError, TORRENT_KINDS, _dicts

BACK_AFTER = 2 * 3600   # seconds with nobody sharing before it goes to the back of the line
SWAP_AFTER = 6 * 3600   # and before another version is looked for
SWAPS_AT_ONCE = 2       # each minute, so a pile of stuck downloads does not hammer the indexers together
KEY = "media:quiet"     # torrent hash -> {"since", "back", "left"}
LOG_KEY = "media:swapped"  # the last swaps, newest first
log = logging.getLogger("bookhub")


def watched(hub):
    """{hash: {"since", "back", "left"}} for the film and TV downloads nobody is sharing; for the Downloads page."""
    return hub.media._kept(KEY)


def run(hub, now=None):
    """Run every minute by the background jobs."""
    config, media = hub.config, hub.media
    if not config.qbit_url:
        return
    now = now or time.time()
    con = hub.con()
    quiet = media._kept(KEY)
    try:
        session = integrations.qbit_session(config)
        found = _dicts(session.get(config.qbit_url + "/api/v2/torrents/info", timeout=8).json())
    except (integrations.IntegrationError, requests.RequestException, ValueError):
        return
    back, swap = [], []
    for torrent in found:
        torrent_hash, state = torrent.get("hash"), torrent.get("state") or ""
        if not torrent_hash or torrent.get("category") not in TORRENT_KINDS:
            continue
        watch = quiet.get(torrent_hash)
        nobody = state == "stalledDL" or state in ("metaDL", "forcedMetaDL")
        if (torrent.get("progress") or 0) >= 1 or (torrent.get("dlspeed") or 0) > 0:
            quiet.pop(torrent_hash, None)
        elif nobody or (state == "queuedDL" and watch and watch.get("back")):
            watch = quiet.setdefault(torrent_hash, {"since": now, "back": False, "left": False})
            if watch.get("left"):
                continue  # Radarr and Sonarr do not know it: nothing to look for again
            if now - watch["since"] >= SWAP_AFTER:
                swap.append(torrent)
            elif now - watch["since"] >= BACK_AFTER and not watch["back"]:
                back.append(torrent_hash)
        else:
            quiet.pop(torrent_hash, None)  # downloading, paused by someone, waiting its turn, or in trouble
    if back:
        try:
            media._queue_move(session, back, "bottomPrio")
            for torrent_hash in back:
                quiet[torrent_hash]["back"] = True
        except requests.RequestException:
            pass  # tried again next minute
    for torrent in sorted(swap, key=lambda torrent: quiet[torrent["hash"]]["since"])[:SWAPS_AT_ONCE]:
        torrent_hash = torrent["hash"]
        try:
            title = _look_for_another(hub, torrent_hash)
        except MediaError as exc:
            log.warning("could not look for another version of %s: %s", torrent.get("name"), exc)
            continue
        if title is None:
            quiet[torrent_hash]["left"] = True
            continue
        quiet.pop(torrent_hash)
        try:
            swapped = json.loads(db.kv_get(con, LOG_KEY) or "[]")
        except ValueError:
            swapped = []
        swapped.insert(0, {"title": title, "name": torrent.get("name") or "", "at": db.now()})
        db.kv_set(con, LOG_KEY, json.dumps(swapped[:20]))
        log.info("nobody shared %s for %d hours: looking for another version of %s", torrent.get("name"), SWAP_AFTER // 3600, title)
    known = {torrent.get("hash") for torrent in found}
    db.kv_set(con, KEY, json.dumps({torrent_hash: watch for torrent_hash, watch in quiet.items() if torrent_hash in known}))


def _look_for_another(hub, torrent_hash):
    """Take the download off Radarr's or Sonarr's queue (and qBittorrent, with its unfinished files), blocklist that
    release, and search again. Returns the film's or show's title, or None when neither knows the download."""
    media = hub.media
    for kind in ("film", "show"):
        if not media.configured(kind):
            continue
        arr, film = media.arr(kind), kind == "film"
        records = [record for record in _dicts((arr.get("queue", pageSize=2000, **({"includeMovie": "true"} if film else {"includeSeries": "true", "includeEpisode": "true"})) or {}).get("records"))
                   if (record.get("downloadId") or "").lower() == torrent_hash.lower() and record.get("id")]
        if not records:
            continue
        # skipRedownload: the search below is ours, so Radarr or Sonarr do not also start one
        arr("DELETE", "queue/bulk", params={"removeFromClient": "true", "blocklist": "true", "skipRedownload": "true"},
            json={"ids": [record["id"] for record in records]})
        if film:
            owner = records[0].get("movieId")
            if owner:
                arr("POST", "command", json={"name": "MoviesSearch", "movieIds": [owner]})
            return (records[0].get("movie") or {}).get("title") or records[0].get("title") or ""
        episodes = sorted({record["episodeId"] for record in records if record.get("episodeId")})
        if episodes:
            arr("POST", "command", json={"name": "EpisodeSearch", "episodeIds": episodes})
        return (records[0].get("series") or {}).get("title") or records[0].get("title") or ""
    return None
