# Bauauftrag v0.9.0 – Vorschaubilder + „Alle Aufnahmen“ mit Kamera-Filter

Arbeitsverzeichnis ~/kamera-zentrale. Design (Apple-Stil) beibehalten. Tests: .venv/bin/python -m pytest (alle grün), node --check.
version 0.9.0, README-Changelog.

## Vorschaubilder
- FTP-Speicher liefert jetzt zu jedem Clip `event_<ts>.jpg` im selben Ordner `<Kamera>/events/` (nginx-autoindex, 480 px, ~25 KB).
  Einzelne Clips können ohne Bild sein.
- clips.py: parse_autoindex erkennt auch `event_<14 Ziffern>.jpg`; jeder Clip bekommt `thumb: true|false`.
- Verbund-Clips (lokal /media/kamera_zentrale/<Ordner>/): nach Ende von camera.record (duration + 5 s) per HA-ffmpeg
  (`homeassistant.components.ffmpeg.get_ffmpeg_manager(hass).binary`, Subprozess im Executor/asyncio) `event_<ts>.jpg` erzeugen
  (-ss 2, scale=480:-2, -q:v 5; Fallback erstes Bild). list_local liefert ebenfalls `thumb`. Aufräumen löscht auch die jpg.
- ClipView: Dateinamen-Regex erweitert um `^event_\d{14}\.jpg$` (Content-Type image/jpeg, Cache-Control: max-age=86400),
  sonst unverändert (Traversal-Schutz, source=verbund).
- Panel: Vorschaubild über signierte URL (auth/sign_path) – Bilder gesammelt signieren (ein callWS pro Bild ist ok, aber parallel,
  begrenzt auf sichtbare Einträge / max 60, lazy `loading="lazy"`). Platzhalter (Kamera-Icon auf grauer Fläche) wenn kein thumb.

## „Alle Aufnahmen“
- Neuer WebSocket `kamera_zentrale/clips/all` → alle Kameras (has_camera, nicht ausgeblendet ODER Parameter include_hidden),
  parallel abgefragt; Ergebnis `{clips:[{camera_id, camera_name, folder, filename, time, source, thumb}], errors:[{camera_id, message}]}`,
  neueste zuerst, max 300. Fehler einer Kamera bricht nicht alles ab.
- Panel: In der Übersicht oben neben „Verbund“ Knopf „Aufnahmen“ (mdi:filmstrip-box-multiple) → eigene Seite:
  - Filter-Chips: „Alle“ + je Kamera (Name, farbiger Punkt pro Kamera, Mehrfachauswahl, Auswahl in localStorage merken),
    zusätzlich Chip „Nur Verbund“ optional.
  - Sortierung „Neueste/Älteste zuerst“ wie in der Kamera-Liste (gleicher localStorage-Schlüssel).
  - Liste gruppiert nach Tag (Heute/Gestern/Datum), Zeile: Vorschaubild 16:9 (~120 px breit, abgerundet), Uhrzeit groß,
    Kamera-Name als farbige Pille, Badge „Verbund“ falls source=verbund. Mobil: Raster mit 2 Spalten großen Vorschaubildern optional – Zeilenlayout reicht.
  - Tippen spielt im bestehenden Player-Overlay (richtige Kamera/Ordner/source).
- Reiter „Aufnahmen“ einer einzelnen Kamera bekommt ebenfalls Vorschaubilder.

## Tests
parse_autoindex mit jpg (thumb true/false), list_local thumb, ClipView jpg (Content-Type, Validierung), clips/all (Aggregation, Sortierung,
Fehler einer Kamera, hidden), Verbund-Thumbnail-Erzeugung (ffmpeg-Aufruf gemockt). Kein Commit, kein Push. Kurze Zusammenfassung.
