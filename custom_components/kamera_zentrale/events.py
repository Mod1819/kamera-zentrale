"""Auslöser-Typen je Clip: Reolink-Erkennungssensoren aus der Recorder-History den Clip-Fenstern zuordnen."""
from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .binary_sensor import source_map
from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)

TYPE_ORDER = ("visitor", "people", "vehicle", "dog_cat", "md")  # zugleich Wichtigkeit (primary = erster Treffer)
LEAD = timedelta(seconds=10)
DEFAULT_LEN = timedelta(seconds=180)
MAX_LEN = timedelta(seconds=600)
CACHE_TTL = 60.0
_CACHE = "events_cache"


def clip_start(iso: str) -> datetime | None:
    """Clip-Zeit (lokale ISO-Zeit aus dem Dateinamen) -> aware datetime."""
    try:
        return datetime.fromisoformat(iso).replace(tzinfo=dt_util.DEFAULT_TIME_ZONE)
    except ValueError:
        return None


def assign_types(starts: list[datetime], on_times: dict[str, list[datetime]]) -> list[dict[str, Any]]:
    """Je Clipstart {types, primary}. Fenster [start-10s, min(nächster Start | start+180s, start+600s)); Ende exklusiv."""
    distinct = sorted(set(starts))
    windows: dict[datetime, tuple[datetime, datetime]] = {}
    for i, s in enumerate(distinct):
        end = distinct[i + 1] if i + 1 < len(distinct) else s + DEFAULT_LEN
        windows[s] = (s - LEAD, min(end, s + MAX_LEN))
    out = []
    for s in starts:
        lo, hi = windows[s]
        types = [t for t in TYPE_ORDER if any(lo <= x < hi for x in on_times.get(t, ()))]
        out.append({"types": types, "primary": types[0] if types else None})
    return out


def _fetch(hass: HomeAssistant, sources: dict[str, str], lo: datetime, hi: datetime) -> dict[str, list[datetime]]:
    """Blockierend (Recorder-Executor): „on“-Zeitpunkte je Typ."""
    from homeassistant.components.recorder.history import get_significant_states

    states = get_significant_states(hass, lo, hi, list(sources), include_start_time_state=False,
                                    significant_changes_only=False, no_attributes=True)
    res: dict[str, list[datetime]] = {}
    for eid, lst in states.items():
        res.setdefault(sources[eid], []).extend(s.last_changed for s in lst if s.state == "on")
    return res


async def async_detect_types(hass: HomeAssistant, device_id: str, ranges: list[datetime]) -> list[dict[str, Any]]:
    """Typen je Clipstart in `ranges` (aware). Eine History-Abfrage je Aufruf, 60 s gecacht; bei Fehler types=[]."""
    empty = [{"types": [], "primary": None} for _ in ranges]
    if not ranges:
        return empty
    try:
        from homeassistant.components.recorder import get_instance

        sources = source_map(er.async_entries_for_device(er.async_get(hass), device_id))
        if not sources:
            return empty
        lo, hi = min(ranges) - LEAD, max(ranges) + MAX_LEN
        cache = hass.data.setdefault(DOMAIN, {}).setdefault(_CACHE, {})
        key = (device_id, lo, hi)
        hit = cache.get(key)
        if hit and time.monotonic() - hit[0] < CACHE_TTL:
            on_times = hit[1]
        else:
            on_times = await get_instance(hass).async_add_executor_job(_fetch, hass, sources, lo, hi)
            for k in [k for k, v in cache.items() if time.monotonic() - v[0] >= CACHE_TTL]:
                del cache[k]
            cache[key] = (time.monotonic(), on_times)
        return assign_types(ranges, on_times)
    except Exception as err:  # Recorder fehlt/Abfragefehler: Clips ohne Typ
        _LOGGER.debug("Typ-Erkennung nicht möglich: %s", err)
        return empty


async def async_annotate(hass: HomeAssistant, device_id: str, clips: list[dict[str, Any]]) -> None:
    """Fügt jedem Clip (Feld time) `types` und `primary` hinzu (in place)."""
    pairs = [(c, clip_start(c["time"])) for c in clips]
    pairs = [(c, s) for c, s in pairs if s is not None]
    for (c, _), r in zip(pairs, await async_detect_types(hass, device_id, [s for _, s in pairs])):
        c.update(r)
