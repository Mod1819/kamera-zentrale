# Bauauftrag v0.13.0 – Erkennungs-Symbole je Clip + Filter

Arbeitsverzeichnis ~/kamera-zentrale. Design beibehalten. Tests: .venv/bin/python -m pytest (alle grün), node --check. version 0.13.0, README-Changelog.

## Ziel
Wie in der Reolink-App: Jeder Clip zeigt, WAS ihn ausgelöst hat (Person, Fahrzeug, Tier, Klingeln, nur Bewegung). Filter, um uninteressante Clips auszublenden.

## Backend
- Für jede Kamera die Reolink-Erkennungssensoren ermitteln (Mapping existiert in binary_sensor.py `source_map`; ergänzen:
  visitor/Besucher → "visitor" (translation_key visitor), Bewegung ohne translation_key/device_class motion → "md").
- Neues Modul `events.py`: `async_detect_types(hass, device_id, ranges)` – holt per Recorder-History
  (`homeassistant.components.recorder.history.state_changes_during_period` bzw. `get_significant_states`, im Recorder-Executor:
  `get_instance(hass).async_add_executor_job`) die „on“-Zeitpunkte aller Quellsensoren im Gesamtzeitraum EINER Abfrage und ordnet
  sie den Clips zu. Clip-Fenster: [start − 10 s, nächster Clip-Start bzw. start + 180 s, max. 600 s]. Ergebnis je Clip:
  `types`: sortierte Liste aus ["visitor","people","vehicle","dog_cat","md"], `primary`: wichtigster Typ (Reihenfolge wie Liste).
- Recorder nicht geladen/Fehler → types = [] (kein Abbruch).
- clips/list und clips/all liefern `types` und `primary` je Clip (Verbund-Clips: Typen der eigenen Kamera im Fenster).
- Performance: eine History-Abfrage pro Kamera und Aufruf; Ergebnis 60 s cachen (Schlüssel device+Zeitraum).

## Panel
- In jeder Clip-Zeile (Kamera-Reiter „Aufnahmen“ und Seite „Alle Aufnahmen“) rechts neben der Uhrzeit kleine Symbole (ha-icon, 18 px):
  Person mdi:account (Akzent-Farbe), Fahrzeug mdi:car, Tier mdi:paw, Klingel mdi:doorbell (orange), nur Bewegung mdi:motion-sensor (grau, 50 % Deckkraft).
  Zeilen mit primary in {visitor, people} leicht hervorheben (dünner Akzent-Balken links); Zeilen „nur Bewegung“ Text grau.
- Filterleiste (Chips, Mehrfachauswahl, localStorage `kz_type_filter`): „Personen“, „Fahrzeuge“, „Tiere“, „Klingeln“, „Nur Bewegung“.
  Standard: alle an außer „Nur Bewegung“?  → NEIN, Standard alle an; zusätzlich Schalter „Nur Bewegung ausblenden“ (Standard AUS, gemerkt).
  Clips ohne types (z. B. ältere als Recorder-Aufbewahrung) gelten als „unbekannt“ und werden immer angezeigt (Symbol mdi:help-circle-outline grau).
- Player-Kopfzeile: Symbole des Clips neben Kamera/Uhrzeit.
- Wischen zum nächsten/vorherigen Clip respektiert die aktiven Filter.

## Tests
events.py: Zuordnung von Zeitpunkten zu Clip-Fenstern (Grenzen, Überlappung, primary-Reihenfolge, leere History, Recorder-Fehler),
Mapping visitor/md; clips/list liefert types (History gemockt). node: Filterfunktion `filterByTypes(clips, filter, hideMotionOnly)`.
Kein Commit, kein Push. Kurze Zusammenfassung.
