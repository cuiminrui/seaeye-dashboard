# 海眼 SeaEye 儀表板

2026 衛星數位應用創新大賽（實作組）作品「海眼：衛星 AIS 船舶軌跡預測與異常航行預警系統」的展示儀表板。

- 資料（都是岸基 AIS 公開資料，用於演算法驗證）：
  - 美國南加州外海：NOAA MarineCadastre，2023-06-01～06-07
  - 美國德州墨西哥灣：NOAA MarineCadastre，2023-06-01、06-06
  - 丹麥斯卡恩：丹麥海事局（Danish Maritime Authority），2023-06-01
- 三個海域都用 2023 年 6 月整月 30 天驗證，同一組參數，平均誤差比直線外推低：南加州 10.5%、德州 20.7%、丹麥 13.4%。
- 衛星影像：Contains modified Copernicus Sentinel data 2023（Sentinel-1）。
- 標示「模擬情境」的事件，是在真實航跡中注入的已知異常，用來測試偵測能力，不是真實發生的事件。
- 底圖 © OpenStreetMap contributors © CARTO。

這個資料夾由 `python -m seaeye dashboard` 匯出的檔案複製而來，只包含靜態網頁與資料。
