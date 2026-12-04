"""Clip-Ablage (nginx-autoindex): Auflisten und authentifiziertes Durchreichen."""
from __future__ import annotations

import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from aiohttp import ClientError, ClientSession, ClientTimeout, web
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from . import const
from .const import CONF_CLIP_BASE_URL, CONF_KEEP_DAYS, DEFAULT_CLIP_BASE_URL, DEFAULT_KEEP_DAYS, DOMAIN

MAX_CLIPS = 200
FOLDER_RE = re.compile(r"^[A-Za-z0-9_-]+$")
FILE_RE = re.compile(r"^(?:event_\d{14}\.mp4|latest\.mp4)$")
_EVENT_HREF = re.compile(r'href="(event_(\d{14})\.mp4)"')
_PASS_HEADERS = ("Content-Range", "Accept-Ranges", "Content-Length")


_UMLAUTE = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "Ä": "Ae", "Ö": "Oe", "Ü": "Ue", "ß": "ss"})


def folder_name(name: str | None) -> str:
    """Kamera-Gerätename -> Ordnername der Clip-Ablage (z. B. „Türkamera“ -> „Tuerkamera“, Leerzeichen -> „_“)."""
    s = (name or "").translate(_UMLAUTE)
    s = re.sub(r"[^A-Za-z0-9_-]+", "_", s).strip("_")
    return s


def valid_folder(folder: str) -> bool:
    return bool(FOLDER_RE.fullmatch(folder))


def valid_filename(name: str) -> bool:
    return bool(FILE_RE.fullmatch(name))


def parse_autoindex(html: str) -> list[dict[str, str]]:
    """Clips aus nginx-autoindex-HTML, neueste zuerst, max. 200 (Zeit = lokale Zeit aus dem Dateinamen)."""
    clips = {}
    for name, stamp in _EVENT_HREF.findall(html):
        try:
            ts = datetime.strptime(stamp, "%Y%m%d%H%M%S")
        except ValueError:
            continue  # kaputter Zeitstempel (z. B. Monat 13)
        clips[name] = ts.isoformat()
    ordered = sorted(clips.items(), key=lambda kv: kv[0], reverse=True)[:MAX_CLIPS]
    return [{"filename": n, "time": t} for n, t in ordered]


def base_url(hass: HomeAssistant) -> str:
    entries = hass.config_entries.async_entries(DOMAIN)
    if not entries:
        return DEFAULT_CLIP_BASE_URL
    e = entries[0]
    return e.options.get(CONF_CLIP_BASE_URL, e.data.get(CONF_CLIP_BASE_URL, DEFAULT_CLIP_BASE_URL))


def keep_days(hass: HomeAssistant) -> int:
    entries = hass.config_entries.async_entries(DOMAIN)
    return entries[0].options.get(CONF_KEEP_DAYS, DEFAULT_KEEP_DAYS) if entries else DEFAULT_KEEP_DAYS


def media_root() -> Path:
    return Path(const.MEDIA_ROOT)


def list_local(root: Path, folder: str) -> list[dict[str, str]]:
    """Lokale Verbund-Clips (event_YYYYMMDDHHMMSS.mp4) eines Kameraordners; blockierend (Executor)."""
    if not valid_folder(folder) or not (root / folder).is_dir():
        return []
    names = (p.name for p in (root / folder).iterdir() if p.is_file() and not p.is_symlink())
    return parse_autoindex("".join(f'href="{n}"' for n in names))


def cleanup(root: Path, days: int, now: float | None = None) -> int:
    """event_*.mp4 in <root>/*/ löschen, deren Änderungszeit älter als `days` Tage ist; blockierend (Executor)."""
    limit = (time.time() if now is None else now) - days * 86400
    removed = 0
    if not root.is_dir():
        return 0
    for folder in root.iterdir():
        if folder.is_symlink() or not folder.is_dir():
            continue
        for f in folder.iterdir():
            if f.is_symlink() or not f.is_file() or not re.fullmatch(r"event_\d{14}\.mp4", f.name):
                continue
            try:
                if f.stat().st_mtime < limit:
                    f.unlink()
                    removed += 1
            except OSError:
                pass
    return removed


async def list_clips(session: ClientSession, base: str, folder: str) -> list[dict[str, str]]:
    """Clips eines Kamera-Ordners. Wirft ValueError (Ordnername) oder ClientError/TimeoutError."""
    if not valid_folder(folder):
        raise ValueError("Ungültiger Ordnername")
    async with session.get(f"{base}/{folder}/events/", timeout=ClientTimeout(total=10)) as resp:
        if resp.status == 404:
            return []
        resp.raise_for_status()
        return parse_autoindex(await resp.text())


class ClipView(HomeAssistantView):
    """Streamt Clips vom nginx durch (Range-fähig); Zugriff nur angemeldet/signiert."""

    url = "/api/kamera_zentrale/clip/{folder}/{filename}"
    name = "api:kamera_zentrale:clip"
    requires_auth = True

    async def get(self, request: web.Request, folder: str, filename: str) -> web.StreamResponse:
        if not valid_folder(folder) or not valid_filename(filename):
            return web.Response(status=400)
        hass: HomeAssistant = request.app["hass"]
        source = request.query.get("source", "ftp")
        if source == "verbund":
            return await self._local(hass, folder, filename)
        if source != "ftp":
            return web.Response(status=400)
        headers = {"Range": request.headers["Range"]} if "Range" in request.headers else {}
        session = async_get_clientsession(hass)
        try:
            # ponytail: latest.mp4 liegt (Annahme) direkt im Kameraordner, Events unter events/
            sub = "" if filename == "latest.mp4" else "events/"
            upstream = await session.get(f"{base_url(hass)}/{folder}/{sub}{filename}", headers=headers)
        except (ClientError, TimeoutError):
            return web.Response(status=502)
        async with upstream:
            if upstream.status not in (200, 206):
                return web.Response(status=upstream.status if upstream.status == 404 else 502)
            resp = web.StreamResponse(status=upstream.status)
            resp.content_type = "video/mp4"
            resp.headers["Accept-Ranges"] = "bytes"
            for h in _PASS_HEADERS:
                if h in upstream.headers:
                    resp.headers[h] = upstream.headers[h]
            await resp.prepare(request)
            async for chunk in upstream.content.iter_chunked(64 * 1024):
                await resp.write(chunk)
            await resp.write_eof()
            return resp

    @staticmethod
    async def _local(hass: HomeAssistant, folder: str, filename: str) -> web.StreamResponse:
        """Lokaler Verbund-Clip; nur event_*.mp4 innerhalb des Medienordners (FileResponse kann Range)."""
        if filename == "latest.mp4":
            return web.Response(status=400)

        def resolve() -> Path | None:
            root = media_root().resolve()
            path = (root / folder / filename).resolve()
            return path if path.is_relative_to(root) and path.is_file() else None

        path = await hass.async_add_executor_job(resolve)
        if path is None:
            return web.Response(status=404)
        return web.FileResponse(path, headers={"Content-Type": "video/mp4"})
