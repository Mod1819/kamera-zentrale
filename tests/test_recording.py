"""Aufnahme-Wächter: clip_problem-Grenzfälle + Entitäten mit gemockter Clip-Liste."""
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from aiohttp import ClientError
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from custom_components.kamera_zentrale import recording
from custom_components.kamera_zentrale.recording import NO_CLIP, NO_SERVER, clip_problem
from tests.test_binary_sensor import GET, _env, matrix

T = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)
TO = timedelta(minutes=10)
LIST = "custom_components.kamera_zentrale.clips.list_clips"


def test_clip_problem_edges():
    now = T + timedelta(minutes=10)
    assert clip_problem(None, None, now, TO, True) is None  # kein Auslöser seit Start
    assert clip_problem(None, None, now, TO, False) is None
    assert clip_problem(T, None, now, TO, True) is None  # genau Timeout: noch kein Problem
    assert clip_problem(T, None, now + timedelta(seconds=1), TO, True) == NO_CLIP
    late = now + timedelta(seconds=1)
    assert clip_problem(T, T - timedelta(minutes=5), late, TO, True) is None  # Grenze: Auslöser − 5 min
    assert clip_problem(T, T - timedelta(minutes=5, seconds=1), late, TO, True) == NO_CLIP
    assert clip_problem(T, T + timedelta(minutes=1), late, TO, True) is None
    assert clip_problem(T, T, T, TO, False) == NO_SERVER


def clip(ts):
    return {"filename": f"event_{ts}.mp4", "time": datetime.strptime(ts, "%Y%m%d%H%M%S").isoformat(), "thumb": False}


async def _tick(hass, freezer, minutes):
    freezer.tick(timedelta(minutes=minutes))
    async_fire_time_changed(hass)
    await hass.async_block_till_done()


async def test_entities_and_problem(hass, freezer):
    now = dt_util.now()
    stamp = now.strftime("%Y%m%d%H%M%S")
    listing = AsyncMock(return_value=[clip(stamp)])
    with patch(LIST, listing):
        dev, _, _ = await _env(hass, dict(people=True, vehicle=True, dog_cat=True, md=True))
        s = hass.states.get("sensor.garten_letzter_clip")
        assert s.attributes["device_class"] == "timestamp" and s.attributes["file"] == f"event_{stamp}.mp4"
        assert s.attributes["clips_today"] == 1 and s.state == now.replace(microsecond=0).astimezone(timezone.utc).isoformat()
        p = hass.states.get("binary_sensor.garten_aufnahme_problem")
        assert p.state == "off" and p.attributes["device_class"] == "problem"  # kein Auslöser seit Start

    # Auslöser, Clip bleibt aus -> nach > 10 min Problem
    listing = AsyncMock(return_value=[clip("20200101000000")])
    with patch(LIST, listing):
        hass.states.async_set("binary_sensor.garten_person", "on")
        await hass.async_block_till_done()
        hass.states.async_set("binary_sensor.garten_person", "off")
        await hass.async_block_till_done()
        assert hass.states.get("binary_sensor.garten_aufnahme_problem").state == "off"
        await _tick(hass, freezer, 12)
        p = hass.states.get("binary_sensor.garten_aufnahme_problem")
        assert p.state == "on" and p.attributes["reason"] == "kein_clip" and p.attributes["since"]
        assert p.attributes["last_trigger"] and p.attributes["last_clip"].startswith("2020-01-01")

    # Server weg -> anderer Grund
    with patch(LIST, AsyncMock(side_effect=ClientError("x"))):
        await _tick(hass, freezer, 2)
        assert hass.states.get("binary_sensor.garten_aufnahme_problem").attributes["reason"] == "clip_server_nicht_erreichbar"

    # Clip kommt an -> off
    with patch(LIST, AsyncMock(return_value=[clip((dt_util.now() + timedelta(minutes=1)).strftime("%Y%m%d%H%M%S"))])):
        await _tick(hass, freezer, 2)
        assert hass.states.get("binary_sensor.garten_aufnahme_problem").state == "off"


def test_timeout_default(hass):
    assert recording.clip_timeout(hass) == timedelta(minutes=10)
