# Kamera-Zentrale

Home-Assistant-Integration (HACS) mit Seitenleisten-Panel **Kameras** (`mdi:cctv`).
Sie baut keine eigene Kameraverbindung auf, sondern nutzt die Entitäten der offiziellen
**Reolink-Integration**. Jede Reolink-Kamera in HA erscheint automatisch (Mehrkamera).

## Funktionen

### v0.15.2
- Aufnahme-Wächter: kein Fehlalarm mehr, wenn eine laufende lange Aufnahme spätere Auslöser abdeckt (Toleranz 5 Min.).


### v0.15.1
- Fix: Nach einem HA-Neustart erschien fälschlich ein Platzhalter „Clip noch nicht da“ ohne echte Erkennung.


### v0.15.0 (Live-Aktualisierung der Aufnahmen)
- Aufnahmen (Kamera-Reiter und „Alle Aufnahmen“) laden selbst nach, ohne HA neu zu laden: Platzhalter-Zeile in „Heute“ (Spinner, Auslösezeit, Typ-Symbol) – „Aufnahme läuft …“ solange der Clip-Auslöser an ist, „Wird verarbeitet …“ danach bis der Clip da ist, „Clip noch nicht da“ (grau, ohne Spinner), wenn der Auslöser seit > 5 min ohne Clip ist. Sie erscheint, wenn der Auslöser an ist oder vor < 3 min wechselte und kein Clip mit Start ≥ Auslösezeit − 60 s existiert.
- Nachladen alle 10 s mit Platzhalter, sonst alle 60 s (nur bei sichtbarer Seite); sofort bei Rückkehr in die Seite und bei Zustandswechsel eines Clip-Auslösers. Scrollposition bleibt, neue Clips leuchten 2 s auf.
- Runder Aktualisieren-Knopf neben dem Sortier-Umschalter (dreht beim Laden); Pull-to-Refresh per Touch am Listenanfang (> 70 px).
- Logik als reine Funktionen `pendingClips(triggers, clips, now)` und `refreshInterval(pending, visible)`.

### v0.14.0 (Aufnahme-Wächter)
- Je Reolink-Kamera mit Clip-Auslöser: `sensor.<kamera>_letzter_clip` (Zeitstempel des neuesten Event-Clips aus der FTP-Autoindex-Liste; Attribute `file`, `clips_today`) und `binary_sensor.<kamera>_aufnahme_problem` (device_class `problem`).
- Problem = AN, wenn der Clip-Auslöser vor mehr als `clip_timeout_min` Minuten (Option, Default 10) anging und seit (Auslösezeit − 60 s) kein neuer Clip existiert (`reason: kein_clip`) oder die Clip-Liste nicht erreichbar ist (`reason: clip_server_nicht_erreichbar`); Attribute `since`, `last_trigger`, `last_clip`. Nach HA-Neustart wird erst nach dem ersten Auslöser bewertet (kein Boot-Fehlalarm).
- Prüfung alle 2 Minuten und sofort nach jedem Clip-Auslöser „off“. Logik als reine Funktion `recording.clip_problem(...)`.

### v0.13.0 (Erkennungs-Symbole je Clip + Filter)
- Jeder Clip zeigt, was ihn ausgelöst hat: Person, Fahrzeug, Tier, Klingel oder nur Bewegung (neues Modul `events.py`: „on“-Zeitpunkte der Reolink-Erkennungssensoren aus der Recorder-History, Clip-Fenster [Start − 10 s, nächster Clip bzw. Start + 180 s, max. 600 s]; eine Abfrage je Kamera, 60 s Cache). `clips/list` und `clips/all` liefern `types` und `primary`. Ohne Recorder/Daten: `types = []` (Symbol „unbekannt“, Clip bleibt sichtbar).
- Panel: Symbole neben der Uhrzeit (Kamera-Reiter, „Alle Aufnahmen“, Player-Kopfzeile), Person/Klingel mit Akzent-Balken, „nur Bewegung“ grau. Filter-Chips (Mehrfachauswahl, `kz_type_filter`) + Schalter „Nur Bewegung ausblenden“ (`kz_hide_motion`); Wischen im Player respektiert die Filter.

