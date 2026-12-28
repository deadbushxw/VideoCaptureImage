import {
  getSettings,
  saveSettings,
  getLastCapture,
  sanitizeSegment
} from './common.js';

const $ = (id) => document.getElementById(id);

let currentSettings = null;
let currentDirStatus = { hasDir: false, dirName: '', permission: 'none' };

function renderPreviews() {
  const autoSub = currentSettings.autoSiteSubdir;
  const sampleSite = autoSub ? 'bilibili\\' : '';

  if (currentDirStatus.hasDir) {
    const rootName = currentDirStatus.dirName || '自定义目录';
    $('fsaPreview').textContent = `路径示例: ${rootName}\\${sampleSite}BV1xxx_00_01_23_...`;
  } else {
    $('fsaPreview').textContent = '选择总目录（如 E:\\VideoScreenshots）后全网共用；未选前暂存默认下载';
  }

  const dlRoot = sanitizeSegment(currentSettings.downloadsSubdir || 'VideoScreenshots', 48, 'VideoScreenshots');
  $('dlPreview').textContent = `路径示例: 默认下载\\${dlRoot}\\${sampleSite}BV1xxx_00_01_23_...`;
}

function renderDirStatus() {
  const dirBox = $('dirBox');
  const dot = $('dirDot');
  const text = $('dirStatusText');
  const reauthBtn = $('reauthBtn');
  const pickBtn = $('pickDirBtn');

  dirBox.classList.remove('warn');
  dot.className = 'dot';

  if (!currentDirStatus.hasDir) {
    dot.classList.add('gray');
    text.textContent = '尚未选择自定义保存目录';
    reauthBtn.classList.add('hidden');
    pickBtn.textContent = '📁 选择保存总目录';
  } else if (currentDirStatus.permission === 'granted') {
    dot.classList.add('green');
    text.textContent = `已授权总目录：${currentDirStatus.dirName}`;
    reauthBtn.classList.add('hidden');
    pickBtn.textContent = '📁 更换保存目录';
  } else {
    dirBox.classList.add('warn');
    dot.classList.add('amber');
    text.textContent = `待恢复授权：${currentDirStatus.dirName}`;
    reauthBtn.classList.remove('hidden');
    pickBtn.textContent = '更换目录';
  }

  renderPreviews();
}

function renderSettings() {
  const isFsa = currentSettings.storageMode === 'fsa';
  $('modeFsaBtn').classList.toggle('active', isFsa);
  $('modeDlBtn').classList.toggle('active', !isFsa);
  $('fsaPanel').classList.toggle('hidden', !isFsa);
  $('dlPanel').classList.toggle('hidden', isFsa);

  $('dlSubdirInput').value = currentSettings.downloadsSubdir || 'VideoScreenshots';
  $('autoSiteSubdirChk').checked = Boolean(currentSettings.autoSiteSubdir);
  $('formatSelect').value = currentSettings.imageFormat || 'png';
  $('qualityRange').value = String(currentSettings.imageQuality ?? 0.92);
  $('qualityVal').textContent = `${Math.round((currentSettings.imageQuality ?? 0.92) * 100)}%`;
  $('qualityRow').classList.toggle('visible', currentSettings.imageFormat !== 'png');
  $('clipboardChk').checked = Boolean(currentSettings.copyToClipboard);
  $('genericTitleChk').checked = Boolean(currentSettings.includeGenericTitle);
  $('toastChk').checked = Boolean(currentSettings.showToast);

  renderPreviews();
}

function renderLastCapture(record) {
  if (!record) return;
  $('lastCaptureBox').classList.add('visible');
  const modeTag = record.method === 'L2_VISIBLE_TAB' ? ' · 兼容裁剪' : '';
  $('lastTitle').textContent = `最近截图 (${record.siteLabel || record.siteKey})`;
  $('lastMeta').textContent = `${record.width}×${record.height}${modeTag}`;
  $('lastFile').textContent = record.saveNotice || record.fileName;
}

async function loadShortcutLabel() {
  try {
    const commands = await chrome.commands.getAll();
    const cmd = commands.find((c) => c.name === 'capture-video-frame');
    if (cmd && cmd.shortcut) {
      $('shortcutBtn').textContent = cmd.shortcut;
    } else {
      $('shortcutBtn').textContent = '设置快捷键';
    }
  } catch {
    // keep default Alt+C
  }
}

async function init() {
  currentSettings = await getSettings();
  renderSettings();
  loadShortcutLabel();

  try {
    const status = await chrome.runtime.sendMessage({ action: 'getDirStatus' });
    if (status && status.ok) {
      currentDirStatus = status;
    }
  } catch {
    // ignore
  }
  renderDirStatus();

  const last = await getLastCapture();
  renderLastCapture(last);
}

// Event bindings
$('captureNowBtn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ action: 'captureActiveTabDeferred' });
  window.close();
});

$('shortcutBtn').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

$('modeFsaBtn').addEventListener('click', async () => {
  currentSettings = await saveSettings({ storageMode: 'fsa' });
  renderSettings();
  const status = await chrome.runtime.sendMessage({ action: 'getDirStatus' }).catch(() => null);
  if (status?.ok) {
    currentDirStatus = status;
    renderDirStatus();
  }
});

$('modeDlBtn').addEventListener('click', async () => {
  currentSettings = await saveSettings({ storageMode: 'downloads' });
  renderSettings();
  await chrome.runtime.sendMessage({ action: 'getDirStatus' }).catch(() => null);
});

$('pickDirBtn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ action: 'openFolderSetup', mode: 'pick' });
  window.close();
});

$('reauthBtn').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ action: 'openFolderSetup', mode: 'reauth' });
  window.close();
});

$('dlSubdirInput').addEventListener('change', async (e) => {
  const clean = sanitizeSegment(e.target.value, 48, 'VideoScreenshots');
  e.target.value = clean;
  currentSettings = await saveSettings({ downloadsSubdir: clean });
  renderPreviews();
});

$('autoSiteSubdirChk').addEventListener('change', async (e) => {
  currentSettings = await saveSettings({ autoSiteSubdir: e.target.checked });
  renderPreviews();
});

$('formatSelect').addEventListener('change', async (e) => {
  currentSettings = await saveSettings({ imageFormat: e.target.value });
  renderSettings();
});

$('qualityRange').addEventListener('input', (e) => {
  $('qualityVal').textContent = `${Math.round(parseFloat(e.target.value) * 100)}%`;
});

$('qualityRange').addEventListener('change', async (e) => {
  currentSettings = await saveSettings({ imageQuality: parseFloat(e.target.value) });
});

$('clipboardChk').addEventListener('change', async (e) => {
  currentSettings = await saveSettings({ copyToClipboard: e.target.checked });
});

$('genericTitleChk').addEventListener('change', async (e) => {
  currentSettings = await saveSettings({ includeGenericTitle: e.target.checked });
});

$('toastChk').addEventListener('change', async (e) => {
  currentSettings = await saveSettings({ showToast: e.target.checked });
});

init();
