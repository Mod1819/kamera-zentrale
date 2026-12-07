"""Verbund-Aufnahme (kind record), lokale Verbund-Clips, ClipView lokal, Aufräumen."""
import os
import re
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
import voluptuous as vol
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_mock_service

from custom_components.kamera_zentrale import clips, const
from custom_components.kamera_zentrale.const import DOMAIN
from custom_components.kamera_zentrale.links import LinkError, LinkManager, pick_stream, validate_rule

from .test_init import _setup
from .test_links import set_state, tick

DAY = "event_20261102080000.mp4"


@pytest.fixture(autouse=True)
def media(tmp_path, monkeypatch):
    monkeypatch.setattr(const, "MEDIA_ROOT", str(tmp_path / "media"))
    return tmp_path / "media"


@pytest.fixture
async def cams(hass):
    rl = MockConfigEntry(domain="reolink", data={})
    rl.add_to_hass(hass)
    dreg, ereg = dr.async_get(hass), er.async_get(hass)
    out = {}
    for i, name in enumerate(("Garten", "Gartenhaus", "Hof")):
        d = dreg.async_get_or_create(config_entry_id=rl.entry_id, identifiers={("reolink", str(i))}, name=name)
        ereg.async_get_or_create("camera", "reolink", f"{i}s", device_id=d.id, config_entry=rl, translation_key="sub_lens_0",
                                 suggested_object_id=f"{name.lower()}_sub")
        ereg.async_get_or_create("camera", "reolink", f"{i}m", device_id=d.id, config_entry=rl, translation_key="main_lens_0",
                                 suggested_object_id=f"{name.lower()}_main")
        trig = ereg.async_get_or_create("binary_sensor", DOMAIN, f"kamera_zentrale_{d.id}_clip_trigger",
                                        suggested_object_id=f"{name.lower()}_clip_ausloser")
        hass.states.async_set(trig.entity_id, "off")
        out[name] = SimpleNamespace(id=d.id, trig=trig.entity_id, main=f"camera.{name.lower()}_main")
    await hass.async_block_till_done()
    return out


def rec(cams, *names, **kw):
    return {"kind": "record", "name": "Rec", "cameras": [cams[n].id for n in names], **kw}


@pytest.fixture
async def mgr(hass, cams):
    m = LinkManager(hass)
    await m.async_load()
    yield m
    m.async_unload()


async def test_trigger_records_other_camera_only(hass, mgr, cams, media):
    calls = async_mock_service(hass, "camera", "record")
    r = validate_rule(rec(cams, "Garten", "Gartenhaus", duration_seconds=30, lookback_seconds=3))
    await mgr.async_save(r)
    await set_state(hass, cams["Garten"].trig, "on")
    assert len(calls) == 1
    d = calls[0].data
    assert d["entity_id"] == "camera.gartenhaus_main" and d["duration"] == 30 and d["lookback"] == 3
    assert re.fullmatch(rf"{re.escape(str(media))}/Gartenhaus/event_\d{{14}}\.mp4", d["filename"])
    assert (media / "Gartenhaus").is_dir()
    st = mgr.async_list()[0]
    assert st["last_trigger"] and st["last_error"] is None


async def test_all_others_record_and_defaults(hass, mgr, cams):
    calls = async_mock_service(hass, "camera", "record")
    r = validate_rule(rec(cams, "Garten", "Gartenhaus", "Hof"))
    assert (r["duration_seconds"], r["lookback_seconds"]) == (40, 0)
    await mgr.async_save(r)
    await set_state(hass, cams["Hof"].trig, "on")
    assert sorted(c.data["entity_id"] for c in calls) == ["camera.garten_main", "camera.gartenhaus_main"]


async def test_skip_while_recording_then_again(hass, mgr, cams):
    calls = async_mock_service(hass, "camera", "record")
    await mgr.async_save(validate_rule(rec(cams, "Garten", "Gartenhaus", duration_seconds=20)))
    t = cams["Garten"].trig
    await set_state(hass, t, "on")
    await set_state(hass, t, "off")
    await set_state(hass, t, "on")
    assert len(calls) == 1  # Gartenhaus nimmt schon auf
    await tick(hass, 26)
    await set_state(hass, t, "off")
    await set_state(hass, t, "on")
    assert len(calls) == 2


async def test_disabled_and_non_edge_ignored(hass, mgr, cams):
    calls = async_mock_service(hass, "camera", "record")
    await mgr.async_save(validate_rule(rec(cams, "Garten", "Gartenhaus", enabled=False)))
    await set_state(hass, cams["Garten"].trig, "on")
    assert not calls
    await mgr.async_save(validate_rule(rec(cams, "Garten", "Gartenhaus")))
    hass.states.async_set(cams["Hof"].trig, "on")  # Kamera nicht in der Regel
    hass.states.async_set(cams["Garten"].trig, "unavailable")
    await hass.async_block_till_done()
    hass.states.async_set(cams["Garten"].trig, "on")  # unavailable -> on ist kein Auslöser
    await hass.async_block_till_done()
    assert not calls


