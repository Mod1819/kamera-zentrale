"""Konstanten für die Kamera-Zentrale."""
from __future__ import annotations

from typing import Final

DOMAIN: Final = "kamera_zentrale"
NAME: Final = "Kamera-Zentrale"
REOLINK_DOMAIN: Final = "reolink"

CONF_CLIP_BASE_URL: Final = "clip_base_url"
DEFAULT_CLIP_BASE_URL: Final = "http://192.168.0.251:8080"

CONF_KEEP_DAYS: Final = "keep_days"
DEFAULT_KEEP_DAYS: Final = 7
CONF_CLIP_TIMEOUT_MIN: Final = "clip_timeout_min"
DEFAULT_CLIP_TIMEOUT_MIN: Final = 10
MEDIA_ROOT: Final = "/media/kamera_zentrale"  # Verbund-Aufnahmen: <MEDIA_ROOT>/<Kameraordner>/event_*.mp4

SIGNAL_MATRIX: Final = f"{DOMAIN}_matrix_updated"  # (camera_id, matrix) nach erfolgreichem detection/set
