import {
  getSettings,
  getFormatMeta,
  buildCapturePaths,
  setLastCapture
} from './common.js';

const CONTEXT_MENU_ID = 'vci-capture-video-frame';
const OFFSCREEN_PATH = 'offscreen.html';

let creatingOffscreenPromise = null;
const pendingDownloadBlobUrls = new Map();

// ============================================================
// Offscreen Document Management
// ============================================================
async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);

  if (typeof chrome.runtime.getContexts === 'function') {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    if (existing.length > 0) return;
  }

  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['BLOBS'],
      justification: 'Write screenshots to user-selected directory handle, crop fallback frames, and create Blob URLs for downloads.'
    })
    .catch((err) => {
      // Ignore if already exists on older Chrome without getContexts
      if (!/single offscreen document/i.test(String(err?.message || err))) {
        throw err;
      }
    })
    .finally(() => {
      creatingOffscreenPromise = null;
    });

  await creatingOffscreenPromise;
}

async function sendToOffscreen(action, payload = {}) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({
    target: 'offscreen',
    action,
    payload
  });
}

// ============================================================
// Folder Setup Window (avoids toolbar popup auto-closing on OS picker)
// ============================================================
async function openFolderSetupWindow(mode = 'pick') {
  const baseUrl = chrome.runtime.getURL('setup.html');
  const fullUrl = `${baseUrl}?mode=${encodeURIComponent(mode)}`;

  // Reuse an existing setup tab/window if open
  const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
  if (existingTabs.length > 0) {
    const tab = existingTabs[0];
    await chrome.tabs.update(tab.id, { url: fullUrl, active: true });
    if (tab.windowId != null) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return;
  }

  await chrome.windows.create({
    url: fullUrl,
    type: 'popup',
    width: 470,
    height: 410,
    focused: true
  });
}

async function updatePermissionBadge(needsAuth) {
  try {
    if (needsAuth) {
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // ignore
  }
}

// ============================================================
// Helper: Restricted URL Check & Top-Frame Toast
// ============================================================
function isInjectableUrl(url) {
  if (!url) return false;
  return /^(https?|file):\/\//i.test(url);
}

async function showPageToast(tabId, toastOptions) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ['js/page_ui.js']
    });
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (opts) => globalThis.__VCI_UI__?.showToast(opts),
      args: [toastOptions]
    });
  } catch {
    // Page might be restricted or closed
  }
}

async function writeClipboardInTopFrame(tabId, pngDataUrl) {
  if (!pngDataUrl) return false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ['js/page_ui.js']
    });
    const res = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (dataUrl) => globalThis.__VCI_UI__?.writeClipboardFromDataUrl(dataUrl),
      args: [pngDataUrl]
    });
    return Boolean(res?.[0]?.result?.ok);
  } catch {
    return false;
  }
}

// ============================================================
// Fallback Save via chrome.downloads (with Offscreen Blob URL)
// ============================================================
async function saveViaDownloads(dataUrl, relativePath) {
  let downloadUrl = dataUrl;
  let createdBlobUrl = null;

  try {
    const res = await sendToOffscreen('createBlobUrl', { dataUrl });
    if (res?.ok && res.blobUrl) {
      downloadUrl = res.blobUrl;
      createdBlobUrl = res.blobUrl;
    }
  } catch {
    // Fallback directly to dataUrl if offscreen blob creation fails
  }

  const downloadId = await chrome.downloads.download({
    url: downloadUrl,
    filename: relativePath,
    conflictAction: 'uniquify',
    saveAs: false
  });

  if (createdBlobUrl && downloadId != null) {
    pendingDownloadBlobUrls.set(downloadId, createdBlobUrl);
  }

  return { ok: true, mode: 'downloads', downloadId, relativePath };
}

chrome.downloads.onChanged.addListener((delta) => {
  const state = delta?.state?.current;
  if (state === 'complete' || state === 'interrupted') {
    const blobUrl = pendingDownloadBlobUrls.get(delta.id);
    if (blobUrl) {
      pendingDownloadBlobUrls.delete(delta.id);
      sendToOffscreen('revokeBlobUrl', { blobUrl }).catch(() => {});
    }
  }
});

// ============================================================
// Modular Custom Adapters Loader (reads gitignored custom_adapters/)
// ============================================================
const SAFE_ADAPTER_FILE_RE = /^[a-zA-Z0-9._/-]+\.js$/;