async def test_error_shown_and_busy_released(hass, mgr, cams):
    async def boom(call):
        raise HomeAssistantError("Pfad nicht erlaubt")

    hass.services.async_register("camera", "record", boom)
    await mgr.async_save(validate_rule(rec(cams, "Garten", "Gartenhaus")))
    t = cams["Garten"].trig
    await set_state(hass, t, "on")
    assert "Pfad nicht erlaubt" in mgr.async_list()[0]["last_error"]
    calls = async_mock_service(hass, "camera", "record")
    await set_state(hass, t, "off")
    await set_state(hass, t, "on")  # nach Fehler nicht blockiert
    assert len(calls) == 1 and mgr.async_list()[0]["last_error"] is None


def test_pick_stream():
    def e(eid, key, dom="camera", dis=None):
        return SimpleNamespace(entity_id=eid, translation_key=key, domain=dom, disabled_by=dis)

    assert pick_stream([e("camera.b", "sub_lens_0"), e("camera.a", "main_lens_0")]) == "camera.a"
    assert pick_stream([e("camera.a", "main_lens_0", dis="user"), e("camera.b", "sub_lens_0")]) == "camera.b"
    assert pick_stream([e("camera.z", "x"), e("camera.y", None), e("switch.s", None, "switch")]) == "camera.y"
    assert pick_stream([e("switch.s", None, "switch")]) is None


async def test_validation(hass, mgr, cams):
    for bad in (dict(cameras=["a"]), dict(duration_seconds=9), dict(duration_seconds=301),
                dict(lookback_seconds=11), dict(lookback_seconds=-1), dict(foo=1)):
        with pytest.raises(vol.Invalid):
            validate_rule({**rec(cams, "Garten", "Gartenhaus"), **bad})
    with pytest.raises(LinkError):
        await mgr.async_save(validate_rule({**rec(cams, "Garten"), "cameras": [cams["Garten"].id, "nix"]}))
    with pytest.raises(LinkError):
        await mgr.async_save(validate_rule({**rec(cams, "Garten"), "cameras": [cams["Garten"].id] * 2}))
    with pytest.raises(LinkError):
        saved = await mgr.async_save(validate_rule(rec(cams, "Garten", "Gartenhaus")))
        mgr.async_test(saved["id"])


# ---------- Clips ----------

def _touch(path, mtime=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"0123456789")
    if mtime:
        os.utime(path, (mtime, mtime))


def test_list_local(media):
    _touch(media / "Garten" / DAY)
    _touch(media / "Garten" / "event_20261101100000.mp4")
    _touch(media / "Garten" / "fremd.mp4")
    assert clips.list_local(media, "Garten") == [
        {"filename": DAY, "time": "2026-11-02T08:00:00", "thumb": False},
        {"filename": "event_20261101100000.mp4", "time": "2026-11-01T10:00:00", "thumb": False}]
    assert clips.list_local(media, "Nix") == [] and clips.list_local(media, "../x") == []


async def test_clips_list_both_sources(hass, hass_ws_client, media):
    await _setup(hass)
    rl = MockConfigEntry(domain="reolink", data={})
    rl.add_to_hass(hass)
    d = dr.async_get(hass).async_get_or_create(config_entry_id=rl.entry_id, identifiers={("reolink", "1")}, name="Garten")
    _touch(media / "Garten" / DAY)
    _touch(media / "Garten" / "event_20261103090000.mp4")
    ftp = [{"filename": DAY, "time": "2026-11-02T08:00:00"}, {"filename": "event_20261101100000.mp4", "time": "2026-11-01T10:00:00"}]
    ws = await hass_ws_client(hass)
    with patch("custom_components.kamera_zentrale.clips.list_clips", AsyncMock(return_value=ftp)):
        await ws.send_json({"id": 1, "type": f"{DOMAIN}/clips/list", "camera_id": d.id})
        res = (await ws.receive_json())["result"]["clips"]
    assert [(c["filename"], c["source"]) for c in res] == [
        ("event_20261103090000.mp4", "verbund"), (DAY, "ftp"), (DAY, "verbund"), ("event_20261101100000.mp4", "ftp")]


