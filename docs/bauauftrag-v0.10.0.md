# Bauauftrag v0.10.0 – Zoom & Verschieben im Player und im Live-Bild

Arbeitsverzeichnis ~/kamera-zentrale. Nur Panel-JS (+ Tests). Design beibehalten. version 0.10.0, README-Changelog.

## Problem
Im Player-Overlay (Clip-Wiedergabe) zoomt Pinch auf dem iPhone (HA Companion App, WKWebView) die ganze Seite; verschieben geht nicht.

## Lösung: eigene Zoom-/Pan-Ebene
- Video (und Live-Bild: ha-camera-stream bzw. Standbild-img) in Container `.zoom-wrap` (overflow:hidden, touch-action:none) mit
  innerem `.zoom-inner` (transform: translate(x,y) scale(s), transform-origin 0 0, will-change: transform).
- Pointer Events (pointerdown/move/up/cancel, setPointerCapture):
  - 2 Pointer: Pinch-Zoom um den Mittelpunkt der Finger (Fokuspunkt bleibt unter den Fingern), gleichzeitiges Verschieben.
  - 1 Pointer bei s>1: Verschieben. Bei s==1: kein Verschieben (normales Antippen bleibt möglich).
  - Doppeltippen (< 300 ms, < 20 px): s==1 → 2.5 am Tipppunkt, sonst → 1.
  - Mausrad (Desktop): Zoom um Mauszeiger, Faktor pro Schritt ~1.15, preventDefault nur wenn über dem Video.
  - Grenzen: 1 ≤ s ≤ 6; Verschiebung so begrenzen, dass keine leeren Ränder entstehen (clamp).
  - Animation nur bei Doppeltippen/Reset (transition 200ms), sonst direkt.
- Bedienelemente des Videos: Native `controls` kollidieren mit Gesten. Daher eigene schlanke Steuerleiste unter dem Bild
  (außerhalb der Zoom-Ebene): Play/Pause, Zeitleiste (range), aktuelle Zeit/Dauer, Stumm, Geschwindigkeit (1×/2×),
  Vollbild (requestFullscreen bzw. webkitEnterFullscreen als Fallback), Knopf „1×“ (Zoom zurück, nur sichtbar bei s>1), Download (Link auf signierte URL).
  Antippen des Videos bei s==1 = Play/Pause.
- Zoom-Anzeige oben rechts kleine Pille „2,5×“ (blendet nach 1,5 s aus).
- Overlay: Seiten-Scroll/Zoom verhindern solange Overlay offen (body/overlay overscroll-behavior: contain; touch-action none auf Wrap;
  `gesturestart`/`gesturechange` preventDefault für iOS Safari/WKWebView).
- Live-Reiter: gleiche Zoom-Ebene um das Live-Bild (unabhängig vom PTZ-Steuerkreuz; Hinweis: digitaler Zoom, PTZ-Zoom bleibt eigenständig).
  Zoom beim Objektiv-/Kamerawechsel zurücksetzen.
- Reine Funktionen für Rechnung exportieren/testbar machen: `zoomAt(state, factor, px, py, w, h)`, `clampPan(state, w, h)` → node-Tests
  (Fokuspunkt bleibt stabil, Grenzen, Reset).

## Tests
node --check; node-Tests für zoomAt/clampPan; Python-Tests weiterhin grün. Kein Commit, kein Push. Kurze Zusammenfassung.