async function resolveCustomAdapterFiles() {
  // 1. Check custom_adapters/index.json (e.g. ["site_a.js", "site_b.js"] or { "adapters": [...] })
  try {
    const resp = await fetch(chrome.runtime.getURL('custom_adapters/index.json'));
    if (resp.ok) {
      const parsed = await resp.json();
      const rawList = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.adapters) ? parsed.adapters : []);

      const files = [];
      for (const item of rawList) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim().replace(/^\/+/, '');
        if (!trimmed || trimmed.includes('..') || !SAFE_ADAPTER_FILE_RE.test(trimmed)) continue;
        files.push(`custom_adapters/${trimmed}`);
      }
      return files;
    }
  } catch {
    // No index.json present (expected on clean repository)
  }

  // 2. Fallback: single-file custom_adapters/index.js
  try {
    const resp = await fetch(chrome.runtime.getURL('custom_adapters/index.js'));
    if (resp.ok) {
      return ['custom_adapters/index.js'];
    }
  } catch {
    // No index.js present
  }

  return [];
}

// ============================================================
// Core Capture Pipeline
// ============================================================
async function runCaptureOnTab(tab, trigger = { source: 'command', frameId: null }) {
  if (!tab || tab.id == null) {
    return { ok: false, error: '未找到当前活动标签页' };
  }

  if (!isInjectableUrl(tab.url)) {
    return { ok: false, error: '当前页面为浏览器内置页面，无法截取视频' };
  }

  const tabId = tab.id;
  const settings = await getSettings();
  const { mime } = getFormatMeta(settings.imageFormat);

  // 1. Ensure probe scripts are injected across all frames & site adapters in top frame
  try {
    await Promise.all([
      chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        files: ['js/site_adapters.js', 'js/page_ui.js']
      }),
      chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['js/capture_probe.js']
      })
    ]);
  } catch (err) {
    const msg = String(err?.message || err);
    if (/file:\/\//i.test(tab.url || '')) {
      return {
        ok: false,
        error: '截取本地文件视频需在 chrome://extensions 中为本扩展开启「允许访问文件网址」'
      };
    }
    return { ok: false, error: '当前页面不允许注入截图脚本: ' + msg };
  }

  // 1.5 Load optional local custom adapters from custom_adapters/ into top frame
  let extraPlayerSelectors = [];
  const customAdapterFiles = await resolveCustomAdapterFiles();
  if (customAdapterFiles.length > 0) {
    for (const file of customAdapterFiles) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          files: [file]
        });
      } catch (err) {
        console.warn('[VideoCaptureImage] Failed to load custom adapter:', file, err);
      }
    }
    try {
      const selRes = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: () => globalThis.__VCI_ADAPTERS__?.getExtraPlayerSelectors?.() || []
      });
      if (Array.isArray(selRes?.[0]?.result)) {
        extraPlayerSelectors = selRes[0].result;
      }
    } catch {
      extraPlayerSelectors = [];
    }
  }

  // 2. Probe all frames in parallel
  const isContextMenu = trigger.source === 'contextMenu';
  const preferredFrameId = typeof trigger.frameId === 'number' ? trigger.frameId : null;

  let probeResults = [];
  try {
    probeResults = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (opts) => {
        if (!globalThis.__VCI_PROBE__) return null;
        return globalThis.__VCI_PROBE__.probeFrame(opts);
      },
      args: [{ isContextMenu, isPreferredFrame: false, extraPlayerSelectors }]
    });

    // Re-score preferred frame if context menu clicked inside a specific frame
    if (isContextMenu && preferredFrameId !== null) {
      const prefRes = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [preferredFrameId] },
        func: (opts) => globalThis.__VCI_PROBE__?.probeFrame(opts) || null,
        args: [{ isContextMenu: true, isPreferredFrame: true, extraPlayerSelectors }]
      });
      if (prefRes?.[0]?.result) {
        probeResults = probeResults.filter((r) => r.frameId !== preferredFrameId);
        probeResults.push(prefRes[0]);
      }
    }
  } catch (err) {
    return { ok: false, error: '探测视频元素失败: ' + String(err?.message || err) };
  }

  let siteInfo = null;
  let winner = null;
  let totalUnloaded = 0;

  for (const entry of probeResults) {
    const res = entry?.result;
    if (!res) continue;
    if (res.isTopFrame && res.siteInfo) {
      siteInfo = res.siteInfo;
    }
    totalUnloaded += res.unloadedCount || 0;
    if (res.best) {
      if (!winner || res.best.score > winner.best.score) {
        winner = { frameId: entry.frameId, best: res.best };
      }
    }
  }

  if (!winner) {
    const errMsg = totalUnloaded > 0
      ? '视频尚未加载完成，请稍后播放出画面后再试'
      : '当前页面未检测到正在播放或已加载的视频';
    if (settings.showToast) {
      await showPageToast(tabId, {
        type: 'error',
        title: '无法截图',
        detail: errMsg
      });
    }
    return { ok: false, error: errMsg };
  }

  // 3. Execute L1 raw frame capture in the winning frame
  let captureRes = null;
  try {
    const execRes = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [winner.frameId] },
      func: (opts) => globalThis.__VCI_PROBE__?.captureCandidate(opts),
      args: [{
        candidateId: winner.best.candidateId,
        mime,
        quality: settings.imageQuality,
        copyToClipboard: settings.copyToClipboard
      }]
    });
    captureRes = execRes?.[0]?.result;
  } catch (err) {
    return { ok: false, error: '截取视频帧失败: ' + String(err?.message || err) };
  }

  if (!captureRes) {
    return { ok: false, error: '截图未返回有效数据' };
  }

  // Handle DRM protected black frame
  if (captureRes.status === 'DRM_PROTECTED') {
    if (settings.showToast) {
      await showPageToast(tabId, {
        type: 'warning',
        title: '无法读取画面（DRM 保护）',
        detail: captureRes.error
      });
    }
    return { ok: false, error: captureRes.error };
  }

  // 4. L2 Fallback: CORS Tainted Canvas -> captureVisibleTab + exact crop
  let finalCapture = null;
  if (captureRes.status === 'TAINTED') {
    try {
      const fullTabDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const cropRes = await sendToOffscreen('cropCapture', {
        fullTabDataUrl,
        rect: captureRes.topRect,
        dpr: captureRes.dpr || 1,
        mime,
        quality: settings.imageQuality,
        wantClipboard: settings.copyToClipboard
      });

      if (!cropRes?.ok) {
        const msg = cropRes?.error || '跨域受限视频兼容截取失败';
        if (settings.showToast) {
          await showPageToast(tabId, {
            type: 'error',
            title: '兼容模式截取失败',
            detail: msg
          });
        }
        return { ok: false, error: msg };
      }

      finalCapture = {
        method: 'L2_VISIBLE_TAB',
        width: cropRes.width,
        height: cropRes.height,
        dataUrl: cropRes.dataUrl,
        thumbDataUrl: cropRes.thumbDataUrl,
        clipboardCopied: false,
        pngDataUrlForClipboard: cropRes.pngDataUrlForClipboard,
        currentTime: captureRes.currentTime,
        isLive: captureRes.isLive
      };
    } catch (err) {
      const msg = '跨域视频兼容截取失败: ' + String(err?.message || err);
      if (settings.showToast) {
        await showPageToast(tabId, { type: 'error', title: '截图失败', detail: msg });
      }
      return { ok: false, error: msg };
    }
  } else if (captureRes.status === 'OK') {
    finalCapture = captureRes;
  } else {
    const msg = captureRes.error || '截取视频帧失败';
    if (settings.showToast) {
      await showPageToast(tabId, { type: 'error', title: '截图失败', detail: msg });
    }
    return { ok: false, error: msg };
  }

  // 5. Ensure Clipboard write (for iframe captures, L2 captures, or non-PNG formats)
  let clipboardCopied = Boolean(finalCapture.clipboardCopied);
  if (settings.copyToClipboard && !clipboardCopied && finalCapture.pngDataUrlForClipboard) {
    clipboardCopied = await writeClipboardInTopFrame(tabId, finalCapture.pngDataUrlForClipboard);
  }

  // 6. Build filename & target subdirectory
  const paths = buildCapturePaths(
    siteInfo,
    { currentTime: finalCapture.currentTime, isLive: finalCapture.isLive },
    settings
  );

  // 7. Persist image: Mode A (FSA custom dir + subdir) or Mode B (chrome.downloads + subdir)
  let saveOutcome = null;
  let toastAction = null;
  let saveNotice = '';

  if (settings.storageMode === 'fsa') {
    const fsaRes = await sendToOffscreen('saveToCustomDir', {
      dataUrl: finalCapture.dataUrl,
      subDir: paths.subDir,
      fileName: paths.fileName
    });

    if (fsaRes?.ok) {
      saveOutcome = fsaRes;
      await updatePermissionBadge(false);
      const displayDir = fsaRes.subDir ? `${fsaRes.dirName}/${fsaRes.subDir}` : fsaRes.dirName;
      saveNotice = `已保存至 ${displayDir}/${fsaRes.fileName}`;
    } else {
      // Seamless fallback to chrome.downloads so no screenshot is ever lost
      const dlRes = await saveViaDownloads(finalCapture.dataUrl, paths.downloadsRelativePath);
      saveOutcome = { ...dlRes, fallbackReason: fsaRes?.reason, prevDirName: fsaRes?.dirName || '' };

      if (fsaRes?.reason === 'NO_DIR_SELECTED') {
        toastAction = {
          label: '📁 选择自定义保存目录',
          message: { action: 'openFolderSetup', mode: 'pick' }
        };
        saveNotice = `已暂存到默认下载/${paths.downloadsRelativePath}`;
      } else if (fsaRes?.reason === 'PERMISSION_REQUIRED') {
        await updatePermissionBadge(true);
        toastAction = {
          label: `🔓 恢复目录「${fsaRes.dirName || '截图目录'}」授权`,
          message: { action: 'openFolderSetup', mode: 'reauth' }
        };
        saveNotice = `目录权限待恢复，本次已安全存至默认下载/${paths.downloadsRelativePath}`;
      } else {
        saveNotice = `自定义目录写入失败，已存至默认下载/${paths.downloadsRelativePath}`;
      }
    }
  } else {
    await updatePermissionBadge(false);
    const dlRes = await saveViaDownloads(finalCapture.dataUrl, paths.downloadsRelativePath);
    saveOutcome = dlRes;
    saveNotice = `已保存至默认下载/${paths.downloadsRelativePath}`;
  }

  // 8. Record last capture metadata for Popup
  const captureRecord = {
    timestamp: Date.now(),
    siteLabel: siteInfo?.siteLabel || 'Web',
    siteKey: siteInfo?.siteKey || 'other',
    subDir: paths.subDir,
    fileName: saveOutcome.fileName || paths.fileName,
    width: finalCapture.width,
    height: finalCapture.height,
    method: finalCapture.method,
    saveMode: saveOutcome.mode,
    clipboardCopied,
    saveNotice
  };
  await setLastCapture(captureRecord);

  // 9. Show non-blocking Shadow DOM Toast
  if (settings.showToast) {
    const isFallbackCapture = finalCapture.method === 'L2_VISIBLE_TAB';
    const title = isFallbackCapture
      ? '截图成功（兼容模式）'
      : (toastAction ? '截图已保存（默认下载）' : '截图成功');

    const statusTags = [`${finalCapture.width}×${finalCapture.height}`];
    if (settings.copyToClipboard) {
      statusTags.push(clipboardCopied ? '已复制剪贴板' : '剪贴板受当前页限制');
    }
    if (isFallbackCapture) {
      statusTags.push('跨域视频自动裁剪');
    }

    await showPageToast(tabId, {
      type: toastAction || isFallbackCapture ? 'warning' : 'success',
      title,
      detail: saveNotice,
      subDetail: statusTags.join(' · '),
      thumbDataUrl: finalCapture.thumbDataUrl,
      action: toastAction
    });
  }

  return { ok: true, record: captureRecord };
}

