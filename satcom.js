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

  SBD.hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
  SBD.crc16 = crc16;
  root.SBD = SBD;
  if (typeof module !== 'undefined') module.exports = SBD;
})(typeof window !== 'undefined' ? window : globalThis);
