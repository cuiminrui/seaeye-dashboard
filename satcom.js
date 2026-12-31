// 衛星通訊下傳（與 seaeye/satcom.py 相同格式）：把一則警示壓成 Iridium SBD 短訊的位元組。
// 標頭 'S' 'E' 版本 則數｜每則：旗標、MMSI、判定時刻、緯度、經度（×1e4，3 B）、風險、船型、航速（0.5 節）、航向（360/256）
// ｜附 SAR 時：中心緯度、經度、半徑（10 公尺）、幾分鐘後過頂、衛星代碼｜結尾 CRC-16/CCITT。
(function (root) {
  const SBD = {
    MT_MAX: 270,
    TYPES: ['', 'deviation', 'ais_gap', 'loiter'],
    CLASSES: ['fishing', 'cargo', 'tanker', 'passenger', 'tug', 'pilot', 'rescue', 'government', 'service', 'pleasure', 'other', 'unknown'],
    SATS: ['', 'sentinel1', 'iceye', 'capella'],
  };

  function crc16(bytes) {
    let crc = 0xffff;
    for (const b of bytes) {
      crc ^= b << 8;
      for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    }
    return crc;
  }

  function pushInt(out, v, n, signed) {
    let x = Math.round(v);
    if (signed && x < 0) x += 2 ** (8 * n);
    for (let i = n - 1; i >= 0; i--) out.push(Math.floor(x / 2 ** (8 * i)) % 256);
  }

  // Python 的 round() 是四捨六入五成雙，這裡比照，兩邊產生的位元組才會一樣
  function pyRound(x) {
    const f = Math.floor(x), d = x - f;
    if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
    return Math.round(x);
  }

  function encodeRecord(a) {
    const out = [];
    const flags = (SBD.TYPES.indexOf(a.type) << 5) | (a.high ? 16 : 0) | (a.sar ? 8 : 0) | (a.simulated ? 4 : 0) | (a.receiver_outage ? 2 : 0);
    out.push(flags);
    pushInt(out, a.mmsi, 4, false);
    pushInt(out, a.t, 4, false);
    pushInt(out, pyRound(a.lat * 1e4), 3, true);
    pushInt(out, pyRound(a.lon * 1e4), 3, true);
    out.push(Math.max(0, Math.min(255, Math.trunc(a.risk || 0))));
    const c = SBD.CLASSES.indexOf(a.cls);
    out.push(c >= 0 ? c : SBD.CLASSES.indexOf('unknown'));
    out.push(a.sog == null ? 255 : Math.min(254, Math.max(0, pyRound(a.sog * 2))));
    out.push(a.cog == null ? 0 : pyRound((((a.cog % 360) + 360) % 360) / 360 * 256) % 256);
    if (a.sar) {
      const s = a.sar;
      pushInt(out, pyRound(s.lat * 1e4), 3, true);
      pushInt(out, pyRound(s.lon * 1e4), 3, true);
      pushInt(out, Math.min(65535, pyRound(s.r_m / 10)), 2, false);
      pushInt(out, Math.min(65535, Math.max(0, pyRound(s.wait_min))), 2, false);
      out.push(SBD.SATS.indexOf(s.sat));
    }
    return out;
  }

  // 一則或多則警示 → 一則訊息的位元組（Uint8Array）
  SBD.encode = function (alerts) {
    const body = [0x53, 0x45, 1, alerts.length];
    for (const a of alerts) body.push(...encodeRecord(a));
    const crc = crc16(body);
    body.push(crc >> 8, crc & 0xff);
    if (body.length > SBD.MT_MAX) throw new Error('超過 SBD 下行上限');
    return Uint8Array.from(body);
  };

  // 位元組 → [警示]，與 satcom.py 的 decode() 相同；收端（receiver.html）用。CRC 不符、格式不對、長度不足都丟例外。
  // 每則另附 at：[開始, 結束)，在訊息中的位置（標示欄位用）
  SBD.decode = function (input) {
    const m = Uint8Array.from(input);
    const uint = (p, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + m[p + i]; return v; };
    const i24 = (p) => { const v = uint(p, 3); return (v >= 0x800000 ? v - 0x1000000 : v) / 1e4; };
    if (m.length < 6 || uint(m.length - 2, 2) !== crc16(m.subarray(0, -2))) throw new Error('CRC 錯誤：訊息傳輸有誤');
    if (m[0] !== 0x53 || m[1] !== 0x45 || m[2] !== 1) throw new Error('不是海眼的訊息格式');
    const out = [], end = m.length - 2;
    let p = 4;
    for (let k = 0; k < m[3]; k++) {
      const start = p, f = m[p];
      if (p + 19 > end || p + (f & 8 ? 30 : 19) > end || !SBD.TYPES[f >> 5]) throw new Error('訊息內容不完整');
      const a = {
        type: SBD.TYPES[f >> 5], high: !!(f & 16), simulated: !!(f & 4), receiver_outage: !!(f & 2),
        mmsi: uint(p + 1, 4), t: uint(p + 5, 4), lat: i24(p + 9), lon: i24(p + 12), risk: m[p + 15],
        cls: SBD.CLASSES[m[p + 16]] || 'unknown', sog: m[p + 17] === 255 ? null : m[p + 17] / 2, cog: (m[p + 18] * 360) / 256,
      };
      p += 19;
      if (f & 8) {
        const sat = SBD.SATS[m[p + 10]];
        if (sat === undefined) throw new Error('訊息內容不完整');
        a.sar = { lat: i24(p), lon: i24(p + 3), r_m: uint(p + 6, 2) * 10, wait_min: uint(p + 8, 2), sat };
        p += 11;
      }
      a.at = [start, p];
      out.push(a);
    }
    if (p !== end) throw new Error('訊息長度不符');
    return out;
  };

  SBD.hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
  SBD.crc16 = crc16;
  root.SBD = SBD;
  if (typeof module !== 'undefined') module.exports = SBD;
})(typeof window !== 'undefined' ? window : globalThis);
