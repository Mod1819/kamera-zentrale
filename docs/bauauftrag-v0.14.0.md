# Bauauftrag v0.14.0 – Aufnahme-Wächter

Arbeitsverzeichnis ~/kamera-zentrale. Tests: .venv/bin/python -m pytest (alle grün). version 0.14.0, README-Changelog. Kein Commit/Push.

## Hintergrund
Es ist vorgekommen, dass Kameras erkannt haben (Clip-Auslöser an), aber keine Clips auf dem FTP ankamen (FTP-Speicher voll / Upload kaputt). Das soll auffallen.

## Neu je Kamera (nur Kameras mit Clip-Auslöser, also Reolink-Kameras mit Clips)
1. `sensor.<kamera>_letzter_clip` (device_class timestamp, gleiche Geräte-Zuordnung wie Clip-Auslöser, `_fix_device` wiederverwenden):
   Zeitpunkt des neuesten Event-Clips (aus derselben Autoindex-Liste wie clips/list, Startzeit aus Dateiname, lokale Zeit → aware).
   Aktualisierung alle 2 Minuten (async_track_time_interval) und sofort nach jedem Clip-Auslöser-„off“. Attribute: `file`, `clips_today`.
2. `binary_sensor.<kamera>_aufnahme_problem` (device_class problem, Name „Aufnahme-Problem“):
   on, wenn der Clip-Auslöser der Kamera vor mehr als 10 Minuten (konfigurierbar, Option `clip_timeout_min`, Default 10) auf „on“ ging
   und seit (Auslösezeit − 60 s) kein neuer Clip existiert. Prüfung alle 2 Minuten. off, sobald ein passender neuerer Clip da ist
   oder beim nächsten Auslöser mit erfolgreichem Clip. Ebenfalls on, wenn die Clip-Liste (HTTP-Autoindex) nicht erreichbar ist
   (Attribut `reason`: "kein_clip" | "clip_server_nicht_erreichbar"), Attribute `since`, `last_trigger`, `last_clip`.
   Start: nach HA-Neustart erst bewerten, wenn ein Auslöser nach dem Start kam (kein Fehlalarm beim Boot).

## Tests
Logik als reine Funktion `clip_problem(last_trigger, last_clip, now, timeout, server_ok)` mit Grenzfällen testen; Entitäten mit gemockter Clip-Liste.
Kurze Zusammenfassung am Ende.
