// 一頁式事件報告：window.openEventReport(警示) → 頁面內的 A4 報告，可列印／存成 PDF、下載成單一 HTML。
// 用 app.js 的資料與函式，不另外載入東西，離線也能用。「判定當下已知」和「事後得知」分開寫，不把回放才知道的事寫成當時的依據。
(() => {
  const COLORS = { deviation: '#c2410c', ais_gap: '#dc2626', loiter: '#7e22ce' };
  const CODE = { deviation: 'DEV', ais_gap: 'GAP', loiter: 'LOI' };
  const BEFORE_S = 5400, AFTER_S = 3600, PAGE = '@page { size: A4 portrait; margin: 0 }';
  let root = null, back = null;

  const views = () => (typeof AREA_VIEW === 'undefined' ? {} : AREA_VIEW);
  const utc = (t) => `${new Date(t0ms + t * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const tw = (t) => `${new Date(t0ms + (t + 28800) * 1000).toISOString().slice(5, 16).replace('T', ' ')}`;
  const km = (m) => (m / 1000).toFixed(m < 10000 ? 1 : 0);
  const pct = (x) => Math.round(x * 100);
  const ll = (lat, lon) => `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`;
  const tripsOf = (a) => D.trips.filter((d) => d.m === a.m).sort((x, y) => x.t[0] - y.t[0]);
  const list = (xs) => `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;

  // 有些函式看的是重播時刻（state.t）；報告要的是判定那一刻的內容，算完立刻還原
  function atDetection(a, fn) {
    const t = state.t;
    state.t = a.td;
    try { return fn(); } finally { state.t = t; }
  }

  // 航跡在 [t0, t1] 之間的部分；訊號中斷會分成好幾段，不把中斷處連起來
  function pathsIn(a, t0, t1) {
    return tripsOf(a).map((d) => {
      const s = Math.max(t0, d.t[0]), e = Math.min(t1, d.t[d.t.length - 1]);
      if (s >= e) return [];
      const mid = d.p.filter((_, i) => d.t[i] > s && d.t[i] < e);
      return [positionAt(d, s).pos, ...mid, positionAt(d, e).pos];
    }).filter((p) => p.length > 1);
  }

  // 事件開始前最後一次發布的融合預測（5／15／30 分鐘）
  function lastPrediction(a) {
    const pr = D.preds[a.m], i = pr ? lowerBound(pr.t, a.ts) : -1;
    if (i < 0 || a.ts - pr.t[i] > 600) return null;
    const n = D.meta.horizons.length, pts = [];
    D.meta.horizons.forEach((h, j) => { if (h <= 30 && pr.p[i * n + j]) pts.push({ h, p: pr.p[i * n + j], r: pr.r[i * n + j] || 0 }); });
    return pts.length ? { t: pr.t[i], pts } : null;
  }

  function facts(a) {
    const d = a.d || {}, now = [], later = [];
    if (a.type === 'deviation') {
      if (d.detected_ratio != null) now.push(`實際位置偏離預期航程 ${pct(d.detected_ratio)}%，超過這艘船當時的門檻 ${pct(d.threshold_ratio)}%（連續 3 筆）`);
      // 升級過的警示，航速與轉向是「升級當下」重算的值，不是第一次判定時的依據
      const esc1 = a.esc != null && a.esc > a.td;
      const move = [d.turn_deg != null && `航向改變 ${Math.round(d.turn_deg)} 度`, d.speed_ratio != null && `航速為原本的 ${pct(d.speed_ratio)}%`].filter(Boolean).join('，');
      if (move && !esc1) now.push(move);
      if (d.peak_ratio > d.detected_ratio) later.push(`偏離最大達到 ${pct(d.peak_ratio)}%`);
      if (esc1) later.push(`${clock(a.esc)} UTC 升級為高優先（風險 ${d.risk}）：${move || '明顯減速或掉頭'}`);
    } else if (a.type === 'ais_gap') {
      now.push(`航行中訊號消失，到判定時已連續 ${Math.round((a.td - a.ts) / 60)} 分鐘沒有任何回報`);
      now.push(d.receiver_outage ? `同一時間另有 ${d.silent_together} 艘船失聯，較可能是接收站斷訊`
        : `同一時間沒有多艘船一起失聯（另有 ${d.silent_together || 0} 艘），不像接收站斷訊`);
      later.push(d.resumed === false ? `到資料結束都沒有再回報（共 ${Math.round(d.gap_min)} 分鐘）` : `${clock(a.te)} UTC 恢復訊號，共中斷 ${Math.round(d.gap_min)} 分鐘`);
      if (d.neighbor_reports != null) later.push(`整段中斷期間附近他船共 ${d.neighbor_reports.toLocaleString('en-US')} 筆回報${d.neighbor_reports ? '，該處有訊號涵蓋' : ''}`);
      if (d.resume_distance_km != null) later.push(`恢復位置距最後位置 ${Math.round(d.resume_distance_km)} 公里`);
    } else {
      now.push(`在「${d.zone}」內低速（不到 2 節）停留滿 ${Math.round((a.td - a.ts) / 60)} 分鐘`);
      later.push(`總共停留 ${Math.round(d.duration_min)} 分鐘（到 ${clock(a.te)} UTC）`);
    }
    if (d.vessel_class) now.push(`${d.vessel_class}，位置在${d.near_port ? '港區或錨地' : '外海'}`);
    return { now, later };
  }

  function timeline(a, s) {
    const rows = [[a.ts, { deviation: '開始偏離預測', ais_gap: '最後一次收到 AIS 回報', loiter: '開始低速停留' }[a.type]],
      [a.td, '系統判定並發出警示']];
    if (s) rows.push([s.t, `建議 SAR 取像：${s.label}（示範軌道）`]);
    return `<table class="er-line">${rows.map(([t, x]) => `<tr><td>${clock(t)}</td><td>${esc(x)}</td></tr>`).join('')}</table>`;
  }

  function mapSvg(a, s, W, H) {
    const before = pathsIn(a, a.ts - BEFORE_S, a.td), after = pathsIn(a, a.td, Math.min(a.td + AFTER_S, D.meta.duration));
    const pred = lastPrediction(a), kx = Math.cos((a.lat * Math.PI) / 180) * 111320, ky = 110540;
    const xy = (p) => [(p[0] - a.lon) * kx, -(p[1] - a.lat) * ky]; // 以警示位置為原點的公尺座標，向下為正
    // 範圍：航跡、預測、SAR 圓都要看得到，至少 8 公里寬
    let x0 = -4000, x1 = 4000, y0 = -2000, y1 = 2000;
    const fit = (p, r = 0) => { const [x, y] = xy(p); x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r); };
    [...before, ...after].flat().forEach((p) => fit(p));
    pred?.pts.forEach((q) => fit(q.p, q.r));
    if (s) fit(s.center, s.r);
    const k = Math.min((W - 70) / (x1 - x0), (H - 60) / (y1 - y0)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const P = (p) => { const [x, y] = xy(p); return [W / 2 + (x - cx) * k, H / 2 + (y - cy) * k]; };
    const f = (n) => n.toFixed(1), path = (pts, close) => `M${pts.map((p) => P(p).map(f).join(' ')).join('L')}${close ? 'Z' : ''}`;
    const seen = (r) => { // 外框和畫面有重疊才畫
      let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
      for (const p of r) { const [x, y] = P(p); a0 = Math.min(a0, x); a1 = Math.max(a1, x); b0 = Math.min(b0, y); b1 = Math.max(b1, y); }
      return a1 > 0 && a0 < W && b1 > 0 && b0 < H;
    };
    // 和警示標記疊在一起的預測點看不到，不畫也不列在圖例
    const [ax, ay] = P([a.lon, a.lat]);
    const dots = (pred?.pts || []).filter((q) => { const [x, y] = P(q.p); return Math.hypot(x - ax, y - ay) > 12; });
    let zone = null;
    const areas = [{ land: D.land, water: D.water }, ...(D.areaLand || [])];
    const rings = (key) => areas.flatMap((A) => A[key] || []).filter(seen).map((r) => path(r, true)).join('');
    const label = (x, y, t, col, anchor = 'start', size = 12) =>
      `<text x="${f(Math.max(6, Math.min(W - 6, x)))}" y="${f(Math.max(14, Math.min(H - 6, y)))}" text-anchor="${anchor}" font-size="${size}" font-weight="700" fill="${col}" stroke="#fff" stroke-width="3" paint-order="stroke">${esc(t)}</text>`;
    let o = `<rect width="${W}" height="${H}" fill="#dbeafe"/><path d="${rings('land')}" fill="#e7e5e4" stroke="#a8a29e" stroke-width=".8"/><path d="${rings('water')}" fill="#dbeafe"/>`;
    for (const z of D.zones || []) for (const r of z.rings) if (seen(r)) {
      zone = zone || z;
      o += `<path d="${path(r, true)}" fill="#a855f7" fill-opacity=".14" stroke="#7e22ce" stroke-width="1.4" stroke-dasharray="5 3"/>`;
    }
    if (s) {
      const [x, y] = P(s.center);
      o += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(s.r * k)}" fill="#fb923c" fill-opacity=".2" stroke="#ea580c" stroke-width="2"/>` +
        label(x, y + s.r * k - 8, `建議 SAR 取像範圍・半徑 ${km(s.r)} 公里`, '#c2410c', 'middle');
    }
    if (dots.length) {
      for (const q of dots) { const [x, y] = P(q.p); o += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(q.r * k)}" fill="#38bdf8" fill-opacity=".13" stroke="#0284c7" stroke-opacity=".5" stroke-width=".8"/>`; }
      for (const q of dots) { const [x, y] = P(q.p); o += `<circle cx="${f(x)}" cy="${f(y)}" r="3.6" fill="#0284c7" stroke="#fff" stroke-width="1"/>`; }
    }
    for (const p of after) o += `<path d="${path(p)}" fill="none" stroke="#64748b" stroke-width="2" stroke-dasharray="3 4"/>`;
    for (const p of before) o += `<path d="${path(p)}" fill="none" stroke="#0f766e" stroke-width="2.8" stroke-linejoin="round"/>`;
    const left = ax > W * .72;
    o += `<circle cx="${f(ax)}" cy="${f(ay)}" r="9" fill="none" stroke="${COLORS[a.type]}" stroke-width="2.6"/><circle cx="${f(ax)}" cy="${f(ay)}" r="3" fill="${COLORS[a.type]}"/>` +
      label(ax + (left ? -14 : 14), ay - 10, { deviation: '偏離處', ais_gap: '最後位置', loiter: '停留位置' }[a.type] + `・${vesselName(a.m)}`, COLORS[a.type], left ? 'end' : 'start', 13);
    // 比例尺：取不超過圖寬四分之一的整數
    const max = (W / 4) / k, e = 10 ** Math.floor(Math.log10(max)), bar = [5, 2, 1].map((n) => n * e).find((n) => n <= max), bw = bar * k;
    o += `<rect x="8" y="${H - 34}" width="${f(bw + 20)}" height="26" fill="#fff" fill-opacity=".85"/><path d="M18 ${H - 18}v4h${f(bw)}v-4" fill="none" stroke="#0f172a" stroke-width="1.6"/>` +
      `<text x="${f(18 + bw / 2)}" y="${H - 20}" text-anchor="middle" font-size="11" fill="#0f172a">${bar >= 1000 ? `${bar / 1000} 公里` : `${bar} 公尺`}</text>` +
      `<g transform="translate(${W - 24} 30)"><circle r="17" fill="#fff" fill-opacity=".85"/><path d="M0 -13L5 3L0 0L-5 3Z" fill="#0f172a"/><text y="14" text-anchor="middle" font-size="11" font-weight="700" fill="#0f172a">北</text></g>`;
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="事件位置圖">${o}</svg>`, pred: dots.map((q) => q.h), zone, before: before.length > 0, after: after.length > 0 };
  }

  function simText(a) {
    if (a.area === 'taiwan') return '船舶、航跡與警示都是模擬的，不是真實事件。';
    if (a.type === 'loiter') return '船舶的停留是真實紀錄，但保護區是示範用的假設範圍，不是真實海纜位置。';
    return '異常是刻意注入真實航跡的測試案例，不是真實發生的事。';
  }

  function sheet(a) {
    const v = vinfo(a.m), s = sarSuggestion(a), sev = sevAt(a, a.td), risk = riskAt(a, a.td), { now, later } = facts(a);
    const day = new Date(t0ms + a.td * 1000).toISOString();
    const no = `SE-${day.slice(0, 10).replace(/-/g, '')}-${day.slice(11, 16).replace(':', '')}-${CODE[a.type]}-${a.m}`;
    const trip = tripsOf(a).find((d) => d.t[0] <= a.ts && a.ts <= d.t[d.t.length - 1]), at = trip && positionAt(trip, a.ts);
    const bytes = window.SBD ? atDetection(a, () => SBD.encode([sbdRecord(a)])) : null;
    const src = views()[a.area || 'socal']?.source || D.meta.source;
    const act = [];
    if (s) act.push(`請 SAR 衛星取像：${s.label} 於 ${clock(s.t)} UTC（臺灣 ${tw(s.t)}）可取像，在警示後 ${Math.round(s.wait)} 分鐘`,
      `取像中心 ${ll(s.center[1], s.center[0])}，半徑 ${km(s.r)} 公里（往任何方向估計則要 ${km(s.r0)} 公里）`,
      '影像上的目標仍需與 AIS 及其他情資比對，才能確認是不是這艘船');
    act.push({ deviation: '以 VHF 無線電聯絡船舶，確認改變航向的原因；持續追蹤後續航跡',
      ais_gap: '以 VHF 或船東管道聯絡船舶，並查其他接收站是否收得到',
      loiter: '以 VHF 聯絡船舶，確認是否下錨；必要時通知海域設施管理單位' }[a.type]);
    const mark = typeof reviews !== 'undefined' ? reviews[reviewKey(a)] : null;
    const el = document.createElement('article');
    el.className = 'er-sheet';
    el.style.setProperty('--c', COLORS[a.type]);
    el.innerHTML = `
<header class="er-head"><h1><small>海眼 SeaEye</small>海域異常事件報告</h1><div class="er-no">報告編號<b>${no}</b></div></header>
${a.sim ? `<div class="er-sim">【模擬情境】${simText(a)}</div>` : ''}
<section class="er-sum">
  <div class="er-box"><div class="er-k">警示類型（判定當下的優先度）</div><div class="er-v er-type">${TYPE_LABEL[a.type]}<span class="er-pri ${sev}">${sev === 'high' ? '高優先' : '一般'}</span></div>
    <div>判定 <b>${utc(a.td)}</b><br>臺灣時間 ${tw(a.td)}</div></div>
  <div class="er-box"><div class="er-k">船舶</div><div class="er-v">${esc(v.name || '船名不明')}</div>
    <div>MMSI ${a.m}<br>${esc([v.cls || '船型不明', v.len && `${v.len} 公尺`, at?.sog != null && `${at.sog.toFixed(1)} 節`, (at?.sog ?? 0) >= 1 && `航向 ${Math.round(at.heading)}°`].filter(Boolean).join('・'))}</div></div>
  <div class="er-box"><div class="er-k">風險分數</div><div class="er-v">${risk.risk ?? '—'}<span class="er-k"> ／ 100</span></div><div class="er-k">事件位置<br>${ll(a.lat, a.lon)}</div></div>
</section>
<div class="er-map"></div><div class="er-lg"></div>
<section class="er-cols">
  <div class="er-box"><h2>判定理由<em>判定當下已知</em></h2>${list(now)}</div>
  <div class="er-box"><h2>風險分數組成<em>判定當下已知</em></h2>${risk.reasons.length ? `<div>依警示類型給基礎分，再加減：${esc(risk.reasons.join('、'))}</div>` : '<div>沒有加減分項目</div>'}</div>
  <div class="er-box"><h2>時間線（UTC）</h2>${timeline(a, s)}</div>
  <div class="er-box er-later"><h2>後續情形<em>事後得知，非判定依據</em></h2>${later.length ? list(later) : '<div>沒有其他後續資訊</div>'}</div>
</section>
<section class="er-box er-act"><h2>建議行動</h2>${list(act)}</section>
${bytes ? `<section class="er-box"><h2>衛星短訊（Iridium SBD 格式，${bytes.length} 位元組）</h2><div class="er-hex">${SBD.hex(bytes)}</div></section>` : ''}
<section class="er-sign"><div><div class="er-k">人工覆核</div>${Object.entries({ yes: '值得關注', no: '誤報', unsure: '不確定' }).map(([k, x]) => `<span>${mark === k ? '☑' : '☐'} ${x}</span>`).join('')}</div>
  <div class="er-ln">覆核人員</div><div class="er-ln">日期時間</div></section>
<footer class="er-foot"><span class="er-note">本報告供值班人員參考，不代表該船違法。</span>資料來源：${esc(src)}。
  限制：AIS 由船舶自行發送，可能缺漏或有誤；預測範圍是 90% 估計，風險分數是可調整的經驗值；SAR 過頂時刻為示範（以 2026 年 10 月的真實軌道套用到資料日，實際使用時換成當天軌道），取像須由衛星業者排程；短訊未經真實衛星送出。
  海岸線：© OpenStreetMap contributors、Natural Earth。產生時間：${new Date().toLocaleString('zh-TW', { hour12: false })}（電腦時間）。</footer>`;
    return { el, no, s };
  }

  function drawMap(a, r) {
    // 版面排好後才知道地圖剩多高，依實際大小畫，比例才不會變形
    const box = r.el.querySelector('.er-map'), W = 720, m = mapSvg(a, r.s, W, Math.round((W * box.clientHeight) / box.clientWidth));
    box.innerHTML = m.svg;
    const lg = [];
    lg.push(m.before ? ['<i style="color:#0f766e"></i>', '判定前航跡'] : ['', '（判定前 90 分鐘沒有可畫的航跡）']);
    if (m.pred.length) lg.push(['<i class="dot" style="background:#0284c7"></i>', `事件開始前的預測（${m.pred.join('／')} 分鐘）與 90% 範圍`]);
    if (r.s) lg.push(['<i style="color:#ea580c"></i>', '建議 SAR 取像範圍']);
    if (m.zone) lg.push(['<i style="color:#7e22ce;border-top-style:dashed"></i>', m.zone.demo ? '指定海域（示範用的假設範圍）' : `指定海域：${esc(m.zone.name)}`]);
    if (m.after) lg.push(['<i style="color:#64748b;border-top-style:dashed"></i>', '判定後 1 小時航跡（事後得知）']);
    r.el.querySelector('.er-lg').innerHTML = lg.map(([i, t]) => `<span>${i}${t}</span>`).join('');
  }

  async function download(r) {
    const css = await fetch(document.querySelector('link[href*="report.css"]').href).then((x) => x.text());
    const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${r.no}</title><style>${PAGE}\nbody{margin:0;background:#e2e8f0}\n${css}</style></head><body>${r.el.outerHTML}</body></html>`;
    const link = document.createElement('a'), url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    link.href = url;
    link.download = `${r.no}.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function close() {
    if (!root) return;
    root.remove();
    root = null;
    document.title = back.title;
    back.focus?.focus?.();
  }

  window.openEventReport = (a) => {
    close();
    setPlaying(false);
    const r = sheet(a);
    back = { title: document.title, focus: document.activeElement };
    document.title = r.no; // 存成 PDF 時的預設檔名
    root = document.createElement('div');
    root.id = 'event-report';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', '事件報告');
    root.innerHTML = `<style>${PAGE}</style><div class="er-bar"><button class="er-main">列印／存成 PDF</button><button>下載 HTML</button><button>關閉（Esc）</button></div>`;
    root.appendChild(r.el);
    document.body.appendChild(root);
    drawMap(a, r);
    const [print, save, shut] = root.querySelectorAll('.er-bar button');
    print.onclick = () => window.print();
    save.onclick = () => download(r).catch(() => alert('下載失敗，請改用「列印／存成 PDF」'));
    shut.onclick = close;
    shut.focus(); // 焦點放在關閉：展示時多按一次 Enter 只會關掉報告，不會跳出列印視窗
  };

  // 報告開著時，按鍵不要傳到主程式與 demo.js（載入時就先註冊，才會排在它們前面）
  window.addEventListener('keydown', (e) => {
    if (!root) return;
    if (window.demoKeys?.has(e.code.replace('Numpad', 'Digit')) && !e.ctrlKey && !e.altKey && !e.metaKey) { close(); return; } // 展示快捷鍵：關掉報告，交給 demo.js
    e.stopImmediatePropagation();
    if (e.code === 'Escape' || (window.demoKeys && /^(Numpad)?Enter$/.test(e.code))) { e.preventDefault(); close(); }
  }, true);
})();