### v0.12.3 (Live: Vollbild + Gesten)
- Live-Bild: Pille „LIVE“/„Standbild · 1/s“ oben links, Knopfleiste (1×, Vollbild) oben rechts mit 44-px-Touchzielen über Pille und Video – keine Überlappung mehr. Vollbild: `requestFullscreen` (webkit-Präfix) → iOS `webkitEnterFullscreen` → eigenes Overlay (Zoom/Pan funktionieren dort weiter, ✕ oder Esc schließt).
- Pinch-Zoom/Pan: transparente Gestenebene über Standbild und Stream (`ha-camera-stream`/`img` sind `pointer-events:none`); Pinch zoomt zum Fingermittelpunkt, Doppeltippen 2,5× am Tipppunkt, Ein-Finger-Pan bei Zoom > 1. Clip-Player unverändert.

### v0.12.2 (Player: Autoplay-Policy)
- Clip ohne Nutzergeste (Push-Link, `?clip=`, Warten): `play()` wird ausgewertet; bei `NotAllowedError` sofort stumm neu versuchen, dann Pille „Ton an“ oben rechts (hebt Stumm auf, ohne die gespeicherte Einstellung zu ändern). Scheitert auch das: Ladering aus, Steuerung sichtbar, großer Play-Knopf (Tippen startet mit Ton). Tippen im Panel startet wie bisher mit Ton.
- Video mit `playsinline`, `webkit-playsinline`, `preload=auto`. Ladering nur bei angeforderter Wiedergabe, nie endlos: nach 8 s ohne `canplay` „Video lädt langsam – Verbindung prüfen“ + „Erneut versuchen“ (neue signierte URL).

### v0.12.1 (Live-Ansicht robust)
- Live-Reiter (auch Push-Link-Wartemodus): sofort Standbild, Stream startet unsichtbar im Hintergrund und übernimmt erst, wenn das Video wirklich Bilder liefert (Polling alle 500 ms, Shadow-DOM rekursiv). Pille „LIVE“ (rot).
- Kein Bild nach 4 s → Standbild-Modus mit Aktualisierung jede Sekunde (vorladen, erst nach `onload` tauschen, kein Flackern), Pille „Standbild · 1/s“; der Stream wird weiter versucht und automatisch übernommen. Alle Timer stoppen beim Verlassen, Reiterwechsel und im Hintergrund. Zoom/Pan wirkt auf Standbild und Stream. Ersetzt den 10-s-Platzhalter.

### v0.12.0 (Push-Link: sofort Live-Bild, Clip folgt)
- Push-Link `/kameras?camera=<id>&at=<YYYYMMDDHHMMSS>`: ist der Clip noch nicht da, öffnet die Kamera im Reiter **Live** (Objektiv-Umschalter, digitaler Zoom, PTZ wie gewohnt) mit schmaler Glas-Statusleiste „Aufnahme läuft · Bewegung 14:34 · Clip folgt“ (roter Punkt, ✕ beendet das Warten, Live bleibt). Polling wie bisher (5 s, Frist 6 min, pausiert im Hintergrund).
- Clip gefunden → Leiste wird grün „Aufnahme fertig“ mit Knopf **Ansehen** (öffnet den Player), kein automatischer Wechsel; kurze Vibration. Frist ohne Clip → „Kein Clip zu dieser Bewegung“. Clip schon da → wie bisher direkt Player. `at` wird erst nach Ende des Wartens aus der URL entfernt.
- Neuer Parameter **`live=1`** (mit `camera`, ohne `at`): öffnet direkt den Live-Reiter ohne Leiste.
- Beim Öffnen per Push-Link bleibt das Standbild als Platzhalter sichtbar, bis der Stream läuft (kein schwarzer Kasten).
- Beispiel-Aktion (Live direkt): `url: "/kameras?camera=<device_id>&live=1"`

