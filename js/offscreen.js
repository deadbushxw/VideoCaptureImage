import {
  getSavedDirHandle,
  queryDirPermission
} from './common.js';

const activeBlobUrls = new Map();

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl) {
  const resp = await fetch(dataUrl);
  return resp.blob();
}

async function findUniqueFileName(dirHandle, desiredName) {
  const dotIdx = desiredName.lastIndexOf('.');
  const base = dotIdx > 0 ? desiredName.slice(0, dotIdx) : desiredName;
  const ext = dotIdx > 0 ? desiredName.slice(dotIdx) : '';

  let candidate = desiredName;
  for (let n = 0; n < 100; n++) {
    if (n > 0) candidate = `${base}_${n}${ext}`;
    try {
      await dirHandle.getFileHandle(candidate, { create: false });
      // File exists, try next suffix
    } catch (err) {
      if (err?.name === 'NotFoundError') {
        return candidate;
      }
      // Unexpected error, return desiredName and let createWritable report if needed
      return candidate;
    }
  }
  return `${base}_${Date.now()}${ext}`;
}

async function handleSaveToCustomDir({ dataUrl, subDir, fileName }) {
  const dirHandle = await getSavedDirHandle();
  if (!dirHandle) {
    return { ok: false, reason: 'NO_DIR_SELECTED', dirName: '' };
  }

  const perm = await queryDirPermission(dirHandle);
  if (perm !== 'granted') {
    return { ok: false, reason: 'PERMISSION_REQUIRED', dirName: dirHandle.name || '' };
  }

  try {
    let targetDir = dirHandle;
    if (subDir) {
      targetDir = await dirHandle.getDirectoryHandle(subDir, { create: true });
    }

    const finalName = await findUniqueFileName(targetDir, fileName);
    const blob = await dataUrlToBlob(dataUrl);
    const fileHandle = await targetDir.getFileHandle(finalName, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();

    return {
      ok: true,
      mode: 'fsa',
      dirName: dirHandle.name || '',
      subDir: subDir || '',
      fileName: finalName
    };
  } catch (err) {
    const isAuthOrMissing =
      err?.name === 'NotAllowedError' ||
      err?.name === 'NotFoundError' ||
      err?.name === 'SecurityError';

    return {
      ok: false,
      reason: isAuthOrMissing ? 'PERMISSION_REQUIRED' : 'WRITE_ERROR',
      dirName: dirHandle.name || '',
      error: String(err?.message || err)
    };
  }
}

async function handleCheckDirStatus() {
  const dirHandle = await getSavedDirHandle();
  if (!dirHandle) {
    return { ok: true, hasDir: false, dirName: '', permission: 'none' };
  }
  const permission = await queryDirPermission(dirHandle);
  return {
    ok: true,
    hasDir: true,
    dirName: dirHandle.name || '',
    permission
  };
}

async function handleCropCapture({ fullTabDataUrl, rect, dpr, mime, quality, wantClipboard }) {
  const blob = await dataUrlToBlob(fullTabDataUrl);
  const bitmap = await createImageBitmap(blob);

  try {
    const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const sx = Math.max(0, Math.round(rect.x * scale));
    const sy = Math.max(0, Math.round(rect.y * scale));
    const sw = Math.min(bitmap.width - sx, Math.round(rect.width * scale));
    const sh = Math.min(bitmap.height - sy, Math.round(rect.height * scale));

    if (sw < 4 || sh < 4) {
      return {
        ok: false,
        reason: 'OFFSCREEN_TAINTED',
        error: '该跨域受限视频当前不在可视区域内，请滚动使视频可见后再截图'
      };
    }

    const canvas = new OffscreenCanvas(sw, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);

    const targetMime = mime || 'image/png';
    const encodeOpts = targetMime === 'image/png'
      ? { type: 'image/png' }
      : { type: targetMime, quality: typeof quality === 'number' ? quality : 0.92 };

    const diskBlob = await canvas.convertToBlob(encodeOpts);
    const dataUrl = await blobToDataUrl(diskBlob);

    let pngDataUrlForClipboard = null;
    if (wantClipboard) {
      if (targetMime === 'image/png') {
        pngDataUrlForClipboard = dataUrl;
      } else {
        const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
        pngDataUrlForClipboard = await blobToDataUrl(pngBlob);
      }
    }

    let thumbDataUrl = null;
    try {
      const tw = 96;
      const th = Math.max(36, Math.round((tw * sh) / sw));
      const tc = new OffscreenCanvas(tw, th);
      tc.getContext('2d').drawImage(canvas, 0, 0, tw, th);
      const tb = await tc.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
      thumbDataUrl = await blobToDataUrl(tb);
    } catch {
      // optional
    }

    return {
      ok: true,
      width: sw,
      height: sh,
      mime: targetMime,
      dataUrl,
      pngDataUrlForClipboard,
      thumbDataUrl
    };
  } finally {
    bitmap.close();
  }
}

async function handleCreateBlobUrl({ dataUrl }) {
  const blob = await dataUrlToBlob(dataUrl);
  const blobUrl = URL.createObjectURL(blob);
  const timer = setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
    activeBlobUrls.delete(blobUrl);
  }, 60000);
  activeBlobUrls.set(blobUrl, timer);
  return { ok: true, blobUrl };
}

function handleRevokeBlobUrl({ blobUrl }) {
  const timer = activeBlobUrls.get(blobUrl);
  if (timer) {
    clearTimeout(timer);
    activeBlobUrls.delete(blobUrl);
  }
  try {
    URL.revokeObjectURL(blobUrl);
  } catch {
    // ignore
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;

  (async () => {
    try {
      switch (msg.action) {
        case 'saveToCustomDir':
          sendResponse(await handleSaveToCustomDir(msg.payload));
          break;
        case 'checkDirStatus':
          sendResponse(await handleCheckDirStatus());
          break;
        case 'cropCapture':
          sendResponse(await handleCropCapture(msg.payload));
          break;
        case 'createBlobUrl':
          sendResponse(await handleCreateBlobUrl(msg.payload));
          break;
        case 'revokeBlobUrl':
          sendResponse(handleRevokeBlobUrl(msg.payload));
          break;
        default:
          sendResponse({ ok: false, error: 'Unknown offscreen action: ' + msg.action });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();

  return true;
});