async function captureActiveTab(trigger) {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return runCaptureOnTab(tabs[0], trigger);
}

// ============================================================
// Event Listeners: Install, Commands, Context Menus, Messages
// ============================================================
function registerContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: '截取当前视频帧 (VideoCaptureImage)',
      contexts: ['page', 'video', 'frame']
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'capture-video-frame') {
    captureActiveTab({ source: 'command', frameId: null });
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === CONTEXT_MENU_ID) {
    runCaptureOnTab(tab, {
      source: 'contextMenu',
      frameId: typeof info.frameId === 'number' ? info.frameId : null
    });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;

  (async () => {
    try {
      switch (msg.action) {
        case 'captureActiveTab':
          sendResponse(await captureActiveTab({ source: 'popup', frameId: null }));
          break;
        case 'captureActiveTabDeferred':
          sendResponse({ ok: true, accepted: true });
          // Give popup ~100ms to close so the page regains focus for Clipboard API
          setTimeout(() => {
            captureActiveTab({ source: 'popup', frameId: null }).catch(() => {});
          }, 100);
          return;
        case 'openFolderSetup':
          await openFolderSetupWindow(msg.mode || 'pick');
          sendResponse({ ok: true });
          break;
        case 'getDirStatus': {
          const status = await sendToOffscreen('checkDirStatus');
          const settings = await getSettings();
          await updatePermissionBadge(
            settings.storageMode === 'fsa' && status?.hasDir && status?.permission !== 'granted'
          );
          sendResponse(status);
          break;
        }
        case 'folderAuthorized':
          await updatePermissionBadge(false);
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false, error: 'Unknown action' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();

  return true;
});