### v0.11.1
- Player: Ladering liegt exakt um den Play-Knopf (vorher versetzt), Symbol wird beim Laden blass, Ring auch bei ausgeblendeter Steuerung sichtbar

### v0.11.0 (Player neu – wie iOS-Fotos/YouTube)
- Vollbild-Overlay (nur Panel-JS): Kopfzeile „Kamera · Heute 14:34“ mit 44-px-Schließen-Knopf, Video volle Breite mittig, großer runder Play/Pause-Knopf (72 px) mit „10 s zurück/vor“ darüber (blendet bei Wiedergabe nach 2,5 s aus, Tippen ins Bild blendet ein/aus). Nur SVG-Icons, keine Emojis, Dateiname nur noch im Download.
- Eigene Zeitleiste (44-px-Touch-Zone, Spur 4 → 8 px beim Ziehen, 20-px-Knopf, Zeit-Blase über dem Finger, gepufferter Bereich heller, Zeiten „0:04“ / „-1:07“). Beim Ziehen wird das Video per `requestAnimationFrame` gedrosselt nachgeführt (`fastSeek` falls vorhanden, sonst höchstens alle 80 ms); beim Loslassen exakt gesetzt und die Wiedergabe fortgesetzt. Tippen auf die Spur springt dorthin.
- Aktionsreihe: Stumm, Tempo 1×/1,5×/2×, Zoom-Reset (nur bei Zoom), Download, Vollbild. Stumm und Tempo werden gemerkt (localStorage).
- Gesten: Wischen nach unten bei 1× schließt (ab 120 px, mit Nachzieh-Animation); Wischen links/rechts bei 1× = nächster/vorheriger Clip der aktuellen (gefilterten) Liste (ab 80 px). Doppeltippen-Zoom aus v0.10.0 bleibt.
- Tastatur: Leertaste Play/Pause, ←/→ 10 s, Esc schließen, F Vollbild.
- Ladeanzeige bis `canplay`, Fehlermeldung statt leerem Bild. Das Overlay liegt außerhalb des Panel-Renders: das Video-Element bleibt bei Panel-Updates erhalten, die Wiedergabe ruckelt nicht mehr.

### v0.10.0 (Zoom & Verschieben überarbeitet)
- Player und Live-Bild: eigene Zoom-/Pan-Ebene (nur Panel-JS). Pinch 1–6× um den Fingermittelpunkt, 1 Finger verschiebt bei Zoom > 1, Doppeltippen 1× ↔ 2,5× (mit 200-ms-Animation), Mausrad zoomt um den Cursor (Schritt 1,15). Kleine Pille oben rechts zeigt kurz die Zoomstufe. Seiten-Scroll/-Zoom ist bei offenem Player gesperrt.
- Player: native Controls entfallen; eigene Leiste unter dem Bild mit Play/Pause, Zeitleiste, Zeit/Dauer, Stumm, 1×/2×, Vollbild, „1×“ (Zoom zurück, nur bei Zoom) und Download. Antippen des Videos bei 1× = Play/Pause.
- Live-Reiter: digitaler Zoom unabhängig vom PTZ-Zoom; wird bei Objektiv-/Kamerawechsel zurückgesetzt.

### v0.9.1 (Zoomen + Verschieben)
- Player-Overlay und Live-Bild haben einen eigenen Zoom/Pan-Container (nur Panel-JS): Pinch-Zoom 1–5× um den Mittelpunkt (mit gleichzeitigem Verschieben), 1 Finger/Maus verschiebt bei Zoom > 1, Doppeltippen 1× ↔ 2,5×, Mausrad/Trackpad-Pinch zoomt um den Cursor. Inhalt kann nicht über die Ränder gezogen werden.
- Bei Zoom > 1 werden die nativen Video-Controls durch eine eigene Leiste (Play/Pause, Zeitleiste, Zeit) ersetzt; Pille „1×“ oben links setzt zurück. iOS-Seitenzoom ist im Overlay gesperrt.
- Live-Bild: Zoom bleibt beim Bild-Refresh und Objektivwechsel erhalten. Beim Live-Bild bleibt senkrechtes Seiten-Scrollen mit einem Finger bei 1× möglich.

