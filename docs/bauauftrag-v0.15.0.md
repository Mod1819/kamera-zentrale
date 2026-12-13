# Bauauftrag v0.15.0 – Live-Aktualisierung der Aufnahmen

Arbeitsverzeichnis ~/kamera-zentrale. Design beibehalten (Apple-Stil). Tests: .venv/bin/python -m pytest + node-Tests grün, node --check. version 0.15.0, README-Changelog. Kein Commit/Push.

## Problem
Nach einer Erkennung sieht man in „Aufnahmen“ (Kamera-Reiter und „Alle Aufnahmen“) nichts, bis man Home Assistant komplett neu lädt.

## Panel (www/kamera-zentrale-panel.js)
1. **Platzhalter „Aufnahme läuft“**: Das Panel kennt über `hass.states` den Clip-Auslöser je Kamera (binary_sensor mit Attribut type/type_label;
   Zuordnung über cameras/list bzw. Entity-Registry/device_id – vorhandene Mechanik nutzen).
   Ist der Auslöser „on“ ODER ging er vor < 3 Min. auf on/off und es gibt noch keinen Clip mit Start ≥ (Auslösezeit − 60 s):
   oben in der Liste (Abschnitt HEUTE, sortierrichtungsabhängig an der „neuesten“ Position) eine Zeile mit kleinem Spinner,
   Uhrzeit der Auslösung, Typ-Symbol (wie v0.13) und Text „Aufnahme läuft …“ (Auslöser on) bzw. „Wird verarbeitet …“ (off, Clip fehlt).
   Nach 5 Min. ohne Clip: Text „Clip noch nicht da“ (grau), kein Spinner.
2. **Automatisches Nachladen**: Solange ein Platzhalter existiert, clips/list (bzw. clips/all) alle 10 s neu laden; sonst alle 60 s,
   aber nur wenn Seite sichtbar (document.visibilityState). Bei `visibilitychange` → sichtbar und bei Änderung eines Clip-Auslösers sofort laden.
   Neue Clips erscheinen ohne Springen der Scrollposition; neuer Clip bekommt kurz (2 s) eine dezente Hervorhebung.
3. **Aktualisieren-Knopf**: Rundes Icon (mdi:refresh) rechts neben dem Sortier-Umschalter; dreht sich während des Ladens. Zusätzlich
   Pull-to-Refresh auf Touch (Herunterziehen am Listenanfang > 70 px), sofern ohne Konflikt mit HA-Scrollen umsetzbar; sonst nur Knopf.
4. Logik als testbare reine Funktionen exportieren (wie bisher): `pendingClips(triggers, clips, now)` → Platzhalter-Liste,
   `refreshInterval(pending, visible)`.

## Tests
node-Tests für pendingClips (on, off ohne Clip, off mit Clip, >5 Min, mehrere Kameras) und refreshInterval.
Kurze Zusammenfassung am Ende.
