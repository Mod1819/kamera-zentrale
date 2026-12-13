"""Panel-JS: Syntaxcheck mit node (node ist Pflicht, kein Skip)."""
import subprocess
from pathlib import Path

JS = Path(__file__).parent.parent / "custom_components/kamera_zentrale/www/kamera-zentrale-panel.js"


def test_node_check():
    r = subprocess.run(["node", "--check", str(JS)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr


def _detect(entities):
    """detectPtz aus dem Panel-JS in node ausführen (Stubs für DOM-Globals)."""
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(JSON.stringify(vm.runInContext('detectPtz('+{json.dumps(json.dumps(entities))}+')',c)));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def _e(eid, key=None):
    return {"entity_id": eid, "domain": eid.split(".")[0], "translation_key": key}


def test_detect_ptz_none():
    assert _detect([_e("camera.cam"), _e("switch.cam_record", "record")]) is None


def test_detect_ptz_full():
    ents = [_e("button.c_ptz_left", "ptz_left"), _e("button.c_ptz_stop", "ptz_stop"),
            _e("button.c_ptz_zoom_in", "ptz_zoom_in"), _e("number.c_zoom", "zoom"),
            _e("select.c_preset", "ptz_preset"), _e("switch.c_track", "auto_tracking"),
            _e("button.c_guard", "guard_go_to")]
    p = _detect(ents)
    assert p["btn"]["left"] == "button.c_ptz_left" and p["btn"]["stop"] == "button.c_ptz_stop"
    assert p["btn"]["zoom_in"] == "button.c_ptz_zoom_in" and p["btn"]["up"] is None
    assert (p["zoom"], p["preset"], p["tracking"], p["guard"]) == (
        "number.c_zoom", "select.c_preset", "switch.c_track", "button.c_guard")


def test_detect_ptz_entity_id_fallback():
    p = _detect([_e("button.cam_ptz_up"), _e("button.cam_ptz_stop")])
    assert p["btn"]["up"] == "button.cam_ptz_up" and p["btn"]["stop"] == "button.cam_ptz_stop"


def _lenses(entities):
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(JSON.stringify(vm.runInContext('lensesOf('+{json.dumps(json.dumps(entities))}+')',c)));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_lenses_none_and_single_view():
    assert _lenses([_e("switch.x")]) == []
    assert _lenses([_e("camera.cam_a", "fluent"), _e("camera.cam_b", "clear")]) == [
        {"index": 0, "label": "", "entity_id": "camera.cam_a"}]


def test_lenses_trackmix_sub_only():
    got = _lenses([_e("camera.g_obj_1", "sub_lens_1"), _e("camera.g_obj_0", "sub_lens_0"), _e("switch.x")])
    assert got == [{"index": 0, "label": "Weitwinkel", "entity_id": "camera.g_obj_0"},
                   {"index": 1, "label": "Tele", "entity_id": "camera.g_obj_1"}]


def test_lenses_prefer_main_and_extra_label():
    got = _lenses([_e("camera.s0", "sub_lens_0"), _e("camera.m0", "main_lens_0"),
                   _e("camera.m1", "main_lens_1"), _e("camera.s2", "sub_lens_2")])
    assert [(x["index"], x["label"], x["entity_id"]) for x in got] == [
        (0, "Weitwinkel", "camera.m0"), (1, "Tele", "camera.m1"), (2, "Objektiv 2", "camera.s2")]


def _pick(clips, at):
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(JSON.stringify(vm.runInContext('pickClip('+{json.dumps(json.dumps(clips))}+','+{json.dumps(json.dumps(at))}+')',c)));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def _c(stamp):
    iso = f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}T{stamp[8:10]}:{stamp[10:12]}:{stamp[12:]}"
    return {"filename": f"event_{stamp}.mp4", "time": iso}


AT = "20260101120000"


def test_pick_empty_waits():
    assert _pick([], AT) == {"state": "wait"}


def test_pick_boundaries():
    assert _pick([_c("20260101115830")], AT)["state"] == "play"  # at-90s
    assert _pick([_c("20260101115829")], AT)["state"] == "wait"  # at-91s
    assert _pick([_c("20260101120030")], AT)["state"] == "play"  # at+30s
    assert _pick([_c("20260101120031")], AT)["state"] == "fallback"  # at+31s


def test_pick_nearest_of_many():
    r = _pick([_c("20260101120020"), _c("20260101115955"), _c("20260101115900")], AT)
    assert r["state"] == "play" and r["clip"]["filename"] == "event_20260101115955.mp4"


def test_pick_wait_old_clips():
    assert _pick([_c("20260101110000"), _c("20260101115000")], AT)["state"] == "wait"


def test_pick_fallback_nearest_before():
    r = _pick([_c("20260101130000"), _c("20260101110000"), _c("20260101100000")], AT)
    assert r["state"] == "fallback" and r["clip"]["filename"] == "event_20260101110000.mp4"


def test_pick_fallback_none_before():
    assert _pick([_c("20260101130000")], AT) == {"state": "fallback"}


def test_pick_clip_ignores_verbund():
    import json
    clips = [{"filename": "event_20261102080000.mp4", "time": "2026-11-02T08:00:00", "source": "verbund"},
             {"filename": "event_20261102080030.mp4", "time": "2026-11-02T08:00:30", "source": "ftp"}]
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(JSON.stringify(vm.runInContext('pickClip('+{json.dumps(json.dumps(clips))}+',\"20261102080000\")',c)));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)["clip"]["filename"] == "event_20261102080030.mp4"  # Verbund-Clip (näher) wird übergangen


