# Bauauftrag v0.8.0 – Geräte ausblenden (Chime & Co.)

Arbeitsverzeichnis ~/kamera-zentrale. Tests: .venv/bin/python -m pytest (alle grün), node --check. version 0.8.0, README-Changelog.

## Problem
In echtem HA erscheint „Reolink Chime“ (Klingel-Gong, gehört zur Reolink-Integration, hat KEINE camera-Entität) als Kachel in der Übersicht.

## 1. Automatisch
- cameras/list: Feld `has_camera` (mind. eine nicht deaktivierte camera-Entität). Geräte ohne Kamera gelten automatisch als ausgeblendet
  (`hidden_reason: "no_camera"`).
- Clip-Auslöser (binary_sensor.py) nur für Geräte MIT Kamera anlegen. Bereits angelegte Clip-Auslöser von Geräten ohne Kamera beim Setup
  aus der Entity-Registry entfernen (nur eigene Einträge, unique_id-Schema `kamera_zentrale_<device_id>_clip_trigger`).
- detection/record/links: Geräte ohne Kamera nicht als Kamera vorschlagen.

## 2. Manuell
- HA-Store `kamera_zentrale.settings` (version 1): `{"hidden": [device_id, …]}`.
- WebSocket `kamera_zentrale/settings/get` und `kamera_zentrale/settings/set_hidden {camera_id, hidden: bool}` (Admin).
- cameras/list liefert `hidden: bool` + `hidden_reason: "user"|"no_camera"|null`.
## Panel
- Übersicht zeigt nur nicht ausgeblendete Kameras. Unten dezente Zeile „Ausgeblendet (n) anzeigen“ (aufklappbar) mit kleinen Zeilen
  (Name, Grund „kein Kamerabild“ bzw. „von dir ausgeblendet“) und Knopf „Einblenden“ (nur bei Grund user).
- Detailansicht einer Kamera: im Reiter „System“ (bzw. Kopfbereich, ⋯-Menü) Schalter „In Übersicht anzeigen“ (Admin).
- Verbund-Vorschläge/Mehrfachauswahl Kameras: ausgeblendete (user) weiter wählbar, no_camera nicht.

## Tests
has_camera/hidden/hidden_reason in cameras/list, settings set/get + Admin-Pflicht + Persistenz, kein Clip-Auslöser für Gerät ohne Kamera,
Aufräumen eines vorhandenen Clip-Auslösers ohne Kamera, Panel-JS node --check (+ reine Filterfunktion testen, falls vorhanden).
Kein Commit, kein Push. Kurze Zusammenfassung.
