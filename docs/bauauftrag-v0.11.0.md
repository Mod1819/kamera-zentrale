# Bauauftrag v0.11.0 – Player neu (wie iOS-Fotos/YouTube), flüssiges Spulen

Arbeitsverzeichnis ~/kamera-zentrale. Nur Panel-JS (+ Tests). Zoom/Pan aus v0.10.0 beibehalten. version 0.11.0, README-Changelog.

## Rückmeldung Nutzer (iPhone, HA-App, Screenshot geprüft)
Player-Overlay: Bild oben, darunter eine Leiste mit winzigem Play/Pause-Icon (Emoji ⏯), kurzer Zeitleiste, Emoji-Icons (🔊, ⬇️),
Dateiname darunter. „Zu klein, hakelig, Spulen geht nicht, Wischen schlecht.“ Wunsch: großer Play/Pause-Knopf mittig, schöner.

## Neues Layout (Vollbild-Overlay, dunkel, Safe-Areas)
- Oben: Kopfzeile mit Kameraname + Datum/Uhrzeit des Clips (z. B. „Gartenhaus · Heute 14:34“) und Schließen-Knopf (44 px), kein Dateiname mehr
  (Dateiname klein im ⋯-Menü/Info oder weglassen).
- Mitte: Video volle Breite, vertikal zentriert.
- Über dem Video zentriert (Overlay-Steuerung, blendet bei Wiedergabe nach 2,5 s aus, Tippen ins Bild blendet ein/aus):
  - großer runder Play/Pause-Knopf (72 px, halbtransparent dunkel + Blur, weißes SVG-Icon),
  - links/rechts davon „10 s zurück“ / „10 s vor“ (52 px, SVG mit „10“).
- Unten (immer sichtbar, über dem Home-Indicator): eigene Zeitleiste über volle Breite:
  - dicke Touch-Zone (44 px hoch), sichtbare Spur 4 px → beim Ziehen 8 px, großer Knopf (20 px) erscheint beim Ziehen,
  - Pointer-Events mit setPointerCapture: während des Ziehens Zeit-Vorschau-Blase über dem Finger (mm:ss), Video wird gedrosselt
    nachgeführt (requestAnimationFrame, fastSeek wenn verfügbar, sonst currentTime max. alle 80 ms), beim Loslassen exakt setzen und
    vorherigen Wiedergabezustand fortsetzen; Tippen auf die Spur springt dorthin.
  - Gepufferter Bereich heller hinterlegt.
  - Zeiten links „0:04“, rechts „-1:07“ (Restzeit), tabellarische Ziffern.
- Untere Aktionsreihe (kleine SVG-Icon-Knöpfe, 44 px Touch): Stumm, Geschwindigkeit (1×/1,5×/2×, Zustand merken), Zoom-Reset „1×“ (nur bei Zoom),
  Download, Vollbild. Nur SVG-Icons (inline, currentColor), KEINE Emojis.
- Gesten: Doppeltippen = Zoom (v0.10, bleibt). Wischen nach unten bei Zoom 1× schließt den Player (mit Nachzieh-Animation, Schwelle 120 px).
  Wischen links/rechts bei 1× = nächster/vorheriger Clip der aktuellen Liste (Schwelle 80 px, Animation), Pfeil-Hinweise kurz einblenden.
- Tastatur (Desktop): Leertaste Play/Pause, ←/→ 10 s, Esc schließen, F Vollbild.
- Stumm/Geschwindigkeit in localStorage merken (try/catch) und beim Neuaufbau übernehmen (Fix aus v0.10).
- Ladeanzeige (Spinner mittig) bis `canplay`; Fehler → Meldung im Player statt leerem Bild.
- Player bei offenem Overlay nicht bei jedem Panel-Render neu aufbauen (Video-Element erhalten; nur Teile aktualisieren), damit Wiedergabe nicht ruckelt.
- Gilt für Kamera-Reiter „Aufnahmen“ und Seite „Alle Aufnahmen“ (Nachbar-Clips = aktuelle gefilterte Liste).

## Tests
node --check; reine Funktionen testen: formatTime/remaining, seek-Berechnung aus Pointer-x (Grenzen), Wischrichtung/Schwellen,
Nachbar-Clip-Ermittlung. Python-Tests weiter grün. Kein Commit, kein Push. Kurze Zusammenfassung.
