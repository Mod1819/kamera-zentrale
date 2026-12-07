"""WebSocket-API (Lesen; Schreiben nur bei detection/set, Rest über HA-Dienste).

  kamera_zentrale/cameras/list
  kamera_zentrale/clips/list {camera_id}  (FTP-Clips + lokale Verbund-Clips, Feld source: ftp|verbund; types/primary = Auslöser aus der Recorder-History)
  kamera_zentrale/clips/all {include_hidden?}  (Clips aller Kameras, neueste zuerst, max. 300; Fehler je Kamera in errors)
  kamera_zentrale/detection/get {camera_id}
  kamera_zentrale/detection/set {camera_id, action, type, enable}  (nur Admin; schreibt an die Kamera)
  kamera_zentrale/settings/get
  kamera_zentrale/settings/set_hidden {camera_id, hidden}  (nur Admin; Gerät in der Übersicht ausblenden)
  kamera_zentrale/links/list
  kamera_zentrale/links/save {rule}  /links/delete {rule_id}  /links/test {rule_id}  (nur Admin)
"""
from __future__ import annotations

import asyncio
import logging

import voluptuous as vol
from aiohttp import ClientError
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from . import cameras, clips, detection, events, links
from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)


@callback
def async_register(hass: HomeAssistant) -> None:
    websocket_api.async_register_command(hass, ws_cameras_list)
    websocket_api.async_register_command(hass, ws_clips_list)
    websocket_api.async_register_command(hass, ws_clips_all)
    websocket_api.async_register_command(hass, ws_detection_get)
    websocket_api.async_register_command(hass, ws_detection_set)
    websocket_api.async_register_command(hass, ws_settings_get)
    websocket_api.async_register_command(hass, ws_settings_set_hidden)
    for cmd in (ws_links_list, ws_links_save, ws_links_delete, ws_links_test):
        websocket_api.async_register_command(hass, cmd)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/cameras/list"})
@callback
def ws_cameras_list(hass, connection, msg):
    st = hass.data.get(DOMAIN, {}).get("settings")
    connection.send_result(msg["id"], {"cameras": cameras.async_collect(hass, st.hidden if st else frozenset())})


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/settings/get"})
@callback
def ws_settings_get(hass, connection, msg):
    if st := hass.data.get(DOMAIN, {}).get("settings"):
        connection.send_result(msg["id"], st.async_get())
    else:
        connection.send_error(msg["id"], "not_loaded", "Kamera-Zentrale nicht geladen")


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/settings/set_hidden", vol.Required("camera_id"): str, vol.Required("hidden"): bool,
})
@websocket_api.async_response
async def ws_settings_set_hidden(hass, connection, msg):
    if not (st := hass.data.get(DOMAIN, {}).get("settings")):
        connection.send_error(msg["id"], "not_loaded", "Kamera-Zentrale nicht geladen")
        return
    if dr.async_get(hass).async_get(msg["camera_id"]) is None:
        connection.send_error(msg["id"], "not_found", "Kamera unbekannt")
        return
    await st.async_set_hidden(msg["camera_id"], msg["hidden"])
    connection.send_result(msg["id"], st.async_get())


MAX_ALL = 300