### v0.9.0 (Vorschaubilder + „Alle Aufnahmen“)
- Vorschaubilder: `parse_autoindex` erkennt `event_<ts>.jpg` neben den Clips (`thumb: true|false`). Verbund-Clips bekommen nach Aufnahmeende (duration + 5 s) per HA-ffmpeg ein `event_<ts>.jpg` (480 px, Bild bei 2 s). Aufräumen löscht die jpg mit. Der Clip-Endpunkt liefert jetzt auch `event_<ts>.jpg` (`image/jpeg`, `Cache-Control: max-age=86400`).
- WebSocket `kamera_zentrale/clips/all {include_hidden?}`: Clips aller Kameras mit Kamerabild (ohne ausgeblendete, außer `include_hidden`), parallel abgefragt → `{clips:[{camera_id, camera_name, folder, filename, time, source, thumb}], errors:[{camera_id, message}]}`, neueste zuerst, max. 300. Fehler einer Kamera bricht nicht alles ab.
- Panel: Knopf „Aufnahmen“ in der Übersicht → Seite mit Kamera-Filter (Mehrfachauswahl, „Nur Verbund“, wird gemerkt), Sortierung, Gruppierung nach Tag, Vorschaubildern; Tippen spielt im Player. Auch der Reiter „Aufnahmen“ einer Kamera zeigt Vorschaubilder.

### v0.8.0 (Geräte ausblenden)
- `cameras/list` liefert `has_camera` (mind. eine aktive camera-Entität), `hidden` und `hidden_reason` (`"user"` | `"no_camera"` | `null`). Geräte ohne Kamerabild (z. B. **Reolink Chime**) gelten automatisch als ausgeblendet (`no_camera`).
- Clip-Auslöser werden nur noch für Geräte mit Kamera angelegt; ein schon vorhandener eigener Clip-Auslöser (`kamera_zentrale_<device_id>_clip_trigger`) eines Geräts ohne Kamera wird beim Setup aus der Entity-Registry entfernt.
- Manuell ausblenden: HA-Store `kamera_zentrale.settings` (`{"hidden": [device_id, …]}`), WebSocket `kamera_zentrale/settings/get` und `settings/set_hidden {camera_id, hidden}` (Admin).
- Panel: Übersicht zeigt nur sichtbare Kameras; unten aufklappbar „Ausgeblendet (n) anzeigen“ mit Grund und „Einblenden“ (nur bei `user`). In der Detailansicht Schalter „In Übersicht anzeigen“ (Admin). Verbund-Auswahl: von dir ausgeblendete bleiben wählbar, Geräte ohne Kamerabild nicht.

### v0.7.1
- Kameranamen mit Umlauten/Leerzeichen: Clip-Ordner wird umgeschrieben (z. B. „Türkamera“ → `Tuerkamera`)

