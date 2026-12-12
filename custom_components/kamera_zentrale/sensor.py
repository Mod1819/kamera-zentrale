"""Sensor „Letzter Clip“: Zeitpunkt des neuesten Event-Clips auf dem FTP."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_track_time_interval

from . import recording
from .binary_sensor import REFRESH_INTERVAL, fix_device, has_camera, object_id, source_map
from .const import DOMAIN, REOLINK_DOMAIN


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    known: set[str] = set()

    @callback
    def add_missing(_now=None) -> None:
        reolink = {e.entry_id for e in hass.config_entries.async_entries(REOLINK_DOMAIN)}
        new = []
        for dev in dr.async_get(hass).devices.values():
            if dev.id in known or not reolink.intersection(set(dev.config_entries)):
                continue
            entries = er.async_entries_for_device(er.async_get(hass), dev.id)
            if has_camera(entries) and source_map(entries):  # gleiche Auswahl wie der Clip-Auslöser
                known.add(dev.id)
                new.append(LastClip(dev))
        if new:
            async_add_entities(new)

    add_missing()
    entry.async_on_unload(async_track_time_interval(hass, add_missing, REFRESH_INTERVAL))


class LastClip(SensorEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_translation_key = "last_clip"
    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(self, device: dr.DeviceEntry) -> None:
        self._device = device
        self._attr_unique_id = f"{DOMAIN}_{device.id}_last_clip"
        self._attr_device_info = DeviceInfo(identifiers=set(device.identifiers))
        self.entity_id = f"sensor.{object_id(device, 'letzter_clip')}"

    async def async_added_to_hass(self) -> None:
        fix_device(self.hass, self.entity_id, self._device.id)
        self._watch = recording.get_watch(self.hass, self._device)
        self.async_on_remove(async_dispatcher_connect(self.hass, recording.signal(self._device.id), self.async_write_ha_state))

    @property
    def native_value(self) -> datetime | None:
        return self._watch.last_clip

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"file": self._watch.last_file, "clips_today": self._watch.clips_today}