def _js(expr):
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(JSON.stringify(vm.runInContext({json.dumps(expr)},c)));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_visible_and_pickable_cameras():
    cams = ('[{id:"a",hidden:false,has_camera:true},{id:"b",hidden:true,hidden_reason:"user",has_camera:true},'
            '{id:"c",hidden:true,hidden_reason:"no_camera",has_camera:false}]')
    assert _js(f"visibleCameras({cams}).map(c=>c.id)") == ["a"]
    assert _js(f"pickableCameras({cams}).map(c=>c.id)") == ["a", "b"]


def test_clamp_pan():
    assert _js("clampPan({s:1,x:-50,y:-50},100,100)") == {"s": 1, "x": 0, "y": 0}  # s=1 immer 0/0
    assert _js("clampPan({s:2,x:10,y:10},100,80)") == {"s": 2, "x": 0, "y": 0}
    assert _js("clampPan({s:2,x:-500,y:-500},100,80)") == {"s": 2, "x": -100, "y": -80}
    assert _js("clampPan({s:2,x:-30,y:-20},100,80)") == {"s": 2, "x": -30, "y": -20}
    assert _js("clampPan({s:99,x:0,y:0},100,80).s") == 6 and _js("clampPan({s:0.2,x:0,y:0},100,80).s") == 1


def test_zoom_at_keeps_point_and_clamps_scale():
    assert _js("zoomAt({s:1,x:0,y:0},2,40,30,100,80)") == {"s": 2, "x": -40, "y": -30}
    # Fokuspunkt bleibt unter dem Finger (nicht an Rand geklemmt)
    r = _js("zoomAt({s:2,x:-40,y:-30},1.5,70,40,200,160)")
    assert (70 - r["x"]) / r["s"] == (70 + 40) / 2 and (40 - r["y"]) / r["s"] == (40 + 30) / 2
    assert _js("zoomAt({s:1,x:0,y:0},99,0,0,100,80).s") == 6
    assert _js("zoomAt({s:2,x:-50,y:-40},0.1,10,10,100,80)") == {"s": 1, "x": 0, "y": 0}  # Reset bei Auszoomen
    assert _js("zoomAt({s:5,x:0,y:0},1.5,100,80,100,80)") == {"s": 6, "x": -20, "y": -16}  # Skala auf 6 geklemmt, Fokus hält