### v0.7.0 (Verbund-Aufnahme + Fix Clip-Auslöser)
- **Fix:** Der Sensor „Clip-Auslöser“ hängt immer am Reolink-Kameragerät. Landet er an einem anderen Gerät (z. B. dem Service-Gerät „Kamera-Zentrale“), wird er beim Start umgehängt. Neue Sensoren bekommen die entity_id `binary_sensor.<gerätename>_clip_ausloser`; bestehende entity_ids bleiben unverändert. Ein dabei übrig gebliebenes leeres Gerät „Kamera-Zentrale“ kann in HA manuell gelöscht werden.
- **Aufnahme-Verbund** (Verbund-Seite → „+ Neu“ → Aufnahme-Verbund): Geht der Clip-Auslöser einer Kamera an, nehmen die **anderen** Kameras der Regel per `camera.record` den Stream auf (main_lens_0, sonst sub_lens_0, sonst erste Kamera-Entität). Nützlich für Kameras ohne eigene Aufnahme per API (TrackMix WiFi).
- Regel `kind: "record"`: `{name, enabled, cameras: [device_id, …] (≥ 2), duration_seconds (10–300, Std 40), lookback_seconds (0–10, Std 0)}`. Status in `links/list`: `last_trigger`, `last_error`.
- Datei: `/media/kamera_zentrale/<Gerätename>/event_YYYYMMDDHHMMSS.mp4` (lokale Zeit). Läuft für eine Kamera schon eine Verbund-Aufnahme, wird übersprungen. Fehler (z. B. Pfad nicht erlaubt) stehen im Log und an der Regel (`last_error`); `/media` muss für HA schreibbar und erlaubt sein (Medienordner).
- Aufräumen: täglich (und beim Start) werden `event_*.mp4` in `/media/kamera_zentrale/*/` gelöscht, die älter als **keep_days** (Optionen der Integration, Std 7) sind.
- Aufnahmen-Liste zeigt FTP- und Verbund-Clips gemeinsam (`source: "ftp"|"verbund"`, Badge „Verbund“). Abspielen über `/api/kamera_zentrale/clip/{ordner}/{datei}?source=verbund`. Der Push-Link (`at=`) berücksichtigt nur FTP-Clips.
- Schnellvorschlag „Alle Kameras nehmen gemeinsam auf“ (≥ 2 Kameras, noch keine Aufnahme-Regel).

### v0.6.0 (Licht-Verbund)
- Neuer Regeltyp **Licht-Verbund** (Verbund-Seite → „+ Neu“ → Licht-Verbund). Bestehende Kopplungen („Wenn A → B“) laufen unverändert weiter.
- Siehe Abschnitt „Licht-Verbund“ unten.

### v0.5.0 (Sensor „Clip-Auslöser“)
- Pro Reolink-Kamera ein `binary_sensor` **Clip-Auslöser** (hängt am Kamera-Gerät, Klasse `motion`): AN, solange ein Erkennungssensor (Person/Fahrzeug/Tier/Bewegung) an ist, dessen Typ in der **FTP-Spalte** der Erkennungs-Matrix eingeschaltet ist. Push-Automationen passen so automatisch zur FTP-Einstellung (kein Push ohne Clip).
- Attribute: `type` (people|vehicle|dog_cat|md), `type_label` (Person|Fahrzeug|Tier|Bewegung), `enabled_types`, `source_entity`, `matrix_updated`.
- Matrix wird nach HA-Start, alle 10 min und sofort nach jedem `detection/set` gelesen. Kamera nicht erreichbar → letzte Matrix bleibt; noch nie gelesen → alle Typen außer Bewegung gelten als aktiv (`matrix_updated: null`).
- Neue Kameras erscheinen spätestens nach 10 min (oder Reload der Integration).
- Erkennungs-Reiter zeigt die entity_id des Sensors.
- Entity-ID: `binary_sensor.<kameraname>_clip_ausloser` (deutsche HA-Sprache) bzw. `…_clip_trigger` (englisch).

#### Push-Automation
```yaml
automation:
  - alias: Garten – Push mit Clip-Link
    triggers:
      - trigger: state
        entity_id: binary_sensor.garten_clip_ausloser   # anpassen
        to: "on"
    actions:
      - action: notify.mobile_app_handy                 # anpassen
        data:
          title: "{{ trigger.to_state.attributes.type_label }} im Garten"
          message: Tippen für den Clip
          data:
            url: "/kameras?camera=<device_id>&at={{ now().strftime('%Y%m%d%H%M%S') }}"
            clickAction: "/kameras?camera=<device_id>&at={{ now().strftime('%Y%m%d%H%M%S') }}"
```

