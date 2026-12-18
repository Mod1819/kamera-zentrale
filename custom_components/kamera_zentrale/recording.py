"""Aufnahme-Wächter: kommen nach einem Clip-Auslöser auch Clips auf dem FTP an?"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import Any

from aiohttp import ClientError
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.util import dt as dt_util

from . import clips
from .const import CONF_CLIP_TIMEOUT_MIN, DEFAULT_CLIP_TIMEOUT_MIN, DOMAIN

_LOGGER = logging.getLogger(__name__)

CHECK_INTERVAL = timedelta(minutes=2)
GRACE = timedelta(minutes=5)  # Clip darf bis 5 Min. vor dem (letzten) Auslöser beginnen – lange Aufnahmen decken Folge-Auslöser ab
NO_CLIP = "kein_clip"
NO_SERVER = "clip_server_nicht_erreichbar"


def signal(device_id: str) -> str:
    return f"{DOMAIN}_recording_{device_id}"


def clip_problem(
    last_trigger: datetime | None, last_clip: datetime | None, now: datetime, timeout: timedelta, server_ok: bool
) -> str | None:
    """Grund des Problems oder None. Ohne Auslöser (z. B. nach HA-Start) wird nichts bewertet."""
    if last_trigger is None:
        return None
    if not server_ok:
        return NO_SERVER
    if now - last_trigger <= timeout:
        return None
    if last_clip is not None and last_clip >= last_trigger - GRACE:
        return None
    return NO_CLIP


def clip_timeout(hass: HomeAssistant) -> timedelta:
    entries = hass.config_entries.async_entries(DOMAIN)
    return timedelta(minutes=entries[0].options.get(CONF_CLIP_TIMEOUT_MIN, DEFAULT_CLIP_TIMEOUT_MIN) if entries else DEFAULT_CLIP_TIMEOUT_MIN)


def get_watch(hass: HomeAssistant, device: dr.DeviceEntry) -> Watch:
    watches = hass.data.setdefault(DOMAIN, {}).setdefault("watch", {})
    if device.id not in watches:
        watches[device.id] = Watch(hass, device)
    return watches[device.id]


class Watch:
    """Zustand je Kamera; Entitäten lesen hier und hören auf `signal(device_id)`."""

    def __init__(self, hass: HomeAssistant, device: dr.DeviceEntry) -> None:
        self.hass = hass
        self.device_id = device.id
        self.folder = clips.folder_name(device.name_by_user or device.name)
        self.last_trigger: datetime | None = None
        self.last_clip: datetime | None = None
        self.last_file: str | None = None
        self.clips_today = 0
        self.server_ok = True
        self.reason: str | None = None
        self.since: datetime | None = None

    @callback
    def trigger_on(self) -> None:
        self.last_trigger = dt_util.now()

    async def async_refresh(self, _now=None) -> None:
        try:
            found = await clips.list_clips(async_get_clientsession(self.hass), clips.base_url(self.hass), self.folder)
            self.server_ok = True
        except (ClientError, TimeoutError, ValueError) as err:
            _LOGGER.debug("Clip-Liste %s nicht erreichbar: %s", self.folder, err)
            self.server_ok = False
            found = None
        now = dt_util.now()
        if found is not None:
            tz = dt_util.get_default_time_zone()
            self.clips_today = sum(1 for c in found if c["time"][:10] == now.date().isoformat())
            self.last_clip = self.last_file = None
            if found:  # neueste zuerst
                self.last_clip = datetime.fromisoformat(found[0]["time"]).replace(tzinfo=tz)
                self.last_file = found[0]["filename"]
        reason = clip_problem(self.last_trigger, self.last_clip, now, clip_timeout(self.hass), self.server_ok)
        if reason and not self.reason:
            self.since = now
        elif not reason:
            self.since = None
        self.reason = reason
        async_dispatcher_send(self.hass, signal(self.device_id))

    @property
    def attrs(self) -> dict[str, Any]:
        iso = lambda d: d.isoformat() if d else None  # noqa: E731
        return {"reason": self.reason, "since": iso(self.since), "last_trigger": iso(self.last_trigger), "last_clip": iso(self.last_clip)}
