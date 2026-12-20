# 排球影片手動標註工具

獨立 Windows 桌面程式，不連接 Court Vision。

## 開發啟動
1. 安裝 Node.js 20.19+ 或 22.12+。
2. 在此資料夾執行 `npm install`。
3. 執行 `npm run dev`。

## 建置
執行 `npm run build`，輸出位於 `release`。FFmpeg 和 ffprobe 由套件提供並隨程式打包。

## 標註保存
JSON 保存在影片所在資料夾，檔名為影片檔名主體加 `.json`，例如 `match01.mp4` 對應 `match01.json`。資料不會上傳。

## 球場九宮格

影片載入後，按中央畫面上方的「九宮格」即可開始逐影格場地辨識；辨識完成後可隨時開關覆蓋格線。格線會依 `court_keypoint_detection` 輸出的場地 homography 投影，球網兩側各切成 3×3 區域。推論結果只供畫面顯示，不會寫入標註 JSON。

模組程式碼、模型權重、Python runtime 和 CUDA 套件都放在專案的 `resources` 目錄，建置 Windows 發行版時會一起打包。推論環境約 3.4 GB，安裝檔／解壓後的程式也會相應變大；執行時不需要原始模組資料夾或另外安裝 Python。場地辨識會處理整支影片，因此首次啟用需要等待；介面會顯示處理進度。