async def test_view_local_file_range_and_protection(hass, hass_client, media, tmp_path):
    await _setup(hass)
    _touch(media / "Garten" / DAY)
    (tmp_path / "out").mkdir()
    _touch(tmp_path / "out" / DAY)
    (media / "Link").symlink_to(tmp_path / "out")
    c = await hass_client()
    url = f"/api/{DOMAIN}/clip/Garten/{DAY}?source=verbund"
    r = await c.get(url)
    assert r.status == 200 and await r.read() == b"0123456789" and r.headers["Content-Type"] == "video/mp4"
    r = await c.get(url, headers={"Range": "bytes=3-4"})
    assert r.status == 206 and await r.read() == b"34" and r.headers["Content-Range"] == "bytes 3-4/10"
    assert (await c.get(f"/api/{DOMAIN}/clip/Garten/event_20261102080001.mp4?source=verbund")).status == 404
    assert (await c.get(f"/api/{DOMAIN}/clip/Garten/latest.mp4?source=verbund")).status == 400
    assert (await c.get(f"/api/{DOMAIN}/clip/Garten/evil.mp4?source=verbund")).status == 400
    assert (await c.get(f"/api/{DOMAIN}/clip/..%2F/{DAY}?source=verbund")).status in (400, 404)
    assert (await c.get(f"/api/{DOMAIN}/clip/%2E%2E/{DAY}?source=verbund")).status in (400, 404)
    assert (await c.get(f"/api/{DOMAIN}/clip/Link/{DAY}?source=verbund")).status == 404  # Symlink aus dem Medienordner heraus
    assert (await c.get(f"/api/{DOMAIN}/clip/Garten/{DAY}?source=x")).status == 400


def test_cleanup_keep_days(media):
    now = time.time()
    _touch(media / "Garten" / DAY, now - 8 * 86400)
    _touch(media / "Garten" / "event_20261102080100.mp4", now - 6 * 86400)
    _touch(media / "Hof" / "event_20261102080200.mp4", now - 30 * 86400)
    _touch(media / "Hof" / "notiz.txt", now - 30 * 86400)
    assert clips.cleanup(media, 7, now) == 2
    assert not (media / "Garten" / DAY).exists() and (media / "Garten" / "event_20261102080100.mp4").exists()
    assert (media / "Hof" / "notiz.txt").exists()
    assert clips.cleanup(media / "fehlt", 7) == 0


async def test_setup_cleans_with_option(hass, media):
    _touch(media / "Garten" / DAY, time.time() - 3 * 86400)
    entry = MockConfigEntry(domain=DOMAIN, data={const.CONF_CLIP_BASE_URL: "http://x"}, options={const.CONF_KEEP_DAYS: 2})
    entry.add_to_hass(hass)
    hass.config.components.add("frontend")
    with patch("homeassistant.components.panel_custom.async_register_panel", new=AsyncMock()):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
    assert not (media / "Garten" / DAY).exists()


# ---------- v0.9.0: Vorschaubilder + Alle Aufnahmen ----------

def test_parse_autoindex_thumb():
    html = ('<a href="event_20261102080000.mp4"></a><a href="event_20261102080000.jpg"></a>'
            '<a href="event_20261101100000.mp4"></a><a href="event_20261103000000.jpg"></a>')
    assert clips.parse_autoindex(html) == [
        {"filename": "event_20261102080000.mp4", "time": "2026-11-02T08:00:00", "thumb": True},
        {"filename": "event_20261101100000.mp4", "time": "2026-11-01T10:00:00", "thumb": False}]


def test_list_local_thumb_and_cleanup_jpg(media):
    _touch(media / "Garten" / DAY)
    _touch(media / "Garten" / DAY.replace(".mp4", ".jpg"))
    _touch(media / "Garten" / "event_20261101100000.mp4")
    assert [c["thumb"] for c in clips.list_local(media, "Garten")] == [True, False]
    old = time.time() - 30 * 86400
    for n in (DAY, DAY.replace(".mp4", ".jpg")):
        os.utime(media / "Garten" / n, (old, old))
    clips.cleanup(media, 7)
    assert not (media / "Garten" / DAY.replace(".mp4", ".jpg")).exists()


async def test_view_jpg(hass, hass_client, media):
    await _setup(hass)
    jpg = DAY.replace(".mp4", ".jpg")
    _touch(media / "Garten" / jpg)
    c = await hass_client()
    r = await c.get(f"/api/{DOMAIN}/clip/Garten/{jpg}?source=verbund")
    assert r.status == 200 and r.headers["Content-Type"] == "image/jpeg" and r.headers["Cache-Control"] == "max-age=86400"
    assert (await c.get(f"/api/{DOMAIN}/clip/Garten/event_1.jpg?source=verbund")).status == 400
    assert (await c.get(f"/api/{DOMAIN}/clip/Garten/event_20261102080001.jpg?source=verbund")).status == 404
    assert clips.valid_filename(jpg) and not clips.valid_filename("../" + jpg)


