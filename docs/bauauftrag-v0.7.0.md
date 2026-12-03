# Bauauftrag v0.7.0 – Verbund-Aufnahme + Fix Gerätezuordnung Clip-Auslöser

Arbeitsverzeichnis ~/kamera-zentrale. Tests: .venv/bin/python -m pytest (alle grün), node --check. version 0.7.0, README-Changelog.

## 1. Fix: Clip-Auslöser hängt am falschen Gerät
Ist-Zustand in echtem HA: Die Sensoren landeten am Gerät „Kamera-Zentrale“ (eigenes Service-Gerät) und hießen
`binary_sensor.kamera_zentrale_clip_ausloser`, `_2` (manuell umbenannt in garten_/gartenhaus_clip_ausloser – diese IDs müssen bleiben!).
Ursache finden (DeviceInfo nur mit identifiers? Konflikt mit einem Service-Gerät der Integration? via_device? Reihenfolge?) und so beheben,
dass der Sensor am Reolink-Kameragerät hängt (device_id des Reolink-Geräts) und neue Kameras automatisch `binary_sensor.<kamera>_clip_ausloser` bekommen.
Falls has_entity_name dann den Gerätenamen nutzt: gut. Zusätzlich `_attr_suggested_object_id` bzw. entity_id-Vorgabe `binary_sensor.<slug(gerätename)>_clip_ausloser`.
Bestehende Einträge (unique_id `kamera_zentrale_<device_id>_clip_trigger`) dürfen ihre entity_id nicht ändern; Migration nur der device_id-Zuordnung
(entity_registry.async_update_entity(device_id=…)) beim Setup.
Test: Sensor hängt am Reolink-Gerät, entity_id-Bildung für neue Kamera, bestehende entity_id bleibt.

## 2. Verbund-Aufnahme (neuer Regeltyp `kind: "record"` im Links-Store)
Hintergrund: TrackMix WiFi kann keine manuell gestartete Aufnahme (API: not supported). Stattdessen zeichnet HA den Stream selbst auf.
Regel: `{id, kind:"record", name, enabled, cameras:[device_id, …] (≥2), duration_seconds (10–300, Std 40), lookback_seconds (0–10, Std 0)}`
- Wenn der Clip-Auslöser (binary_sensor der Kamera-Zentrale) einer Kamera X der Regel auf „on“ geht: für jede ANDERE Kamera Y der Regel
  `camera.record` auf Ys Stream-Entität (bevorzugt main_lens_0 wenn aktiviert, sonst sub_lens_0, sonst erste camera-Entität) mit
  `filename = /media/kamera_zentrale/<Ordner Y>/event_<YYYYMMDDHHMMSS lokale Zeit>.mp4`, `duration`, `lookback`.
  Ordner Y = Gerätename wie bei clips.py. Verzeichnis vorher anlegen (executor). Läuft für Y schon eine Verbund-Aufnahme → überspringen.
- Fehler (z. B. Pfad nicht erlaubt) loggen + im Regelstatus `last_error` zeigen.
- Aufräumen: einmal täglich Dateien in /media/kamera_zentrale/*/ älter als `keep_days` (Option im Options-Flow, Std 7) löschen.
## Clips
- clips/list liefert FTP-Clips + lokale Verbund-Clips der Kamera (gleiches Namensschema), Feld `source: "ftp"|"verbund"`, gemeinsam sortiert.
- ClipView: neuer Pfad `/api/kamera_zentrale/clip/{folder}/{filename}?source=verbund` liefert lokale Datei (FileResponse, Range-fähig),
  strikte Validierung wie bisher (kein Traversal), nur innerhalb /media/kamera_zentrale.
- pickClip (Push-Link) berücksichtigt nur FTP-Clips der eigenen Kamera (unverändert), Verbund-Clips nur in der Liste.
## Panel
- Aufnahmen-Liste: Verbund-Clips mit kleinem Badge „Verbund“ (mdi:link-variant).
- Verbund-Seite: „+ Neu“ bietet zusätzlich „Aufnahme-Verbund (Kameras nehmen gemeinsam auf)“: Kameras (Mehrfachauswahl der Reolink-Kameras), Dauer, Vorlauf.
  Schnellvorschlag, wenn ≥2 Kameras und noch keine record-Regel: „Alle Kameras nehmen gemeinsam auf“ (alle Kameras, 40 s).
  Karte zeigt „Aufnahme-Verbund: Garten ⇄ Gartenhaus“, letzte Auslösung, ggf. last_error.

## Tests
record-Regel: Auslöser X → camera.record auf Y (nicht auf X), Dateiname/Ordner, Überspringen bei laufender Aufnahme, Stream-Auswahl,
clips/list mit beiden Quellen + source-Feld, ClipView lokale Datei inkl. Range + Traversal-Schutz, Aufräumen nach keep_days, Validierung.
Kein Commit, kein Push. Kurze Zusammenfassung.
