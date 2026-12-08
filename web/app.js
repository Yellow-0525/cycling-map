/* 骑行轨迹地图 · 交互与上传逻辑 */
(function () {
  'use strict';

  var DATA = window.RIDE_DATA;
  var PI = Math.PI, AXIS = 6378245.0, EE = 0.00669342162296594323;
  var PALETTE = ['#FF3B30', '#007AFF', '#34C759', '#FF9500', '#AF52DE', '#00C7BE',
                 '#FF2D55', '#5856D6', '#A2845E', '#8E8E93', '#FFCC00', '#5AC8FA'];
  var STORE_KEY = 'rideMap.custom.v1';
  var WEEK = ['日', '一', '二', '三', '四', '五', '六'];

  /* ---------- GCJ-02 转换 ---------- */
  function outside(lat, lng) { return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55); }
  function dLat(x, y) {
    var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
    return r;
  }
  function dLng(x, y) {
    var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
    return r;
  }
  function delta(lat, lng) {
    var la = dLat(lng - 105, lat - 35), lo = dLng(lng - 105, lat - 35);
    var rad = lat / 180 * PI, m = Math.sin(rad);
    m = 1 - EE * m * m;
    var s = Math.sqrt(m);
    la = (la * 180) / ((AXIS * (1 - EE)) / (m * s) * PI);
    lo = (lo * 180) / (AXIS / s * Math.cos(rad) * PI);
    return [la, lo];
  }
  function wgs2gcj(lat, lng) {
    if (outside(lat, lng)) return [lat, lng];
    var d = delta(lat, lng);
    return [lat + d[0], lng + d[1]];
  }
  function gcj2wgs(lat, lng) {
    var d = delta(lat, lng);                 // 一次逼近，误差 ~2 m
    var d2 = delta(lat - d[0], lng - d[1]);
    return [lat - d2[0], lng - d2[1]];
  }

  /* ---------- 工具 ---------- */
  function haversine(a, b) {
    var r = 6371000, p1 = a[0] * PI / 180, p2 = b[0] * PI / 180;
    var dp = p2 - p1, dl = (b[1] - a[1]) * PI / 180;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) +
            Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * r * Math.asin(Math.sqrt(h));
  }
  function localParts(sec) {
    var d = new Date((sec + 8 * 3600) * 1000);      // 固定按东八区展示
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return {
      year: d.getUTCFullYear(),
      date: d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()),
      md: (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日 周' + WEEK[d.getUTCDay()],
      hm: pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes())
    };
  }
  function dur(s) {
    if (!s) return '—';
    var h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h ? h + ' 小时 ' + m + ' 分' : m + ' 分';
  }
  function toast(msg, bad) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.className = ''; }, 3200);
  }

  /* ---------- 统计 ---------- */
  function computeStats(raw) {
    var pts = raw.filter(function (p) {
      return p.lat != null && p.lon != null && Math.abs(p.lat) > 0.001 && Math.abs(p.lon) > 0.001;
    });
    if (pts.length < 2) return null;
    var dist = 0, move = 0, ascent = 0, hrs = [], hrMax = 0;
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i];
      var seg = haversine([a.lat, a.lon], [b.lat, b.lon]);
      dist += seg;
      var dt = (a.ts && b.ts) ? (b.ts - a.ts) : 0;
      var spd = b.speed != null ? b.speed : (dt > 0 ? seg / dt : 0);
      if (btw(dt) && spd > 0.5) move += dt;
      if (a.ele != null && b.ele != null && b.ele > a.ele) ascent += b.ele - a.ele;
    }
    pts.forEach(function (p) {
      if (p.hr != null) { hrs.push(p.hr); if (p.hr > hrMax) hrMax = p.hr; }
    });
    var t0 = pts[0].ts, t1 = pts[pts.length - 1].ts;
    var total = (t0 && t1) ? (t1 - t0) : 0;
    if (move < 60) move = total;
    return {
      dist_m: Math.round(dist), dur_s: Math.round(total), move_s: Math.round(move),
      ascent_m: Math.round(ascent),
      mavg_kmh: move > 0 ? +(dist / move * 3.6).toFixed(1) : 0,
      avg_hr: hrs.length ? Math.round(hrs.reduce(function (x, y) { return x + y; }, 0) / hrs.length) : null,
      max_hr: hrMax || null, t0: t0, t1: t1
    };
  }
  function btw(dt) { return dt > 0 && dt <= 30; }

  /* 新上传的轨迹按最近的城市锚点归类 */
  var CITY_ANCHORS = { '长沙': [28.20, 112.98], '成都': [30.66, 104.07] };
  function classifyCity(pts) {
    var p = pts[Math.floor(pts.length / 2)];
    var best = '其他', bd = Infinity;
    for (var k in CITY_ANCHORS) {
      var d = haversine(p, CITY_ANCHORS[k]);
      if (d < bd) { bd = d; best = k; }
    }
    return bd < 120000 ? best : '其他';
  }

  /* ---------- 地图 ---------- */
  var map = L.map('map', { zoomControl: false, preferCanvas: true, zoomSnap: 0.5 });
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

  var gaodeVec = L.tileLayer(
    'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
    { subdomains: '1234', maxZoom: 18, attribution: '&copy; 高德地图' }).addTo(map);
  var gaodeSat = L.tileLayer(
    'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
    { subdomains: '1234', maxZoom: 18, attribution: '&copy; 高德地图' });

  document.querySelectorAll('#switcher button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('#switcher button').forEach(function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      if (b.dataset.b === 'sat') { map.removeLayer(gaodeVec); gaodeSat.addTo(map); }
      else { map.removeLayer(gaodeSat); gaodeVec.addTo(map); }
    });
  });

  /* ---------- 轨迹状态 ---------- */
  var tracks = [];

  /* 优先用未被占用的调色板颜色，用完则按黄金角生成新色，避免撞色 */
  function nextColor() {
    for (var i = 0; i < PALETTE.length; i++) {
      if (!tracks.some(function (t) { return t.color === PALETTE[i]; })) return PALETTE[i];
    }
    return 'hsl(' + Math.round((tracks.length * 137.508) % 360) + ',82%,42%)';
  }

  function displayPts(t) {
    if (t.datum === 'gcj') return t.pts;
    return t.pts.map(function (p) { return wgs2gcj(p[0], p[1]); });
  }

  function popupHtml(t) {
    var rows = [
      ['城市', cityOf(t)],
      ['时间', t.start + ' – ' + t.end],
      ['距离', (t.dist_m / 1000).toFixed(2) + ' km'],
      ['总时长', dur(t.dur_s)],
      ['骑行时长', dur(t.move_s)],
      ['均速', t.mavg_kmh + ' km/h'],
      ['爬升', t.ascent_m + ' m']
    ];
    if (t.avg_hr) rows.push(['心率', t.avg_hr + ' / ' + t.max_hr + ' bpm']);
    rows.push(['坐标', t.datum === 'gcj' ? 'GCJ-02（高德）' : 'WGS-84']);
    return '<div class="pop"><h3><i class="dot" style="background:' + t.color + '"></i>' +
      (t.md || t.name) + '</h3>' +
      rows.map(function (r) {
        return '<div class="r"><span>' + r[0] + '</span><b>' + r[1] + '</b></div>';
      }).join('') + '</div>';
  }

  function addTrack(t, silent) {
    if (!t.color) t.color = nextColor();
    t.g = displayPts(t);
    t.halo = L.polyline(t.g, { color: '#fff', weight: 7, opacity: 0.55, interactive: false });
    t.line = L.polyline(t.g, {
      color: t.color, weight: 4, opacity: 0.95, lineJoin: 'round', lineCap: 'round'
    }).bindPopup(popupHtml(t), { maxWidth: 290 });
    t.group = L.layerGroup([t.halo, t.line]).addTo(map);
    tracks.push(t);
    renderRow(t);
    recalc();
    if (!silent) { map.fitBounds(L.latLngBounds(t.g), { padding: [50, 50] }); t.line.openPopup(); }
  }

  function dropTrack(t) {
    map.removeLayer(t.group);
    tracks = tracks.filter(function (x) { return x !== t; });
    if (t.row && t.row.parentNode) t.row.parentNode.removeChild(t.row);
    renderCities();
    applyFilter();
  }

  /* ---------- 侧栏 ---------- */
  var list = document.getElementById('list');

  function renderRow(t) {
    var li = document.createElement('li');
    var custom = t.custom;
    li.innerHTML =
      '<label class="row"><input type="checkbox" checked>' +
      '<i class="chip" style="background:' + t.color + '"></i>' +
      '<span class="txt"><b>' + (t.md || t.name) + '</b><small>' +
      (t.year || '') + (t.start ? ' · ' + t.start : '') + ' · ' +
      (t.dist_m / 1000).toFixed(1) + ' km' +
      (t.mavg_kmh ? ' · ' + t.mavg_kmh + ' km/h' : '') + '</small></span></label>' +
      '<button class="ico" data-act="loc" title="定位">◎</button>' +
      (custom ? '<button class="ico" data-act="datum" title="坐标系：点击切换 WGS-84 / GCJ-02">' +
                (t.datum === 'gcj' ? 'GCJ' : 'WGS') + '</button>' +
                '<button class="ico del" data-act="del" title="删除">✕</button>' : '');

    var box = li.querySelector('input');
    box.addEventListener('change', function () {
      li.classList.toggle('off', !box.checked);
      if (box.checked) t.group.addTo(map); else map.removeLayer(t.group);
    });
    li.querySelector('[data-act="loc"]').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      if (!box.checked) { box.checked = true; box.dispatchEvent(new Event('change')); }
      map.fitBounds(L.latLngBounds(t.g), { padding: [50, 50] });
      t.line.openPopup();
    });
    var dbtn = li.querySelector('[data-act="datum"]');
    if (dbtn) dbtn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      t.datum = t.datum === 'gcj' ? 'wgs' : 'gcj';
      dbtn.textContent = t.datum === 'gcj' ? 'GCJ' : 'WGS';
      t.g = displayPts(t);
      t.line.setLatLngs(t.g); t.halo.setLatLngs(t.g);
      t.line.setPopupContent(popupHtml(t));
      saveStore();
      toast('坐标系已切换为 ' + (t.datum === 'gcj' ? 'GCJ-02' : 'WGS-84') + '，看是否压线');
    });
    var x = li.querySelector('[data-act="del"]');
    if (x) x.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      dropTrack(t); saveStore(); toast('已删除「' + (t.md || t.name) + '」');
    });

    t.row = li;
    t.box = box;
    list.appendChild(li);
  }

  /* ---------- 城市筛选 ---------- */
  var state = { city: '全部' };

  function cityOf(t) { return t.city || '其他'; }

  function visibleTracks() {
    if (state.city === '全部') return tracks;
    return tracks.filter(function (t) { return cityOf(t) === state.city; });
  }

  function renderCities() {
    var box = document.getElementById('cities');
    var names = ['全部'];
    tracks.forEach(function (t) {
      var c = cityOf(t);
      if (names.indexOf(c) < 0) names.push(c);
    });
    box.innerHTML = '';
    names.forEach(function (n) {
      var b = document.createElement('button');
      b.textContent = n;
      if (n === state.city) b.className = 'on';
      b.addEventListener('click', function () { switchCity(n); });
      box.appendChild(b);
    });
    if (names.indexOf(state.city) < 0) { state.city = '全部'; renderCities(); }
  }

  function switchCity(name) {
    state.city = name;
    renderCities();
    applyFilter();
    fitVisible();
  }

  /* 按当前城市显示/隐藏图层与列表行，不改动各自的勾选状态 */
  function applyFilter() {
    tracks.forEach(function (t) {
      var show = state.city === '全部' || cityOf(t) === state.city;
      if (show && t.box.checked) {
        if (!map.hasLayer(t.group)) t.group.addTo(map);
      } else if (map.hasLayer(t.group)) {
        map.removeLayer(t.group);
      }
      if (t.row) t.row.style.display = show ? '' : 'none';
    });
    recalc();
  }

  function fitVisible() {
    var vis = visibleTracks();
    if (!vis.length) return;
    var b = L.latLngBounds([]);
    vis.forEach(function (t) { b.extend(L.latLngBounds(t.g)); });
    map.fitBounds(b, { padding: [40, 40] });
  }

  function recalc() {
    var vis = visibleTracks();
    var km = 0, h = 0, m = 0;
    vis.forEach(function (t) { km += t.dist_m / 1000; h += t.move_s / 3600; m += t.ascent_m; });
    document.getElementById('k-count').textContent = vis.length;
    document.getElementById('k-km').textContent = km.toFixed(0) + ' km';
    document.getElementById('k-h').textContent = h.toFixed(0) + ' h';
    document.getElementById('k-m').textContent = Math.round(m).toLocaleString() + ' m';
    var dates = vis.map(function (t) { return t.date || ''; }).filter(Boolean).sort();
    document.getElementById('range').textContent = dates.length
      ? dates[0] + ' — ' + dates[dates.length - 1] +
        (state.city === '全部' ? '' : ' · ' + state.city) : '';
    var exp = document.getElementById('btn-export');
    if (exp) exp.style.display = tracks.some(function (t) { return t.custom; }) ? '' : 'none';
  }

  function fitAll() { fitVisible(); }

  /* ---------- 解析上传文件 ---------- */
  function fitToTrack(buf, name) {
    var r = parseFit(buf);
    var s = r.session || {};
    // 只保留有 GPS 的点，否则折线里会混入 null 坐标
    var gps = r.points.filter(function (p) { return p.lat != null && p.lon != null; });
    var st = computeStats(gps);
    if (!st) return null;
    if (s.distance) st.dist_m = Math.round(s.distance);     // 设备统计更准
    if (s.ascent != null) st.ascent_m = Math.round(s.ascent);
    return trackFrom(st, gps.map(function (p) { return [p.lat, p.lon]; }), name, 'wgs', gps);
  }

  function gpxToTrack(text, name) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('GPX 格式有误');
    var nodes = doc.getElementsByTagNameNS('*', 'trkpt');
    if (!nodes.length) nodes = doc.getElementsByTagNameNS('*', 'rtept');
    var raw = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var lat = parseFloat(n.getAttribute('lat')), lon = parseFloat(n.getAttribute('lon'));
      if (!isFinite(lat) || !isFinite(lon)) continue;
      var eleN = n.getElementsByTagNameNS('*', 'ele')[0];
      var tN = n.getElementsByTagNameNS('*', 'time')[0];
      var ts = tN ? Date.parse(tN.textContent.trim()) / 1000 : NaN;
      raw.push({ lat: lat, lon: lon, ele: eleN ? parseFloat(eleN.textContent) : null,
                 ts: isFinite(ts) ? ts : null, speed: null, hr: null });
    }
    var st = computeStats(raw);
    if (!st) return null;
    // GPX 规范是 WGS-84；个别 App 导出 GCJ-02 时用行尾按钮切换
    return trackFrom(st, raw.map(function (p) { return [p.lat, p.lon]; }), name, 'wgs', raw);
  }

  function trackFrom(st, pts, name, datum, raw) {
    var lp = st.t0 ? localParts(st.t0) : null;
    var le = st.t1 ? localParts(st.t1) : null;
    return {
      id: 'u' + Date.now() + Math.random().toString(16).slice(2, 6),
      name: name.replace(/\.(fit|gpx)$/i, ''),
      city: classifyCity(pts),
      date: lp ? lp.date : '',
      md: lp ? lp.md : name.replace(/\.(fit|gpx)$/i, ''),
      year: lp ? lp.year : '',
      start: lp ? lp.hm : '--:--',
      end: le ? le.hm : '--:--',
      dist_m: st.dist_m, dur_s: st.dur_s, move_s: st.move_s, ascent_m: st.ascent_m,
      mavg_kmh: st.mavg_kmh, avg_hr: st.avg_hr, max_hr: st.max_hr,
      datum: datum, pts: pts, raw: raw, custom: true
    };
  }

  function handleFiles(files) {
    Array.prototype.forEach.call(files, function (f) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var track = null;
          if (/\.fit$/i.test(f.name)) {
            track = fitToTrack(reader.result, f.name);
          } else {
            var text = new TextDecoder('utf-8').decode(reader.result);
            if (/^\s*</.test(text)) track = gpxToTrack(text, f.name);
            else if (text.indexOf('.FIT') > 0 || text.charCodeAt(0) === 14 || text.charCodeAt(0) === 12) {
              track = fitToTrack(reader.result, f.name);
            }
          }
          if (!track) { toast('「' + f.name + '」没有可用的 GPS 轨迹', true); return; }
          addTrack(track, true);
          if (state.city !== '全部' && track.city !== state.city) state.city = track.city;
          renderCities();
          applyFilter();
          map.fitBounds(L.latLngBounds(track.g), { padding: [50, 50] });
          saveStore();
          toast('已添加「' + track.name + '」· ' + track.city + '，偏了就点行尾 WGS/GCJ 切换');
        } catch (e) {
          console.error('[上传]', f.name, e);
          toast('「' + f.name + '」解析失败：' + e.message, true);
        }
      };
      reader.readAsArrayBuffer(f);
    });
  }

  /* ---------- 本地保存 ---------- */
  function saveStore() {
    try {
      var data = tracks.filter(function (t) { return t.custom; }).map(function (t) {
        return {
          name: t.name, datum: t.datum, color: t.color, city: t.city, pts: t.pts,
          raw: t.raw ? t.raw.map(function (p) {
            return [p.lat, p.lon, p.ts, p.ele, p.speed, p.hr];
          }) : null
        };
      });
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch (e) { toast('本地存储不可用，刷新后新增轨迹会丢失', true); }
  }

  function restoreStore() {
    var data;
    try { data = JSON.parse(localStorage.getItem(STORE_KEY) || '[]'); } catch (e) { return; }
    if (!data || !data.length) return;
    data.forEach(function (d) {
      var raw = (d.raw || []).map(function (a) {
        return { lat: a[0], lon: a[1], ts: a[2], ele: a[3], speed: a[4], hr: a[5] };
      });
      var st = computeStats(raw.length ? raw : d.pts.map(function (p) {
        return { lat: p[0], lon: p[1], ts: null, ele: null, speed: null, hr: null };
      }));
      if (!st) return;
      var t = trackFrom(st, d.pts, d.name, d.datum, raw);
      if (d.city) t.city = d.city;
      if (d.color) t.color = d.color;
      addTrack(t, true);
    });
  }

  /* ---------- 导出 ---------- */
  function exportGPX() {
    var out = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="ride-map" xmlns="http://www.topografix.com/GPX/1/1">'];
    tracks.filter(function (t) { return t.custom; }).forEach(function (t) {
      out.push('<trk><name>' + t.name + '</name><type>cycling</type><trkseg>');
      var src = t.raw && t.raw.length ? t.raw : t.pts.map(function (p) {
        return { lat: p[0], lon: p[1], ts: null, ele: null };
      });
      src.forEach(function (p) {
        var q = t.datum === 'gcj' ? gcj2wgs(p.lat, p.lon) : [p.lat, p.lon];
        var inner = (p.ele != null ? '<ele>' + (Math.round(p.ele * 10) / 10) + '</ele>' : '') +
          (p.ts ? '<time>' + new Date(p.ts * 1000).toISOString() + '</time>' : '');
        out.push('<trkpt lat="' + q[0].toFixed(6) + '" lon="' + q[1].toFixed(6) + '">' + inner + '</trkpt>');
      });
      out.push('</trkseg></trk>');
    });
    out.push('</gpx>');
    var blob = new Blob([out.join('\n')], { type: 'application/gpx+xml' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '新增骑行轨迹.gpx';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    toast('已导出新增轨迹（WGS-84）');
  }

  /* ---------- 启动 ---------- */
  DATA.tracks.forEach(function (t) { t.custom = false; t.datum = t.datum || 'wgs'; addTrack(t, true); });
  restoreStore();
  // 默认落在最近一次骑行所在的城市，避免一上来就是全国视角
  if (tracks.length) state.city = cityOf(tracks[tracks.length - 1]);
  renderCities();
  applyFilter();
  fitAll();

  var picker = document.getElementById('file-input');
  document.getElementById('btn-add').onclick = function () { picker.click(); };
  picker.onchange = function () { handleFiles(picker.files); picker.value = ''; };
  document.getElementById('btn-all').onclick = function () {
    tracks.forEach(function (t) { t.box.checked = true; t.box.dispatchEvent(new Event('change')); });
  };
  document.getElementById('btn-none').onclick = function () {
    tracks.forEach(function (t) { t.box.checked = false; t.box.dispatchEvent(new Event('change')); });
  };
  document.getElementById('btn-fit').onclick = fitAll;
  document.getElementById('btn-export').onclick = exportGPX;

  var app = document.getElementById('app');
  ['dragenter', 'dragover'].forEach(function (ev) {
    app.addEventListener(ev, function (e) {
      e.preventDefault(); document.getElementById('drop').classList.add('show');
    });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    app.addEventListener(ev, function (e) {
      e.preventDefault();
      if (ev === 'dragleave' && e.target !== app) return;
      document.getElementById('drop').classList.remove('show');
    });
  });
  app.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
  });

  var side = document.getElementById('side');
  document.getElementById('toggle').onclick = function () { side.classList.toggle('open'); };

  // 供自动化测试/外部脚本调用：__addFiles([File, File…])
  window.__addFiles = handleFiles;
})();
