# Bauauftrag v0.9.1 – Zoomen + Verschieben im Player (und Live-Bild)

Arbeitsverzeichnis ~/kamera-zentrale. Nur Panel-JS (+ JS-Tests). version 0.9.1, README-Changelog. node --check, pytest grün.

## Problem
iPhone (HA Companion-App, WKWebView): Im Player-Overlay zoomt Pinch die ganze Seite, Verschieben geht nicht.
Nativer iOS-Vollbildplayer kann kein Zoom/Pan.

## Lösung: eigener Zoom/Pan-Container
- `<video>` (Player-Overlay) und das Live-Bild (img bzw. ha-camera-stream) in einen Container `.zoomwrap` (overflow:hidden, touch-action:none);
  Inhalt per CSS `transform: translate(x,y) scale(s)` (transform-origin 0 0), will-change: transform.
- Pointer Events (pointerdown/move/up/cancel, setPointerCapture), mehrere Pointer verfolgen:
  - 2 Finger: Pinch-Zoom um den Mittelpunkt, Skala 1–5; gleichzeitig Verschieben mit dem Mittelpunkt.
  - 1 Finger/Maus bei s>1: Verschieben. Bei s==1 kein Eingriff (Tippen/Scrollen wie bisher; auf dem Video Tippen weiter für Play/Pause).
  - Doppeltippen (<300 ms, <25 px): s==1 → 2,5× um Tipp-Punkt, sonst zurück auf 1×.
  - Mausrad (Desktop): Zoom um Cursor (ctrlKey/Trackpad-Pinch inkl.).
  - Begrenzung: Inhalt darf nicht über die Ränder hinausgezogen werden (clamp), bei s=1 immer x=y=0.
- Native Video-Controls stören Gesten: bei s>1 `controls` ausblenden und eigene kleine Leiste zeigen (Play/Pause, Zeitleiste/Scrubber,
  aktuelle Zeit), bei s==1 native controls wie bisher. Knopf „1×“ (Pille oben links) sichtbar wenn s>1.
- iOS: `playsinline` behalten, Seitenzoom verhindern innerhalb des Overlays (touch-action:none auf .zoomwrap, preventDefault für
  gesturestart/gesturechange/gestureend auf dem Overlay).
- Zustand pro Player-Öffnung zurücksetzen; Live-Bild: Zoom bleibt bei Bild-Refresh erhalten (Transform nicht beim Neuladen verlieren –
  das Live-Bild wird alle 2 s ersetzt: nur src tauschen, nicht Element neu erzeugen, bzw. Transform nach Render wieder anwenden).
- Kein Neu-Rendern des Overlays durch hass-Updates während der Geste.
- Reine Funktionen (testbar mit node): `clampPan(x,y,s,w,h)`, `zoomAt(state,{cx,cy},newScale)`, `pinchStep(prev,curr)`.

## Tests
node-Tests für die reinen Funktionen (Grenzen, Zoom um Punkt hält Punkt fest, Pinch). Kein Commit, kein Push. Kurze Zusammenfassung.