def test_content_rect():
    assert _js("contentRect(200,100,100,100)") == {"x": 50, "y": 0, "w": 100, "h": 100}  # Pillarbox
    assert _js("contentRect(100,200,160,90)") == {"x": 0, "y": 71.875, "w": 100, "h": 56.25}  # Letterbox
    assert _js("contentRect(160,90,0,0)") == {"x": 0, "y": 0, "w": 160, "h": 90}  # 16:9-Fallback


def test_clamp_pan_content_rect():
    r = "{x:50,y:0,w:100,h:100}"  # Video 100x100 mittig in 200x100
    # s=2: Video 200 breit = Container -> x exakt fix (-100), y: 200 > 100 -> [-100,0]
    assert _js(f"clampPan({{s:2,x:0,y:-50}},200,100,{r})") == {"s": 2, "x": -100, "y": -50}
    assert _js(f"clampPan({{s:2,x:-500,y:-500}},200,100,{r})") == {"s": 2, "x": -100, "y": -100}
    # s=1.5: Video 150 < 200 -> zentriert; x = (200-150)/2 - 1.5*50 = -50
    assert _js(f"clampPan({{s:1.5,x:-999,y:0}},200,100,{r})")["x"] == -50
    # s=3: Video 300 > 200 -> Ränder: x in [200-3*150, -150] = [-250,-150]
    assert _js(f"clampPan({{s:3,x:0,y:0}},200,100,{r})")["x"] == -150
    assert _js(f"clampPan({{s:3,x:-999,y:0}},200,100,{r})")["x"] == -250
    assert _js(f"clampPan({{s:1,x:-9,y:-9}},200,100,{r})") == {"s": 1, "x": 0, "y": 0}
    # Fokus im schwarzen Rand (px=5) wird auf Videokante (50) gezogen
    z = _js(f"zoomAt({{s:1,x:0,y:0}},3,5,50,200,100,{r})")
    assert z == {"s": 3, "x": -150, "y": -100}


def test_pinch_step():
    r = _js("pinchStep([{x:0,y:0},{x:10,y:0}],[{x:-5,y:0},{x:25,y:0}])")
    assert r == {"k": 3, "cx": 10, "cy": 0, "dx": 5, "dy": 0}
    assert _js("pinchStep([{x:1,y:1},{x:1,y:1}],[{x:0,y:0},{x:5,y:5}]).k") == 1  # Abstand 0 -> kein Sprung


def test_player_time_formats():
    assert _js("fmtClock(4)") == "0:04"
    assert _js("fmtRemaining(4,71)") == "-1:07"
    assert _js("fmtRemaining(80,71)") == "-0:00" and _js("fmtRemaining(0,undefined)") == "-0:00"
    assert _js("fmtRate(1.5)") == "1,5×" and _js("fmtRate(2)") == "2×"


def test_seek_time_bounds():
    assert _js("seekTime(150,100,200,60)") == 15
    assert _js("seekTime(50,100,200,60)") == 0 and _js("seekTime(999,100,200,60)") == 60
    assert _js("seekTime(150,100,0,60)") == 0 and _js("seekTime(150,100,200,NaN)") == 0


def test_swipe_action_thresholds():
    assert _js("swipeAction(0,120,false)") == "close" and _js("swipeAction(0,119,false)") is None
    assert _js("swipeAction(-80,0,false)") == "next" and _js("swipeAction(80,0,false)") == "prev"
    assert _js("swipeAction(-79,0,false)") is None
    assert _js("swipeAction(-100,120,false)") == "close"  # vertikal dominiert nicht -> dy 120 > ax 100
    assert _js("swipeAction(-130,125,false)") == "next"   # horizontal dominiert
    assert _js("swipeAction(0,-200,false)") is None       # nach oben: nichts
    assert _js("swipeAction(-200,0,true)") is None and _js("swipeAction(0,300,true)") is None  # bei Zoom nie


