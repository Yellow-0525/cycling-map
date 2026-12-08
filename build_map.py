# -*- coding: utf-8 -*-
"""把 FIT / GPX 骑行记录合并成一张可交互地图（单文件 HTML）。

用法：python build_map.py
输入：ATTACH_DIR 下的 *.fit 与 *.gpx
输出：骑行轨迹地图.html / rides.geojson / tracks_merged.gpx / 骑行轨迹汇总.md

坐标系：
  FIT 记录为 WGS-84；高德底图为 GCJ-02 → HTML 内在浏览器端转换（datum='wgs'）。
  部分国产 App（如 Health）导出的 GPX 已是 GCJ-02 → 标 datum='gcj'，不再转换。
  导出的 geojson / gpx 统一还原为 WGS-84。
"""
import datetime as dt
import glob
import json
import math
import os
import urllib.request
import xml.etree.ElementTree as ET

from fitparse import FitFile

ATTACH_DIR = os.environ.get("RIDE_SRC") or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "source")
OUT_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(OUT_DIR, "web")
TZ = dt.timezone(dt.timedelta(hours=8))
SEMI = 180.0 / 2 ** 31
WEEK = "一二三四五六日"

# 坐标系：FIT 恒为 WGS-84；GPX 默认 WGS-84，个别 App 导出的是 GCJ-02，按文件名覆盖
GPX_DATUM = "wgs"
DATUM_OVERRIDES = {"20261129": "gcj", "20261205": "gcj"}

# 城市判定：离哪个锚点最近（120 km 内）就算哪座城
CITY_ANCHORS = {"长沙": (28.20, 112.98), "成都": (30.66, 104.07)}

PALETTE = ["#FF3B30", "#007AFF", "#34C759", "#FF9500", "#AF52DE", "#00C7BE",
           "#FF2D55", "#5856D6", "#A2845E", "#8E8E93", "#FFCC00", "#5AC8FA"]


def classify_city(lat, lng):
    best, best_d = "其他", 1e18
    for name, anchor in CITY_ANCHORS.items():
        d = haversine((lat, lng), anchor)
        if d < best_d:
            best, best_d = name, d
    return best if best_d < 120000 else "其他"


# ---------------------------------------------------------------- 坐标转换
def _delta(lat, lng):
    """GCJ-02 相对 WGS-84 的偏移量（度）"""
    def d_lat(x, y):
        r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
        r += (20 * math.sin(6 * x * math.pi) + 20 * math.sin(2 * x * math.pi)) * 2 / 3
        r += (20 * math.sin(y * math.pi) + 40 * math.sin(y / 3 * math.pi)) * 2 / 3
        r += (160 * math.sin(y / 12 * math.pi) + 320 * math.sin(y * math.pi / 30)) * 2 / 3
        return r

    def d_lng(x, y):
        r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
        r += (20 * math.sin(6 * x * math.pi) + 20 * math.sin(2 * x * math.pi)) * 2 / 3
        r += (20 * math.sin(x * math.pi) + 40 * math.sin(x / 3 * math.pi)) * 2 / 3
        r += (150 * math.sin(x / 12 * math.pi) + 300 * math.sin(x / 30 * math.pi)) * 2 / 3
        return r

    a = 6378245.0
    ee = 0.00669342162296594323
    la = d_lat(lng - 105, lat - 35)
    lo = d_lng(lng - 105, lat - 35)
    rad = lat / 180 * math.pi
    m = 1 - ee * math.sin(rad) ** 2
    s = math.sqrt(m)
    la = (la * 180) / ((a * (1 - ee)) / (m * s) * math.pi)
    lo = (lo * 180) / (a / s * math.cos(rad) * math.pi)
    return la, lo


def wgs2gcj(lat, lng):
    la, lo = _delta(lat, lng)
    return lat + la, lng + lo


def gcj2wgs(lat, lng):
    la, lo = _delta(lat, lng)
    la2, lo2 = _delta(lat - la, lng - lo)      # 一次逼近，误差约 2 m
    return lat - la2, lng - lo2


def haversine(a, b):
    r = 6371000.0
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def valid(lat, lng):
    return (73.66 < lng < 135.05 and 3.86 < lat < 53.55
            and not (abs(lat) < 0.001 and abs(lng) < 0.001))


