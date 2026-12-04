"""Einstellungen im HA-Store `kamera_zentrale.settings`: {"hidden": [device_id, …]} (manuell ausgeblendete Geräte)."""
from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

STORE_KEY = "kamera_zentrale.settings"
STORE_VERSION = 1


class Settings:
    def __init__(self, hass: HomeAssistant) -> None:
        self._store: Store = Store(hass, STORE_VERSION, STORE_KEY)
        self.hidden: set[str] = set()

    async def async_load(self) -> None:
        self.hidden = set((await self._store.async_load() or {}).get("hidden", []))

    async def async_set_hidden(self, camera_id: str, hidden: bool) -> None:
        (self.hidden.add if hidden else self.hidden.discard)(camera_id)
        await self._store.async_save({"hidden": sorted(self.hidden)})

    def async_get(self) -> dict:
        return {"hidden": sorted(self.hidden)}
