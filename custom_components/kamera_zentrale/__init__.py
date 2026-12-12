"""Kamera-Zentrale – Panel für die Reolink-Kameras aus Home Assistant."""
from __future__ import annotations

from datetime import timedelta

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.typing import ConfigType

from . import clips, links, panel, settings, websocket
from .const import DOMAIN

PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """WebSocket-Befehle und Clip-View einmalig registrieren."""
    websocket.async_register(hass)
    hass.http.register_view(clips.ClipView())
    return True


async def _async_reload(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Optionen geändert -> neu laden."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    entry.async_on_unload(entry.add_update_listener(_async_reload))
    await panel.async_register_panel(hass)
    st = settings.Settings(hass)
    await st.async_load()
    hass.data.setdefault(DOMAIN, {})["settings"] = st
    mgr = links.LinkManager(hass)
    await mgr.async_load()
    hass.data.setdefault(DOMAIN, {})["links"] = mgr

    async def _cleanup(_now=None) -> None:
        await hass.async_add_executor_job(clips.cleanup, clips.media_root(), clips.keep_days(hass))

    await _cleanup()
    entry.async_on_unload(async_track_time_interval(hass, _cleanup, timedelta(days=1)))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    panel.async_remove_panel(hass)
    ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    hass.data.get(DOMAIN, {}).pop("settings", None)
    if mgr := hass.data.get(DOMAIN, {}).pop("links", None):
        mgr.async_unload()
    return ok