# ---------------------------------------------------------------- 读取
def read_fit(path):
    pts, sess = [], {}
    ff = FitFile(path)
    for rec in ff.get_messages("record"):
        v = {f.name: f.value for f in rec}
        la, lo = v.get("position_lat"), v.get("position_long")
        if la is None or lo is None:
            continue
        la, lo = la * SEMI, lo * SEMI
        if not valid(la, lo):
            continue
        pts.append((v.get("timestamp"), la, lo, v.get("enhanced_altitude"),
                    v.get("enhanced_speed"), v.get("heart_rate")))
    for m in ff.get_messages("session"):
        for f in m:
            sess[f.name] = f.value
    return pts, sess


def read_gpx(path):
    """返回与 FIT 相同的点位结构；速度由相邻点推算"""
    root = ET.parse(path).getroot()
    nodes = root.findall(".//{*}trkpt") or root.findall(".//{*}rtept")
    raw = []
    for n in nodes:
        try:
            la, lo = float(n.attrib["lat"]), float(n.attrib["lon"])
        except (KeyError, ValueError):
            continue
        if not valid(la, lo):
            continue
        ele = n.find("{*}ele")
        tim = n.find("{*}time")
        ts = None
        if tim is not None and tim.text:
            ts = dt.datetime.strptime(tim.text.strip()[:19], "%Y-%m-%dT%H:%M:%S")
        raw.append([ts, la, lo, float(ele.text) if ele is not None else None])
    pts = []
    for i, p in enumerate(raw):
        spd = None
        if i and p[0] and raw[i - 1][0]:
            gap = (p[0] - raw[i - 1][0]).total_seconds()
            if 0 < gap <= 30:
                spd = haversine(raw[i - 1][1:3], p[1:3]) / gap
        pts.append((p[0], p[1], p[2], p[3], spd, None))
    return pts, {}


# ---------------------------------------------------------------- 组装
def make_track(path, datum, index):
    if path.lower().endswith(".fit"):
        pts, sess = read_fit(path)
    else:
        pts, sess = read_gpx(path)

    if len(pts) < 2:
        return None

    start = sess.get("start_time") or pts[0][0]
    if start is None:                       # 没有时间戳的 GPX：退回文件修改时间
        start = dt.datetime.fromtimestamp(os.path.getmtime(path), dt.timezone.utc).replace(tzinfo=None)
    local = start.replace(tzinfo=dt.timezone.utc).astimezone(TZ)
    dur = float(sess.get("total_timer_time") or 0)
    dist = float(sess.get("total_distance") or 0)

    if not dur:                                   # GPX：末点 - 首点
        last_ts = max((p[0] for p in pts if p[0]), default=None)
        if last_ts and pts[0][0]:
            dur = (last_ts - pts[0][0]).total_seconds()
    if dist <= 0:
        dist = sum(haversine(pts[i][1:3], pts[i + 1][1:3]) for i in range(len(pts) - 1))
    ascent = sess.get("total_ascent")
    if ascent is None:
        ascent = 0.0
        for a, b in zip(pts, pts[1:]):
            if a[3] is not None and b[3] is not None and b[3] > a[3]:
                ascent += b[3] - a[3]

    move = 0.0
    for a, b in zip(pts, pts[1:]):
        if a[0] and b[0] and (b[4] or 0) > 0.5:
            gap = (b[0] - a[0]).total_seconds()
            if 0 < gap <= 30:
                move += gap
    if move < 60:
        move = dur

    hrs = [p[5] for p in pts if p[5]]
    last_ts = max((p[0] for p in pts if p[0]), default=None)
    end = (last_ts.replace(tzinfo=dt.timezone.utc).astimezone(TZ)
           if last_ts else local + dt.timedelta(seconds=dur))

    mid = len(pts) // 2
    city = classify_city(pts[mid][1], pts[mid][2])

    return {
        "id": os.path.basename(path).rsplit(".", 1)[0],
        "file": os.path.basename(path),
        "date": local.strftime("%Y-%m-%d"),
        "md": f"{local.month}月{local.day}日 周{WEEK[local.weekday()]}",
        "start": local.strftime("%H:%M"),
        "end": end.strftime("%H:%M"),
        "year": local.year,
        "dist_m": round(dist, 1),
        "dur_s": round(dur),
        "move_s": round(move),
        "ascent_m": round(float(ascent)),
        "avg_kmh": round(dist / dur * 3.6, 1) if dur else 0,
        "mavg_kmh": round(dist / move * 3.6, 1) if move else 0,
        "avg_hr": round(sum(hrs) / len(hrs)) if hrs else None,
        "max_hr": max(hrs) if hrs else None,
        "datum": datum,
        "city": city,
        "color": PALETTE[index % len(PALETTE)],
        "pts": [[round(p[1], 5), round(p[2], 5)] for p in pts],
        "_pts": pts,
        "_start": start,
    }