### v0.4.1
- „Heute/Gestern“ nach Kalendertag statt 24-h-Fenster
- Aufnahmen: Sortierung umschaltbar (Neueste/Älteste zuerst), Tage und Clips einheitlich sortiert
- Push-Link ohne eigenen Clip: klarer Hinweis statt Ersatz-Clip

### v0.4.0 (Push-Link öffnet den passenden Clip)
- Link `/kameras?camera=<device_id>&at=<YYYYMMDDHHMMSS>` (lokale Zeit der Bewegung) öffnet Aufnahmen und spielt den Clip mit Start in [at−90 s, at+30 s] (bei mehreren der zeitlich nächste) sofort ab.
- Clip noch nicht da (Push kommt ~3 s nach der Bewegung, Clip erst 1–3 min später): Overlay „Clip wird verarbeitet …“, Liste wird alle 5 s neu geladen, Wiedergabe startet automatisch. Abbrechen möglich; nach 6 min „Kein passender Clip gefunden“. Polling pausiert bei verstecktem Tab.
- Bewegung ohne eigenen Clip (neuester Clip startet nach at+30 s): nächstälterer Clip mit Hinweis.
- `at`/`clip` werden danach aus der URL entfernt (Neuladen wartet nicht erneut).

#### Push-Link (Beispiel-Automation)
Die Benachrichtigung muss die Bewegungszeit als lokale Zeit `%Y%m%d%H%M%S` in den Link einsetzen.
Siehe „Push-Automation“ unter v0.5.0 (Auslöser = `Clip-Auslöser`-Sensor).

### v0.3.0 (Objektiv-Umschalter + Verbund)
- **Objektiv-Umschalter**: Kameras mit mehreren Objektiven (z. B. TrackMix) zeigen im Live-Reiter „Weitwinkel | Tele“. Pro Objektiv wird `main_lens_N` bevorzugt, sonst `sub_lens_N`. Zoom (Slider/±) oder Steuerkreuz schaltet automatisch auf Tele; die Auswahl wird pro Kamera gemerkt. Die Übersicht zeigt das Weitwinkel. (Behebt: Zoom „wirkte nicht“, weil das Weitwinkel-Bild gezeigt wurde.)
- **Verbund** (Knopf oben rechts in der Übersicht): Kopplungen Auslöser → Ziele, z. B. Ring-Gartenlicht schaltet den TrackMix-Scheinwerfer mit. Modus *Mitlaufen* (Ziele folgen dem Auslöser, optional mit Nachlaufzeit) oder *Impuls* (Ziele für mind. 10 s an, erneuter Impuls verlängert; Event-Entitäten wirken immer als Impuls), optional nur bei Dunkelheit (`sun.sun`). Es werden nur Ziele ausgeschaltet, die die Regel selbst eingeschaltet hat. Regeln liegen im HA-Store (`kamera_zentrale.links`), Bearbeiten nur für Admins. Es wird keine Regel automatisch angelegt; ein Vorschlag erscheint nur zum Antippen.
- WebSocket: `kamera_zentrale/links/list|save|delete|test` (`delete`/`test` mit `rule_id`).
- Nach HA-Neustart laufende Nachlauf-Timer entfallen (nicht persistiert).

### v0.2.0 (Apple-Stil + Status-Anzeige)
- **Design**: Modern, iOS/macOS-Stil – Apple-Systemschriften, HA-Farbvariablen, weiche Schatten, großzügige Abstände
- **Status-Sensoren**: binary_sensor jetzt Statuspille (Dot + Text), nicht Toggle
- **Erkennung-Reiter**: Neu strukturiert – „Live-Status" (Pillen oben) + „Einstellungen" (darunter)
- **Erkennungs-Matrix** (Admin): je Objekttyp (Person, Fahrzeug, Tier, Bewegung) Push/Aufnahme/FTP/E-Mail sowie Tracking direkt an der Kamera schalten, über die bestehende Reolink-Integration (`kamera_zentrale/detection/get|set`). Einschalten = rund um die Uhr, App-Zeitpläne werden überschrieben.
- **Steuerelemente**: iOS-Toggle (grün an), Slider mit rundem Knopf, Dropdowns mit Chevron, Buttons als Pillen
- **Reiter**: Segmented Control statt Buttons
- **Übersicht**: Responsive Grid, Glass-Overlay für Name + Status auf Kacheln
- **Aufnahmen**: Gruppiert nach Tag („Heute", „Gestern", Datum), Tippen öffnet Player in Modal
- **Mobile-First**: 44px+ Touch-Ziele, Safe-Area-Padding, Companion-App-ready
- **Animationen**: 150–250ms ease, `prefers-reduced-motion` respektiert

