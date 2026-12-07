"""events: Zuordnung History -> Clip-Fenster, Quellen-Mapping, clips/list mit types."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.kamera_zentrale import binary_sensor as bs
from custom_components.kamera_zentrale import events
from custom_components.kamera_zentrale.const import DOMAIN

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=timezone.utc)


def at(s):
    return T0 + timedelta(seconds=s)


def types(starts, on):
    return [r["types"] for r in events.assign_types(starts, on)]


def test_window_boundaries():
    on = {"people": [at(-10)]}                       # Fensterstart inklusiv
    assert types([at(0)], on) == [["people"]]
    assert types([at(0)], {"people": [at(-11)]}) == [[]]
    assert types([at(0)], {"people": [at(179)]}) == [["people"]]
    assert types([at(0)], {"people": [at(180)]}) == [[]]   # Ende exklusiv (kein Folgeclip: +180 s)


def test_window_ends_at_next_clip_and_caps_600():
    on = {"vehicle": [at(100)]}
    assert types([at(0), at(60)], on) == [[], ["vehicle"]]  # Ereignis nach nächstem Start gehört dem nächsten Clip
    assert types([at(0), at(3600)], {"md": [at(599)]})[0] == ["md"]
    assert types([at(0), at(3600)], {"md": [at(600)]})[0] == []


def test_overlap_lead_belongs_to_both():
    on = {"people": [at(55)]}                         # 5 s vor Clip 2 -> auch in dessen Vorlauf
    assert types([at(0), at(60)], on) == [["people"], ["people"]]


def test_primary_order_and_sorted_types():
    on = {"md": [at(1)], "dog_cat": [at(1)], "visitor": [at(2)], "vehicle": [at(3)]}
    r = events.assign_types([at(0)], on)[0]
    assert r["types"] == ["visitor", "vehicle", "dog_cat", "md"] and r["primary"] == "visitor"
    assert events.assign_types([at(0)], {"md": [at(1)]})[0]["primary"] == "md"


def test_empty_and_duplicate_starts():
    assert events.assign_types([at(0)], {}) == [{"types": [], "primary": None}]
    assert types([at(0), at(0)], {"people": [at(5)]}) == [["people"], ["people"]]  # Verbund-Duplikat


def test_source_map_visitor():
    ents = [SimpleNamespace(platform="reolink", domain="binary_sensor", disabled_by=None, entity_id="binary_sensor.t_besucher",
                            translation_key="visitor", original_device_class=None, device_class=None),
            SimpleNamespace(platform="reolink", domain="binary_sensor", disabled_by=None, entity_id="binary_sensor.t_bewegung",
                            translation_key=None, original_device_class="motion", device_class=None)]
    assert bs.source_map(ents) == {"binary_sensor.t_besucher": "visitor", "binary_sensor.t_bewegung": "md"}


def test_clip_start_local():
    s = events.clip_start("2026-01-01T12:00:00")
    assert s is not None and s.tzinfo is not None and s.hour == 12
    assert events.clip_start("kaputt") is None


async def _cam(hass):
    rl = MockConfigEntry(domain="reolink", data={})
    rl.add_to_hass(hass)
    dev = dr.async_get(hass).async_get_or_create(config_entry_id=rl.entry_id, identifiers={("reolink", "1")}, name="Garten")
    er.async_get(hass).async_get_or_create("binary_sensor", "reolink", "p", device_id=dev.id, config_entry=rl,
                                           translation_key="person", suggested_object_id="garten_person")
    return dev


async def test_detect_with_mock_history_and_cache(hass):
    dev = await _cam(hass)
    calls = []

    def fake(h, sources, lo, hi):
        calls.append(sources)
        return {"people": [at(5)]}

    class Inst:
        async def async_add_executor_job(self, fn, *a):
            return fn(*a)

    with patch("homeassistant.components.recorder.get_instance", return_value=Inst()), patch.object(events, "_fetch", fake):
        r1 = await events.async_detect_types(hass, dev.id, [at(0), at(300)])
        r2 = await events.async_detect_types(hass, dev.id, [at(0), at(300)])
    assert [x["types"] for x in r1] == [["people"], []] and r1 == r2
    assert calls == [{"binary_sensor.garten_person": "people"}]  # zweiter Aufruf aus dem Cache


async def test_detect_recorder_error_gives_empty(hass):
    dev = await _cam(hass)
    r = await events.async_detect_types(hass, dev.id, [at(0)])  # Recorder nicht geladen
    assert r == [{"types": [], "primary": None}]
    with patch("homeassistant.components.recorder.get_instance", side_effect=RuntimeError("x")):
        assert await events.async_detect_types(hass, dev.id, [at(0)]) == [{"types": [], "primary": None}]


async def test_ws_clips_list_has_types(hass, hass_ws_client):
    dev = await _cam(hass)
    entry = MockConfigEntry(domain=DOMAIN, data={})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    found = [{"filename": "event_20260101120000.mp4", "time": "2026-01-01T12:00:00", "thumb": False}]

    async def fake(h, device_id, ranges):
        return [{"types": ["people"], "primary": "people"} for _ in ranges]

    ws = await hass_ws_client(hass)
    with patch("custom_components.kamera_zentrale.clips.list_clips", return_value=found), \
            patch("custom_components.kamera_zentrale.clips.list_local", return_value=[]), \
            patch.object(events, "async_detect_types", fake):
        await ws.send_json({"id": 1, "type": f"{DOMAIN}/clips/list", "camera_id": dev.id})
        res = (await ws.receive_json())["result"]
    assert res["clips"][0]["types"] == ["people"] and res["clips"][0]["primary"] == "people"
