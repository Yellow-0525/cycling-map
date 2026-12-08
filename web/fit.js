/* 极简 FIT 解析器（浏览器/Node 通用，无依赖）
 * 只关心骑行需要的字段：时间、经纬度、海拔、速度、心率、设备统计
 * FIT 时间戳基准：1989-12-31T00:00:00Z = unix 631065600
 */
(function (root) {
  'use strict';

  var FIT_EPOCH = 631065600;
  var SEMI = 180 / Math.pow(2, 31);

  function readValue(dv, off, bt, big) {
    switch (bt) {
      case 0x00: { var a = dv.getUint8(off); return a === 0xFF ? null : a; }          // enum
      case 0x01: { var b = dv.getInt8(off); return b === 0x7F ? null : b; }           // sint8
      case 0x02: { var c = dv.getUint8(off); return c === 0xFF ? null : c; }          // uint8
      case 0x83: { var d = dv.getInt16(off, !big); return d === 0x7FFF ? null : d; }  // sint16
      case 0x84: { var e = dv.getUint16(off, !big); return e === 0xFFFF ? null : e; } // uint16
      case 0x85: { var f = dv.getInt32(off, !big); return f === 0x7FFFFFFF ? null : f; }
      case 0x86: { var g = dv.getUint32(off, !big); return g === 0xFFFFFFFF ? null : g; }
      case 0x07: return null;                                                        // string
      case 0x88: { var h = dv.getFloat32(off, !big); return isNaN(h) ? null : h; }     // float32
      case 0x89: { var i = dv.getFloat64(off, !big); return isNaN(i) ? null : i; }     // float64
      case 0x0A: { var j = dv.getUint8(off); return j === 0 ? null : j; }             // uint8z
      case 0x8B: { var k = dv.getUint16(off, !big); return k === 0 ? null : k; }      // uint16z
      case 0x8C: { var l = dv.getUint32(off, !big); return l === 0 ? null : l; }      // uint32z
      default: return null;                                                          // byte/sint64/uint64…
    }
  }

  function parseFit(buffer) {
    var dv = new DataView(buffer);
    var hs = dv.getUint8(0);
    if (hs !== 12 && hs !== 14) throw new Error('不是 FIT 文件（头部长度异常）');
    var dataSize = dv.getUint32(4, true);
    var end = Math.min(hs + dataSize, buffer.byteLength);

    var defs = {}, pos = hs, lastTs = 0, lastOff = 0;
    var points = [], session = null, fileId = null;

    while (pos < end) {
      var h = dv.getUint8(pos++);
      var local, compressed = false, offset = 0, isDef = false, hasDev = false;

      if (h & 0x80) {                       // 压缩时间戳头
        local = h & 0x0F; compressed = true; offset = (h >> 5) & 0x07;
      } else {
        local = h & 0x0F;
        isDef = (h & 0x40) !== 0;
        hasDev = (h & 0x20) !== 0;
      }

      if (isDef) {
        pos++;                                        // reserved
        var big = dv.getUint8(pos++) === 1;
        var global = dv.getUint16(pos, !big); pos += 2;
        var n = dv.getUint8(pos++);
        var fields = [], sizes = 0;
        for (var i = 0; i < n; i++) {
          var num = dv.getUint8(pos++), size = dv.getUint8(pos++), bt = dv.getUint8(pos++);
          fields.push({ num: num, bt: bt, size: size });
          sizes += size;
        }
        var devBytes = 0;
        if (hasDev) {
          var dn = dv.getUint8(pos++);
          for (var j = 0; j < dn; j++) {
            pos += 3;
            var dsize = dv.getUint8(pos - 2);          // 3 字节：字段号 / 长度 / 索引
            devBytes += dsize;
          }
        }
        defs[local] = { big: big, global: global, fields: fields, size: sizes, dev: devBytes };
        continue;
      }

      var d = defs[local];
      if (!d) throw new Error('数据消息缺少定义（文件被截断？）');
      var rec = {}, p = pos;
      for (var k = 0; k < d.fields.length; k++) {
        var f = d.fields[k];
        var v = readValue(dv, p, f.bt, d.big);
        if (v !== null) rec[f.num] = v;
        p += f.size;
      }
      pos += d.size + d.dev;

      if (d.global === 20) {                            // record
        var ts = null;
        if (compressed) {
          var delta = offset - lastOff;
          if (delta < 0) delta += 32;
          lastTs = lastTs + delta; lastOff = offset; ts = lastTs;
        } else if (rec[253] != null) {
          ts = rec[253] + FIT_EPOCH; lastTs = ts; lastOff = ts & 0x1F;
        }
        var lat = rec[0] != null ? rec[0] * SEMI : null;
        var lon = rec[1] != null ? rec[1] * SEMI : null;
        var alt = rec[78] != null ? rec[78] / 5 - 500
                : (rec[2] != null ? rec[2] / 5 - 500 : null);
        var spd = rec[73] != null ? rec[73] / 1000
                : (rec[6] != null ? rec[6] / 1000 : null);
        points.push({ ts: ts, lat: lat, lon: lon, ele: alt, speed: spd, hr: rec[3] != null ? rec[3] : null });
      } else if (d.global === 18) {                     // session
        session = {
          start: rec[2] != null ? rec[2] + FIT_EPOCH : null,
          distance: rec[9] != null ? rec[9] / 100 : null,
          ascent: rec[22] != null ? rec[22] : null,
          timer: rec[8] != null ? rec[8] / 1000 : null,
          elapsed: rec[7] != null ? rec[7] / 1000 : null
        };
      } else if (d.global === 0) {                      // file_id
        fileId = { serial: rec[3] || null };
      }
      if (pos > end) break;
    }
    return { points: points, session: session, fileId: fileId };
  }

  root.parseFit = parseFit;
})(typeof globalThis !== 'undefined' ? globalThis : this);
