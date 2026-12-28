import {
  getSavedDirHandle,
  setSavedDirHandle,
  clearSavedDirHandle,
  queryDirPermission,
  saveSettings
} from './common.js';

const $ = (id) => document.getElementById(id);

let savedHandle = null;

function setStatus(type, text) {
  const box = $('statusBox');
  box.className = `status show ${type}`;
  box.textContent = text;
}

async function refreshState() {
  savedHandle = await getSavedDirHandle();
  const perm = await queryDirPermission(savedHandle);
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') || 'pick';

  if (savedHandle) {
    $('clearBtn').classList.remove('hidden');
    if (perm === 'granted') {
      $('reauthBtn').classList.add('hidden');
      $('pickBtn').textContent = `📁 更换目录（当前：${savedHandle.name}）`;
      setStatus('ok', `当前目录「${savedHandle.name}」已获得读写权限，可随时更换。`);
    } else {
      $('reauthBtn').classList.remove('hidden');
      $('reauthBtn').textContent = `🔓 恢复对「${savedHandle.name}」的写入授权`;
      $('pickBtn').textContent = '📁 重新选择其他目录';
      $('pickBtn').className = 'btn-secondary';
      setStatus(
        'info',
        mode === 'reauth'
          ? `浏览器重启后需要重新确认「${savedHandle.name}」的写入权限，请点击上方按钮一键恢复。`
          : `已记录目录「${savedHandle.name}」（当前待授权），可恢复授权或重新选择目录。`
      );
    }
  } else {
    $('reauthBtn').classList.add('hidden');
    $('clearBtn').classList.add('hidden');
    $('pickBtn').className = 'btn-primary';
    $('pickBtn').textContent = '📁 选择截图保存总目录';
  }
}

async function onAuthorizedSuccess(dirName) {
  await saveSettings({ storageMode: 'fsa' });
  await chrome.runtime.sendMessage({ action: 'folderAuthorized' }).catch(() => {});
  setStatus('ok', `✅ 已授权目录「${dirName}」！窗口将在 1.2 秒后自动关闭…`);
  setTimeout(() => window.close(), 1200);
}

$('reauthBtn').addEventListener('click', async () => {
  if (!savedHandle) return;
  try {
    const perm = await savedHandle.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') {
      await onAuthorizedSuccess(savedHandle.name);
    } else {
      setStatus('err', '未授予写入权限，请重试或在弹窗中允许编辑文件。');
    }
  } catch (err) {
    setStatus('err', '恢复授权失败，可能原目录已移动或删除，请重新选择目录。(' + err.message + ')');
  }
});

$('pickBtn').addEventListener('click', async () => {
  try {
    const dirHandle = await window.showDirectoryPicker({
      mode: 'readwrite',
      startIn: 'downloads'
    });
    const perm = await dirHandle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      setStatus('err', '已选择目录但未授予写入权限，请重试。');
      return;
    }
    await setSavedDirHandle(dirHandle);
    await onAuthorizedSuccess(dirHandle.name);
  } catch (err) {
    if (err?.name !== 'AbortError') {
      setStatus('err', '选择目录失败：' + (err?.message || err));
    }
  }
});

$('clearBtn').addEventListener('click', async () => {
  await clearSavedDirHandle();
  await chrome.runtime.sendMessage({ action: 'folderAuthorized' }).catch(() => {});
  setStatus('info', '已清除自定义目录记录，后续截图将保存到默认下载目录。');
  await refreshState();
});

refreshState();
