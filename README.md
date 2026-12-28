# VideoCaptureImage

一键截取**任意网页**正在播放的视频或直播原始帧并保存为图片，自动写入系统剪贴板，支持全局自定义保存目录与**按网站自动分子目录**归档。

> 本项目继承并全面重构自 [BilibiliCaptureImage](https://github.com/vant-0/BilibiliCaptureImage) 及 [BilibiliVideoCaptureImage](https://github.com/deadbushxw/BilibiliVideoCaptureImage) 的核心交互理念，在完全保留 B站视频/直播间原有命名与手感的基础上，扩展至全网视频网站。

---

## 核心特性

1. **全网任意网页通用（按需注入，零平时开销）**
   - 平时浏览网页不注入任何常驻脚本，仅在触发截图瞬间通过 `chrome.scripting` 按需跨 Frame 探测。
   - 递归穿透 **Shadow DOM** 与 **嵌套/跨域 `<iframe>`**，综合画中画、全屏、播放状态、有声状态、视口面积与暂停进度精准定位主视频（完美支持“先空格暂停、再 `Alt+C` 精确截图”）。
   - 插件更新或重新加载后，无需刷新已打开的视频页面即可直接使用。

2. **三级捕获管线（原始无损优先 + 跨域自动兜底）**
   - **L1 无损原帧（首选）**：通过 `OffscreenCanvas` 直接提取视频原始解码分辨率（4K 视频即使小窗播放也能截出 4K），不含网页弹幕、进度条与控制栏。
   - **L2 跨域兼容裁剪（自动降级）**：遇到未带 CORS 头的第三方 CDN 视频导致 Canvas 污染时，自动结合 `object-fit` 去黑边与跨域 `iframe` 视口偏移计算，通过 `captureVisibleTab` 精准裁剪出画面。
   - **L3 DRM 保护提示**：识别受 EME DRM 保护导致黑屏的视频并给出友好提示。

3. **全网统一保存目录 + 按网站自动分子目录**
   - **自定义任意盘符目录（默认模式）**：目录句柄统一托管在扩展自身 `IndexedDB`，配置一次全网所有站点共用。例如选择 `E:\VideoScreenshots` 后，开启「按网站自动分子目录」将自动归档为：
     - `E:\VideoScreenshots\bilibili\BV1GJ411x7y7_00_12_34_20261228131500.png`
     - `E:\VideoScreenshots\youtube\yt_dQw4w9WgXcQ_00_03_12_20261228131500.png`
     - `E:\VideoScreenshots\twitch\twitch_channel_live_20261228131500.png`
   - **永不丢图回退**：若重启浏览器后目录写入权限待确认，本次截图会自动回退到 Chrome 默认下载目录对应子文件夹，并在右下角 Toast 与插件角标提供一键恢复授权入口。
   - **免授权下载子目录模式**：可在插件面板一键切换为 Chrome 默认下载子目录模式，重启零授权提示。

4. **自动写入剪贴板 + 全屏兼容轻提示**
   - 截图自动以 PNG 格式写入系统剪贴板（即使落盘格式设为 WebP/JPEG，剪贴板依然兼容直接 `Ctrl+V` 粘贴）。
   - 跨域 `iframe` 截图会自动转发至顶层安全上下文写入剪贴板。
   - 隔离 Shadow DOM 右下角缩略图 Toast 反馈，支持在**全屏播放模式**下正常显示，彻底告别打断全屏的 `alert()`。

5. **内置站点命名 + 模块化自定义站点接口**
   - **B站视频 / 番剧**：完整保留原格式 `BV号_hh_mm_ss_时间戳.png`（保留 `currentTime + 1` 精确时间对齐），并新增番剧 `ep/ss` 适配。
   - **B站直播间**：完整保留原格式 `live房间号_开播持续时间_时间戳.png`。
   - **其他内置适配**：YouTube、Twitch、斗鱼、虎牙、抖音、小红书、X (Twitter)、AcFun、Niconico、爱奇艺、腾讯视频、优酷。
   - **任意其他网站**：自动按站点域名归类子目录，点播视频为 `{站点}_{页面标题}_{hh_mm_ss}_{时间戳}`，直播流自动标记 `live`。
   - **用户自定义站点适配器（`custom_adapters/`）**：支持在不修改源码的前提下按需扩展个性化网站命名规则与播放器选择器（默认已被 Git 忽略，不会随仓库提交）。

---

## 自定义站点适配器（`custom_adapters/`）

仓库内置了 `custom_adapters/` 目录作为个性化、模块化的站点扩展接口。该目录本身保留在仓库中，但通过 `custom_adapters/.gitignore` 自动忽略目录内所有用户文件，确保你的个性化配置仅保留在本地，不会被提交或推送到 Git。

### 使用方式

1. 在 `custom_adapters/` 目录下新建你的适配脚本，例如 `custom_adapters/example_site.js`：
   ```js
   (function (root) {
     const registry = root.__VCI_ADAPTERS__;
     if (!registry || typeof registry.registerAdapter !== 'function') return;

     registry.registerAdapter({
       id: 'example-site',
       // 可选：提升该站点播放器在多视频页面中的识别权重
       playerSelectors: ['.my-player video'],
       match: (url) => /(^|\.)example\.com$/i.test(url.hostname),
       extract: (doc, url, helpers) => {
         const title = helpers.cleanText(doc.querySelector('h1')?.textContent) || 'video';
         return {
           siteKey: 'example',      // 自动分子目录名（如 E:\VideoScreenshots\example\）
           siteLabel: 'Example',    // Toast 与最近截图面板显示名称
           prefix: title,           // 文件名前缀
           isLive: false,           // 是否为直播流
           liveDuration: null,      // 可选：直播持续时长 HH_MM_SS
           timeOffsetSeconds: 0,    // 可选：播放时间秒数偏移
           isGeneric: false
         };
       }
     });
   })(typeof globalThis !== 'undefined' ? globalThis : window);
   ```
2. 在 `custom_adapters/index.json` 中登记需要加载的脚本文件名（支持配置多个模块）：
   ```json
   [
     "example_site.js"
   ]
   ```
   > 若只写单个文件，也可直接创建 `custom_adapters/index.js`（当 `index.json` 不存在时自动回退加载 `index.js`）。
3. 无需重新加载整个扩展，下次在对应网页截图时即可自动生效（自定义适配器优先级高于内置适配器，可用于新增站点或覆盖内置站点的命名规则）。

---

## 安装方式

1. 克隆或下载本仓库到本地固定目录（不要删除该目录）：
   ```bash
   git clone https://github.com/deadbushxw/VideoCaptureImage.git
   ```
2. 在 Chrome 地址栏打开 `chrome://extensions/`，开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择包含 `manifest.json` 的 `VideoCaptureImage` 目录。
4. （可选）如需对本地 `file://` 视频文件截图，请在扩展详情页开启 **允许访问文件网址**。

---

## 使用方式

- **快捷键**：在任意视频页面按下 **`Alt + C`**（可在 `chrome://extensions/shortcuts` 自定义）。
- **右键菜单**：在页面空白处、视频画面或内嵌播放器内右键 → **「截取当前视频帧 (VideoCaptureImage)」**。
- **插件面板**：点击浏览器工具栏的 `VideoCaptureImage` 图标，可一键截图、设置/切换全局保存目录、配置图片格式（PNG / WebP / JPEG）与子目录选项。

---

## 项目结构

```text
VideoCaptureImage/
├── manifest.json         # Chrome Extension MV3 清单
├── popup.html            # 工具栏快捷操作与设置面板
├── setup.html            # 独立全局保存目录选择与权限恢复窗口
├── offscreen.html        # Offscreen 文档（承载目录写入、L2 裁剪、Blob URL）
├── custom_adapters/      # 用户自定义站点适配器目录（内部文件默认 Git 忽略）
├── icon/                 # 扩展图标 (16 / 48 / 128)
└── js/
    ├── common.js         # 共享配置、IndexedDB 句柄存取、路径清洗与命名构造
    ├── site_adapters.js  # 内置主流站点适配器、自定义注册表与通用回退
    ├── capture_probe.js  # 按需全 Frame 注入：Shadow DOM 探测、评分、L1 捕获与坐标解析
    ├── page_ui.js        # 顶层页面隔离 Shadow DOM Toast 与剪贴板写入
    ├── offscreen.js      # FSA 目录/子目录落盘、L2 精确裁剪、Blob URL 管理
    ├── service_worker.js # 后台协调：命令、右键菜单、自定义适配器加载与多 Frame 调度
    ├── popup.js          # Popup 面板逻辑
    └── setup.js          # 目录选择与授权恢复逻辑
```

---

## License

[MIT License](./LICENSE.md)
