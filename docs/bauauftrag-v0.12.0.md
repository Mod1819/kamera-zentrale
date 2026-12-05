# Bauauftrag v0.12.0 – Push-Link: sofort Live-Bild, Clip folgt

Arbeitsverzeichnis ~/kamera-zentrale. Design beibehalten. Tests: .venv/bin/python -m pytest (alle grün), node --check.
version 0.12.0, README-Changelog + README-Abschnitt Push (neuer Parameter live=1, Beispiel-Aktion).

## Ist
Push-Link `/kameras?camera=<id>&at=<YYYYMMDDHHMMSS>`: pickClip → state "wait" zeigt Overlay „Clip wird verarbeitet … dauert meist 1–3 Minuten“
mit Spinner und pollt alle 5 s, spielt dann automatisch ab.

## Soll
### Warten = Live
- Bei state "wait" statt Spinner-Overlay die Detailansicht der Kamera im Reiter „Live“ öffnen (gleiches Live-Bild inkl. Objektiv-Umschalter,
  digitalem Zoom, PTZ-Steuerung wie im Live-Reiter).
- Darüber eine schmale Statusleiste (Glas-Optik, oben über dem Live-Bild): roter pulsierender Punkt + „Aufnahme läuft · Bewegung 14:34 · Clip folgt“
  und rechts „✕“ (Warten beenden, bleibt im Live).
- Polling der Clip-Liste im Hintergrund wie bisher (5 s, Frist 6 min, pausiert bei hidden).
- Clip gefunden → Statusleiste wird grün: „Aufnahme fertig“ + Knopf „Ansehen“ (öffnet Player-Overlay mit dem Clip). KEIN automatischer Wechsel
  aus dem Live-Bild. Dezente Haptik navigator.vibrate?.(15).
- Frist abgelaufen ohne Clip → Statusleiste: „Kein Clip zu dieser Bewegung“ (Text wie bisher sinngemäß), Live bleibt.
- state "play" (Clip schon da) → wie bisher direkt Player.
- `history.replaceState` erst nach Ende des Wartens (wie bisher sinngemäß).
### Direkt-Live
- URL-Parameter `live=1` (mit camera, ohne at): öffnet direkt Detailansicht Reiter „Live“ der Kamera, ohne Statusleiste.
### Live-Stream-Start beschleunigen
- Beim Öffnen per Push-Link sofort das Standbild (camera_proxy) als Platzhalter zeigen, bis ha-camera-stream läuft (kein schwarzer Kasten).

## Tests
node-Tests für Zustandslogik (reine Funktion `pushViewState(clips, at, now, deadline)` → "live_wait"|"play"|"ready"|"none"), URL-Parsing live=1.
Kein Commit, kein Push. Kurze Zusammenfassung.