def test_neighbor_clip():
    lst = '[{filename:"a.mp4",folder:"f"},{filename:"b.mp4",folder:"f",source:"ftp"},{filename:"b.mp4",folder:"f",source:"verbund"}]'
    assert _js(f'neighborClip({lst},{{filename:"a.mp4",source:"ftp",folder:"f"}},1).filename') == "b.mp4"
    assert _js(f'neighborClip({lst},{{filename:"b.mp4",source:"ftp",folder:"f"}},1).source') == "verbund"  # Quelle unterscheidet
    assert _js(f'neighborClip({lst},{{filename:"a.mp4",source:"ftp",folder:"f"}},-1)') is None
    assert _js(f'neighborClip({lst},{{filename:"b.mp4",source:"verbund",folder:"f"}},1)') is None
    assert _js(f'neighborClip({lst},{{filename:"x.mp4",source:"ftp",folder:"f"}},1)') is None
    assert _js(f'neighborClip({lst},{{filename:"a.mp4",source:"ftp",folder:"g"}},1)') is None


def test_push_view_state():
    at = "20260101143400"
    far = "new Date(2026,0,1,14,34,0).getTime()"
    clip = '[{filename:"a.mp4",time:"2026-01-01T14:34:10",source:"ftp"}]'
    dl = f"({far}+360000)"
    assert _js(f'pushViewState([],"{at}",{far},{dl})') == "live_wait"
    assert _js(f'pushViewState([],"{at}",{far}+400000,{dl})') == "none"
    assert _js(f'pushViewState({clip},"{at}",{far},{dl})') == "play"
    assert _js(f'pushViewState({clip},"{at}",{far},{dl},true)') == "ready"
    late = '[{filename:"b.mp4",time:"2026-01-01T14:40:00",source:"ftp"}]'
    assert _js(f'pushViewState({late},"{at}",{far},{dl},true)') == "none"  # Clip gehört nicht zur Bewegung


def test_parse_push_params():
    assert _js('parsePushParams("?camera=x&live=1")') == {"camera": "x", "at": "", "live": True}
    assert _js('parsePushParams("?camera=x&live=1&at=20260101143400")')["live"] is False
    assert _js('parsePushParams("?camera=x&at=20261301143400")')["at"] == ""
    assert _js('parsePushParams("")') == {"camera": None, "at": "", "live": False}


def _live_mode(elapsed, playing):
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(vm.runInContext('liveMode({elapsed},{json.dumps(playing)})',c));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def test_live_mode():
    assert _live_mode(0, False) == "snapshot"
    assert _live_mode(3999, False) == "snapshot"
    assert _live_mode(4000, False) == "fallback"
    assert _live_mode(9000, True) == "stream"
    assert _live_mode(0, True) == "stream"


def _plan(gesture, result):
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(vm.runInContext('autoplayPlan({json.dumps(gesture)},{json.dumps(result)})',c));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def test_autoplay_plan():
    assert _plan(False, "ok") == "sound" and _plan(True, "ok") == "sound"
    assert _plan(False, "blocked") == "muted"
    assert _plan(True, "blocked") == "manual"
    assert _plan(False, "failed") == "manual" and _plan(True, "failed") == "manual"


def test_pinch_focus():
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        "console.log(JSON.stringify(vm.runInContext('pinchFocus({x:100,y:50},{x:200,y:150},{x:0,y:25,w:400,h:200})',c)));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout) == {"x": 150, "y": 100, "u": 0.375, "v": 0.375}