### v0.1.0
- Übersicht: Kachel je Kamera mit Live-Standbild (alle 2 s) und Online-Status
- Detailansicht mit Reitern: Live, Aufnahmen, Licht, Erkennung, Aufnahme, PTZ, Audio, System, Sonstiges
  (nur Reiter mit Inhalt). Steuerung über normale HA-Dienste, Werte live aus `hass.states`
- Aufnahmen: Clips aus einer nginx-Verzeichnisliste (FTP-Speicher), Wiedergabe über signierte URL
  (mit Range-Unterstützung zum Spulen)
- Direktlink: `/kameras?camera=<device_id>&clip=event_YYYYMMDDHHMMSS.mp4`

## Installation
1. HACS → Benutzerdefinierte Repositories → dieses Repo als *Integration* hinzufügen
2. Kamera-Zentrale installieren, HA neu starten
3. Einstellungen → Geräte & Dienste → Integration hinzufügen → „Kamera-Zentrale“

## Konfiguration
Ein Feld: **Basis-URL der Clip-Ablage** (Standard `http://192.168.0.251:8080`).
Erwartete Struktur: `{URL}/{Kameraname}/events/event_YYYYMMDDHHMMSS.mp4` (nginx `autoindex on`).
Der Ordnername ist der Gerätename der Kamera und darf nur `A-Z a-z 0-9 _ -` enthalten.
Änderbar über die Optionen der Integration.

## Entwicklung
```
uv venv -p 3.12 .venv && uv pip install -p .venv pytest-homeassistant-custom-component
.venv/bin/python -m pytest
```

## Lizenz
MIT

## Licht-Verbund
Regel `kind: "group"` (WebSocket `links/save`): `{name, enabled, members, followers, triggers, hold_seconds (0–3600), only_dark}`.
- **Mitglieder** (light/switch) schalten sich gegenseitig: geht eines extern an, gehen alle Mitglieder und **Zusatzgeräte** (`followers`: light/switch/siren) an; gehen alle Initiatoren aus, gehen die vom Verbund eingeschalteten Geräte aus (nach `hold_seconds`, erneuter Initiator bricht den Nachlauf ab).
- **Zusätzliche Auslöser** (`triggers`: binary_sensor/event/light/switch): Sensor „an“ aktiviert den Verbund; ein `event` ist ein Impuls (mind. 30 s aktiv).
- Gültig: ≥ 2 Mitglieder oder (≥ 1 Mitglied und ≥ 1 Auslöser); keine Entität doppelt.
- Eigene Schaltungen werden über einen eigenen HA-Context erkannt → keine Schleifen. Ein Gerät, das schon an war, wird nie vom Verbund ausgeschaltet; extern ausgeschaltete Geräte gibt der Verbund frei.
- `only_dark` wird nur beim Aktivieren geprüft (`sun.sun` = below_horizon, falls vorhanden). „Testen“ schaltet 10 s an.
- `links/list` liefert `kind` und bei Verbünden `active`.
- Schnellvorschlag „Garten-Licht-Verbund“ (Garten-Licht ⇄ Scheinwerfer); die alte Kopplung „Ring Garten-Licht → TrackMix-Scheinwerfer“ kann dabei deaktiviert werden.