async def test_clips_all(hass, hass_ws_client, cams, media):
    await _setup(hass)
    _touch(media / "Hof" / "event_20261104090000.mp4")
    ftp = {"Garten": [{"filename": DAY, "time": "2026-11-02T08:00:00", "thumb": True}],
           "Gartenhaus": [{"filename": "event_20261103000000.mp4", "time": "2026-11-03T00:00:00", "thumb": False}]}

    async def fake(_s, _b, folder):
        if folder == "Hof":
            raise TimeoutError("weg")
        return ftp[folder]

    ws = await hass_ws_client(hass)
    with patch("custom_components.kamera_zentrale.clips.list_clips", side_effect=fake):
        await ws.send_json({"id": 1, "type": f"{DOMAIN}/clips/all"})
        res = (await ws.receive_json())["result"]
        assert [c["camera_name"] for c in res["clips"]] == ["Gartenhaus", "Garten"]
        assert res["clips"][1] == {"camera_id": cams["Garten"].id, "camera_name": "Garten", "folder": "Garten", "filename": DAY,
                                   "time": "2026-11-02T08:00:00", "thumb": True, "source": "ftp",
                                   "types": [], "primary": None}  # Recorder im Test nicht geladen
        assert res["errors"] == [{"camera_id": cams["Hof"].id, "message": "weg"}]
        # Hof ausblenden -> kein Fehler mehr; mit include_hidden wieder dabei
        await hass.data[DOMAIN]["settings"].async_set_hidden(cams["Hof"].id, True)
        await ws.send_json({"id": 2, "type": f"{DOMAIN}/clips/all"})
        assert (await ws.receive_json())["result"]["errors"] == []
        await ws.send_json({"id": 3, "type": f"{DOMAIN}/clips/all", "include_hidden": True})
        assert len((await ws.receive_json())["result"]["errors"]) == 1


async def test_clips_all_max_300(hass, hass_ws_client, cams, media):
    await _setup(hass)
    many = [{"filename": f"event_20261101{i // 60:02d}{i % 60:02d}00.mp4", "time": f"2026-11-01T{i // 60:02d}:{i % 60:02d}:00", "thumb": False}
            for i in range(200)]
    ws = await hass_ws_client(hass)
    with patch("custom_components.kamera_zentrale.clips.list_clips", AsyncMock(return_value=many)):
        await ws.send_json({"id": 1, "type": f"{DOMAIN}/clips/all"})
        assert len((await ws.receive_json())["result"]["clips"]) == 300


async def test_make_thumb_ffmpeg_mocked(hass, media):
    mp4 = media / "Garten" / DAY
    _touch(mp4)
    calls = []

    class Proc:
        returncode = 0

        async def wait(self):
            mp4.with_suffix(".jpg").write_bytes(b"jpg")

    async def fake_exec(*cmd, **kw):
        calls.append(cmd)
        return Proc()

    with patch.dict("sys.modules", {"homeassistant.components.ffmpeg": SimpleNamespace(
            get_ffmpeg_manager=lambda _h: SimpleNamespace(binary="ffmpeg"))}), \
            patch("asyncio.create_subprocess_exec", fake_exec):
        assert await clips.make_thumb(hass, mp4)
    assert calls[0][0] == "ffmpeg" and "-ss" in calls[0] and "scale=480:-2" in calls[0] and calls[0][-1] == str(mp4.with_suffix(".jpg"))
    assert len(calls) == 1


async def test_make_thumb_fallback_without_seek(hass, media):
    mp4 = media / "Garten" / DAY
    _touch(mp4)
    calls = []

    class Proc:
        def __init__(self, ok):
            self.returncode = 0 if ok else 1

        async def wait(self):
            if self.returncode == 0:
                mp4.with_suffix(".jpg").write_bytes(b"jpg")

    async def fake_exec(*cmd, **kw):
        calls.append(cmd)
        return Proc(len(calls) == 2)

    with patch.dict("sys.modules", {"homeassistant.components.ffmpeg": SimpleNamespace(
            get_ffmpeg_manager=lambda _h: SimpleNamespace(binary="ffmpeg"))}), \
            patch("asyncio.create_subprocess_exec", fake_exec):
        assert await clips.make_thumb(hass, mp4)
    assert "-ss" in calls[0] and "-ss" not in calls[1]


async def test_record_schedules_thumb(hass, mgr, cams, media):
    async_mock_service(hass, "camera", "record")
    await mgr.async_save(validate_rule(rec(cams, "Garten", "Gartenhaus", duration_seconds=20)))
    with patch("custom_components.kamera_zentrale.clips.make_thumb", AsyncMock()) as mt:
        await set_state(hass, cams["Garten"].trig, "on")
        await tick(hass, 24)
        assert mt.call_count == 0
        await tick(hass, 27)
    assert mt.call_count == 1 and mt.call_args.args[1].parent.name == "Gartenhaus"