async def _camera_clips(hass, folder: str, device_id: str) -> list[dict]:
    """Merge FTP- und Verbund-Clips einer Kamera inkl. types/primary; wirft ClientError/TimeoutError (FTP nicht erreichbar)."""
    found = await clips.list_clips(async_get_clientsession(hass), clips.base_url(hass), folder)
    local = await hass.async_add_executor_job(clips.list_local, clips.media_root(), folder)
    merged = [{**c, "source": "ftp"} for c in found] + [{**c, "source": "verbund"} for c in local]
    await events.async_annotate(hass, device_id, merged)
    return merged


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/clips/all", vol.Optional("include_hidden", default=False): bool})
@websocket_api.async_response
async def ws_clips_all(hass, connection, msg):
    st = hass.data.get(DOMAIN, {}).get("settings")
    cams = [c for c in cameras.async_collect(hass, st.hidden if st else frozenset())
            if c["has_camera"] and (msg["include_hidden"] or not c["hidden"])]
    folders = {c["id"]: clips.folder_name(c["name"]) for c in cams}

    async def one(cam):
        folder = folders[cam["id"]]
        if not clips.valid_folder(folder):
            return []
        return await _camera_clips(hass, folder, cam["id"])

    results = await asyncio.gather(*(one(c) for c in cams), return_exceptions=True)
    merged, errors = [], []
    for cam, res in zip(cams, results):
        if isinstance(res, BaseException):
            errors.append({"camera_id": cam["id"], "message": str(res) or type(res).__name__})
            continue
        merged += [{"camera_id": cam["id"], "camera_name": cam["name"], "folder": folders[cam["id"]], **c} for c in res]
    merged.sort(key=lambda c: (c["time"], c["filename"]), reverse=True)
    connection.send_result(msg["id"], {"clips": merged[:MAX_ALL], "errors": errors})


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/clips/list", vol.Required("camera_id"): str})
@websocket_api.async_response
async def ws_clips_list(hass, connection, msg):
    dev = dr.async_get(hass).async_get(msg["camera_id"])
    if dev is None:
        connection.send_error(msg["id"], "not_found", "Kamera unbekannt")
        return
    folder = clips.folder_name(dev.name_by_user or dev.name)
    try:
        found = await clips.list_clips(async_get_clientsession(hass), clips.base_url(hass), folder)
    except ValueError:
        connection.send_result(msg["id"], {"folder": folder, "clips": []})
        return
    except (ClientError, TimeoutError) as err:
        connection.send_error(msg["id"], "unavailable", f"Clip-Ablage nicht erreichbar: {err}")
        return
    local = await hass.async_add_executor_job(clips.list_local, clips.media_root(), folder)
    merged = [{**c, "source": "ftp"} for c in found] + [{**c, "source": "verbund"} for c in local]
    merged.sort(key=lambda c: (c["time"], c["filename"]), reverse=True)
    merged = merged[:clips.MAX_CLIPS]
    await events.async_annotate(hass, dev.id, merged)
    connection.send_result(msg["id"], {"folder": folder, "clips": merged})


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/detection/get", vol.Required("camera_id"): str})
@websocket_api.async_response
async def ws_detection_get(hass, connection, msg):
    try:
        connection.send_result(msg["id"], await detection.async_get(hass, msg["camera_id"]))
    except detection.DetectionError as err:
        connection.send_error(msg["id"], err.code, err.message)


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/detection/set",
    vol.Required("camera_id"): str,
    vol.Required("action"): vol.In([*detection.ACTIONS, "tracking"]),
    vol.Required("detect_type"): vol.In(detection.TYPES),
    vol.Required("enable"): bool,
})
@websocket_api.async_response
async def ws_detection_set(hass, connection, msg):
    try:
        res = await detection.async_set(hass, msg["camera_id"], msg["action"], msg["detect_type"], msg["enable"])
    except detection.DetectionError as err:
        connection.send_error(msg["id"], err.code, err.message)
        return
    connection.send_result(msg["id"], res)


def _manager(hass, connection, msg):
    mgr = hass.data.get(DOMAIN, {}).get("links")
    if mgr is None:
        connection.send_error(msg["id"], "not_loaded", "Kamera-Zentrale nicht geladen")
    return mgr


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/links/list"})
@callback
def ws_links_list(hass, connection, msg):
    if mgr := _manager(hass, connection, msg):
        connection.send_result(msg["id"], {"rules": mgr.async_list()})


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): f"{DOMAIN}/links/save",
    vol.Required("rule"): links.validate_rule,
})
@websocket_api.async_response
async def ws_links_save(hass, connection, msg):
    if not (mgr := _manager(hass, connection, msg)):
        return
    try:
        rule = await mgr.async_save(msg["rule"])
    except links.LinkError as err:
        connection.send_error(msg["id"], err.code, err.message)
        return
    connection.send_result(msg["id"], {"rule": rule})


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/links/delete", vol.Required("rule_id"): str})
@websocket_api.async_response
async def ws_links_delete(hass, connection, msg):
    if not (mgr := _manager(hass, connection, msg)):
        return
    try:
        await mgr.async_delete(msg["rule_id"])
    except links.LinkError as err:
        connection.send_error(msg["id"], err.code, err.message)
        return
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/links/test", vol.Required("rule_id"): str})
@callback
def ws_links_test(hass, connection, msg):
    if not (mgr := _manager(hass, connection, msg)):
        return
    try:
        mgr.async_test(msg["rule_id"])
    except links.LinkError as err:
        connection.send_error(msg["id"], err.code, err.message)
        return
    connection.send_result(msg["id"])