def test_filter_by_types():
    clips = [{"f": "u"}, {"f": "p", "types": ["people", "md"]}, {"f": "m", "types": ["md"]},
             {"f": "v", "types": ["vehicle"]}, {"f": "d", "types": ["visitor", "people"]}]

    def run(flt, hide):
        import json
        r = _js(f"filterByTypes({json.dumps(clips)},{json.dumps(flt)},{json.dumps(hide)}).map(c=>c.f).join('')")
        return r

    assert run(None, False) == "upmvd"                      # alles an
    assert run(None, True) == "upvd"                        # Nur-Bewegung ausblenden
    assert run(["people"], False) == "upd"                  # unbekannt bleibt; Fahrzeug/Bewegung raus
    assert run(["md"], False) == "um"
    assert run([], False) == "u"                            # nur unbekannt
    assert run(["vehicle"], False) == "uv"


def _js(expr):
    import json
    prog = (
        "const vm=require('vm'),fs=require('fs');const c=vm.createContext({HTMLElement:class{},"
        "customElements:{define(){}},location:{search:''},URLSearchParams});"
        f"vm.runInContext(fs.readFileSync({json.dumps(str(JS))},'utf8'),c);"
        f"console.log(JSON.stringify(vm.runInContext({json.dumps(expr)},c)));"
    )
    r = subprocess.run(["node", "-e", prog], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


NOW = 1_800_000_000_000


def _iso(ms):
    """Lokale ISO-Zeit wie die Clip-Liste (naiv); Date.parse liest sie wieder als lokale Zeit."""
    return _js(f"(d=>new Date({ms}-d.getTimezoneOffset()*60000).toISOString().slice(0,19))(new Date({ms}))")


def _pend(triggers, clips):
    import json
    return _js(f"pendingClips({json.dumps(triggers)},{json.dumps(clips)},{NOW})")


def _t(cam="a", on=True, ago=10_000, since_ago=None, type_="people"):
    return {"camera_id": cam, "camera_name": cam.upper(), "on": on, "changed": NOW - ago,
            "since": NOW - (since_ago if since_ago is not None else ago), "type": type_}


def test_pending_on():
    p = _pend([_t()], [])
    assert len(p) == 1 and p[0]["state"] == "recording" and p[0]["type"] == "people"


def test_pending_off_without_clip():
    p = _pend([_t(on=False, ago=60_000, since_ago=90_000)], [])
    assert [x["state"] for x in p] == ["processing"]


def test_pending_off_with_clip():
    clip = {"time": _iso(NOW - 90_000 - 30_000), "camera_id": "a"}  # Start 30 s vor Auslösung (< 60 s Vorlauf)
    assert _pend([_t(on=False, ago=60_000, since_ago=90_000)], [clip]) == []
    old = {"time": _iso(NOW - 90_000 - 120_000), "camera_id": "a"}  # zu alt -> kein Treffer
    assert len(_pend([_t(on=False, ago=60_000, since_ago=90_000)], [old])) == 1


def test_pending_expired_and_stale():
    assert _pend([_t(on=False, ago=10 * 60_000 + 1_000)], []) == []  # vor > 10 min aus
    p = _pend([_t(on=False, ago=181_000)], [])  # vor 3 min aus: noch sichtbar (bis 10 min)
    assert [x["state"] for x in p] == ["processing"]
    p = _pend([_t(on=False, ago=6 * 60_000)], [])  # aus, > 5 min seit Auslösung, kein Clip
    assert [x["state"] for x in p] == ["stale"]
    p = _pend([_t(on=True, ago=6 * 60_000)], [])  # > 5 min an, kein Clip
    assert p[0]["state"] == "stale"


def test_pending_multiple_cameras():
    clip = {"time": _iso(NOW - 5_000), "camera_id": "b"}
    p = _pend([_t("a", ago=20_000), _t("b", ago=10_000), _t("c", on=False, ago=11 * 60_000)], [clip])
    assert [x["camera_id"] for x in p] == ["a"]  # b hat Clip, c > 10 min aus, abgelaufen


def test_refresh_interval():
    assert _js("[refreshInterval([1],true),refreshInterval([],true),refreshInterval([1],false),refreshInterval(0,false)]") == [10000, 60000, None, None]