def build():
    files = []
    for p in glob.glob(os.path.join(ATTACH_DIR, "**", "*.fit"), recursive=True):
        files.append((p, "wgs"))
    for p in glob.glob(os.path.join(ATTACH_DIR, "**", "*.gpx"), recursive=True):
        base = os.path.basename(p)
        datum = next((v for k, v in DATUM_OVERRIDES.items() if k in base), GPX_DATUM)
        files.append((p, datum))

    tracks = []
    for p, datum in files:
        t = make_track(p, datum, len(tracks))
        if t is None:
            print("跳过（无有效轨迹）:", os.path.basename(p))
            continue
        tracks.append(t)

    tracks.sort(key=lambda t: t["_start"])
    per_city = {}
    for i, t in enumerate(tracks):
        c = per_city.get(t["city"], 0)
        t["color"] = PALETTE[c % len(PALETTE)]
        per_city[t["city"]] = c + 1
        t["n"] = i + 1
    return tracks


def to_wgs(t):
    if t["datum"] == "wgs":
        return [p[1:3] for p in t["_pts"]]
    return [gcj2wgs(p[1], p[2]) for p in t["_pts"]]


# ---------------------------------------------------------------- 导出
def write_geojson(tracks):
    feats = []
    for t in tracks:
        feats.append({
            "type": "Feature",
            "properties": {k: t[k] for k in ("id", "date", "start", "end", "dist_m", "dur_s",
                                             "ascent_m", "avg_kmh", "mavg_kmh", "avg_hr",
                                             "color", "datum")},
            "geometry": {"type": "LineString",
                         "coordinates": [[round(lo, 6), round(la, 6)] for la, lo in to_wgs(t)]},
        })
    path = os.path.join(OUT_DIR, "rides.geojson")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": feats}, fh, ensure_ascii=False)
    return path


def write_gpx(tracks):
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<gpx version="1.1" creator="fit-merge" xmlns="http://www.topografix.com/GPX/1/1">',
           "  <metadata><name>长沙骑行轨迹合集</name></metadata>"]
    for t in tracks:
        out.append(f'  <trk><name>{t["date"]} {t["start"]} 骑行</name><type>cycling</type><trkseg>')
        for (ts, _la, _lo, ele, _spd, _hr), (wla, wlo) in zip(t["_pts"], to_wgs(t)):
            stamp = f"<time>{ts.strftime('%Y-%m-%dT%H:%M:%SZ')}</time>" if ts else ""
            e = f"<ele>{ele:.1f}</ele>" if ele is not None else ""
            out.append(f'    <trkpt lat="{wla:.6f}" lon="{wlo:.6f}">{e}{stamp}</trkpt>')
        out.append("  </trkseg></trk>")
    out.append("</gpx>")
    path = os.path.join(OUT_DIR, "tracks_merged.gpx")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out))
    return path


def write_markdown(tracks):
    total_d = sum(t["dist_m"] for t in tracks) / 1000
    total_h = sum(t["move_s"] for t in tracks) / 3600
    total_all = sum(t["dur_s"] for t in tracks) / 3600
    total_a = sum(t["ascent_m"] for t in tracks)
    lines = [
        "# 骑行轨迹汇总",
        "",
        f"共 **{len(tracks)}** 次骑行，总里程 **{total_d:.1f} km**，"
        f"骑行时间 **{total_h:.1f} 小时**（含停留的总时长 {total_all:.1f} 小时），"
        f"累计爬升 **{total_a:.0f} m**。",
        "",
    ]
    agg = {}
    for t in tracks:
        a = agg.setdefault(t["city"], {"n": 0, "d": 0.0, "h": 0.0, "a": 0.0})
        a["n"] += 1
        a["d"] += t["dist_m"] / 1000
        a["h"] += t["move_s"] / 3600
        a["a"] += t["ascent_m"]
    for city, a in sorted(agg.items(), key=lambda kv: -kv[1]["n"]):
        lines.append(f"- **{city}**：{a['n']} 次 · {a['d']:.1f} km · 骑行 {a['h']:.1f} 小时 · "
                     f"爬升 {a['a']:.0f} m")
    lines += [
        "",
        "| # | 城市 | 日期 | 开始 | 结束 | 距离 (km) | 总时长 | 骑行时长 | 均速 (km/h) | 爬升 (m) | 均心率 | 坐标系 |",
        "|---|------|------|------|------|-----------|--------|----------|-------------|----------|--------|--------|",
    ]
    for t in tracks:
        h = lambda s: f'{int(s // 3600)}h{int(s % 3600 // 60):02d}m'
        hr = f'{t["avg_hr"]} bpm' if t["avg_hr"] else "—"
        lines.append(f'| {t["n"]} | {t["city"]} | {t["date"]} | {t["start"]} | {t["end"]} | '
                     f'{t["dist_m"] / 1000:.1f} | {h(t["dur_s"])} | {h(t["move_s"])} | '
                     f'{t["mavg_kmh"]} | {t["ascent_m"]} | {hr} | {t["datum"].upper()} |')
    lines += ["",
              "轨迹文件：`tracks_merged.gpx`（已统一为 WGS-84，可导入码表 / 两步路 / Strava）",
              "地图文件：`骑行轨迹地图.html`（双击浏览器打开；可上传 FIT/GPX 继续添加）",
              "",
              "## 使用说明",
              "",
              "1. 双击 `骑行轨迹地图.html` 打开（需联网加载高德底图，其余内容全部内嵌在文件里）。",
              "2. 顶部 `全部 / 长沙 / 成都` 切换城市，地图视野、侧栏列表和四项统计会一起切换；"
              "打开时默认停在最近一次骑行所在的城市。",
              "3. 点左侧「＋ 添加轨迹」或把 `.fit` / `.gpx` 文件直接拖进页面，即可叠加新轨迹，"
              "系统按坐标自动归到对应城市；新增内容存在浏览器本地存储里，刷新不丢。",
              "4. 坐标系：FIT 一律是 WGS-84；GPX 标准也是 WGS-84，但个别 App 会导出 GCJ-02"
              "（本合集里 11-29、12-05 两份就是）。上传后若整条线偏移 300–600 m，点该行尾部的 "
              "`WGS` / `GCJ` 按钮切换即可。",
              "5. 「导出新增」可把上传的轨迹导出为 WGS-84 的 GPX，方便备份或导入其它软件。",
              ]
    path = os.path.join(OUT_DIR, "骑行轨迹汇总.md")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines))
    return path


# ---------------------------------------------------------------- 打包 HTML
def fetch_leaflet():
    cache = os.path.join(OUT_DIR, "_vendor")
    os.makedirs(cache, exist_ok=True)
    urls = {"leaflet.js": "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js",
            "leaflet.css": "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css"}
    for name, url in urls.items():
        p = os.path.join(cache, name)
        if not os.path.exists(p):
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as r:
                with open(p, "wb") as fh:
                    fh.write(r.read())
    read = lambda n: open(os.path.join(cache, n), encoding="utf-8").read()
    return read("leaflet.css"), read("leaflet.js")


def write_html(tracks):
    css, leaflet = fetch_leaflet()
    tpl = open(os.path.join(WEB_DIR, "index.html"), encoding="utf-8").read()
    fit_js = open(os.path.join(WEB_DIR, "fit.js"), encoding="utf-8").read()
    app_js = open(os.path.join(WEB_DIR, "app.js"), encoding="utf-8").read()

    data = {
        "tracks": [{k: v for k, v in t.items() if not k.startswith("_")} for t in tracks],
        "total_km": round(sum(t["dist_m"] for t in tracks) / 1000, 1),
        "total_h": round(sum(t["move_s"] for t in tracks) / 3600, 1),
        "total_m": round(sum(t["ascent_m"] for t in tracks)),
    }
    html = (tpl.replace("{{LEAFLET_CSS}}", css)
               .replace("{{LEAFLET_JS}}", leaflet)
               .replace("{{FIT_JS}}", fit_js)
               .replace("{{DATA}}", json.dumps(data, ensure_ascii=False, separators=(",", ":")))
               .replace("{{APP_JS}}", app_js))

    assert "{{" not in html, "有占位符未替换"
    out = os.path.join(OUT_DIR, "骑行轨迹地图.html")
    with open(out, "w", encoding="utf-8") as fh:
        fh.write(html)
    return out


def main():
    tracks = build()
    if not tracks:
        raise SystemExit("没有找到可用的轨迹")
    write_geojson(tracks)
    write_gpx(tracks)
    md = write_markdown(tracks)
    out = write_html(tracks)
    print(f"轨迹 {len(tracks)} 条 | 总里程 {sum(t['dist_m'] for t in tracks) / 1000:.1f} km "
          f"| 骑行 {sum(t['move_s'] for t in tracks) / 3600:.1f} h")
    print("已生成:", out, f"({os.path.getsize(out) / 1024:.0f} KB)")
    print("已生成:", md)


if __name__ == "__main__":
    main()
