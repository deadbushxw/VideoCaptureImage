// Shared constants, IndexedDB directory handle storage, settings, and path builders.

export const DB_NAME = 'VideoCaptureImageDB';
export const DB_VERSION = 1;
export const HANDLE_STORE = 'handles';
export const ROOT_DIR_KEY = 'rootDirHandle';

export const SETTINGS_KEY = 'vci_settings';
export const LAST_CAPTURE_KEY = 'vci_last_capture';

export const DEFAULT_SETTINGS = Object.freeze({
  storageMode: 'fsa',                 // 'fsa' (custom folder) | 'downloads' (Chrome Downloads subdir)
  downloadsSubdir: 'VideoScreenshots',
  autoSiteSubdir: true,               // Save into <root>/<siteKey>/...
  imageFormat: 'png',                 // 'png' | 'webp' | 'jpeg'
  imageQuality: 0.92,                 // Used by webp / jpeg
  copyToClipboard: true,
  includeGenericTitle: true,          // Include page title for generic sites
  showToast: true
});

const RESERVED_WIN_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

export function openHandleDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE)) {
        db.createObjectStore(HANDLE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getSavedDirHandle() {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readonly');
    const req = tx.objectStore(HANDLE_STORE).get(ROOT_DIR_KEY);
    req.onsuccess = () => {
      db.close();
      resolve(req.result || null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function setSavedDirHandle(handle) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    const req = tx.objectStore(HANDLE_STORE).put(handle, ROOT_DIR_KEY);
    req.onsuccess = () => {
      db.close();
      resolve();
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function clearSavedDirHandle() {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE, 'readwrite');
    const req = tx.objectStore(HANDLE_STORE).delete(ROOT_DIR_KEY);
    req.onsuccess = () => {
      db.close();
      resolve();
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function queryDirPermission(handle) {
  if (!handle) return 'none';
  try {
    if (typeof handle.queryPermission === 'function') {
      return await handle.queryPermission({ mode: 'readwrite' });
    }
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

export async function getSettings() {
  const res = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(res[SETTINGS_KEY] || {}) };
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function getLastCapture() {
  const res = await chrome.storage.local.get(LAST_CAPTURE_KEY);
  return res[LAST_CAPTURE_KEY] || null;
}

export async function setLastCapture(record) {
  await chrome.storage.local.set({ [LAST_CAPTURE_KEY]: record });
}

/**
 * Sanitize a single filename or directory segment to be safe on Windows / macOS / Linux
 * and Chrome downloads API.
 */
export function sanitizeSegment(raw, maxLen = 72, fallback = 'video') {
  let str = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/\s*_\s*/g, '_')
    .replace(/_+/g, '_')
    .trim();

  // Strip leading/trailing dots, underscores, spaces
  str = str.replace(/^[.\s_]+|[.\s_]+$/g, '');

  // Truncate safely without splitting surrogate pairs
  const chars = Array.from(str);
  if (chars.length > maxLen) {
    str = chars.slice(0, maxLen).join('').replace(/[.\s_]+$/g, '');
  }

  if (!str) return fallback;

  const baseUpper = str.split('.')[0].toUpperCase();
  if (RESERVED_WIN_NAMES.has(baseUpper)) {
    str = '_' + str;
  }

  return str;
}

export function formatVideoTime(seconds) {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const s = Math.floor(safe);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return (
    String(h).padStart(2, '0') + '_' +
    String(m).padStart(2, '0') + '_' +
    String(sec).padStart(2, '0')
  );
}

export function formatTimestamp(date = new Date()) {
  return (
    '' +
    date.getFullYear() +
    String(date.getMonth() + 1).padStart(2, '0') +
    String(date.getDate()).padStart(2, '0') +
    String(date.getHours()).padStart(2, '0') +
    String(date.getMinutes()).padStart(2, '0') +
    String(date.getSeconds()).padStart(2, '0')
  );
}

export function getFormatMeta(format) {
  switch (format) {
    case 'webp':
      return { ext: 'webp', mime: 'image/webp' };
    case 'jpeg':
    case 'jpg':
      return { ext: 'jpg', mime: 'image/jpeg' };
    case 'png':
    default:
      return { ext: 'png', mime: 'image/png' };
  }
}

/**
 * Build subdirectory, filename, and chrome.downloads relative path.
 */
export function buildCapturePaths(siteInfo, videoInfo, settings, now = new Date()) {
  const safeSite = siteInfo || {
    siteKey: 'other',
    siteLabel: 'Web',
    prefix: 'video',
    isLive: false,
    liveDuration: null,
    timeOffsetSeconds: 0,
    isGeneric: true,
    genericTitle: ''
  };

  const { ext, mime } = getFormatMeta(settings.imageFormat);
  const timestamp = formatTimestamp(now);

  // Subdirectory per site when autoSiteSubdir is enabled
  const subDir = settings.autoSiteSubdir
    ? sanitizeSegment(safeSite.siteKey || 'other', 32, 'other')
    : '';

  // Determine prefix
  let prefix = safeSite.prefix;
  if (safeSite.isGeneric) {
    if (settings.includeGenericTitle && safeSite.genericTitle) {
      const cleanTitle = sanitizeSegment(safeSite.genericTitle, 44, '');
      const cleanSite = sanitizeSegment(safeSite.siteKey || 'web', 24, 'web');
      if (cleanTitle && cleanTitle.toLowerCase() !== cleanSite.toLowerCase()) {
        prefix = `${cleanSite}_${cleanTitle}`;
      } else {
        prefix = cleanTitle || cleanSite;
      }
    } else {
      prefix = sanitizeSegment(safeSite.siteKey || 'web', 24, 'web');
    }
  } else {
    prefix = sanitizeSegment(prefix || safeSite.siteKey || 'video', 80, 'video');
  }

  // Determine whether this capture is live
  const videoIsLive = Boolean(videoInfo && videoInfo.isLive);
  const isLive = Boolean(safeSite.isLive || videoIsLive);

  let middlePart = '';
  if (isLive) {
    if (safeSite.liveDuration) {
      middlePart = safeSite.liveDuration;
    } else if (!safeSite.omitLiveTagWhenNoDuration && !/(^|_)live/i.test(prefix)) {
      middlePart = 'live';
    }
  } else {
    const rawTime = videoInfo && Number.isFinite(videoInfo.currentTime) ? videoInfo.currentTime : 0;
    const offset = Number.isFinite(safeSite.timeOffsetSeconds) ? safeSite.timeOffsetSeconds : 0;
    middlePart = formatVideoTime(rawTime + offset);
  }

  const parts = [prefix];
  if (middlePart) parts.push(middlePart);
  parts.push(timestamp);

  const fileName = sanitizeSegment(parts.join('_'), 140, `capture_${timestamp}`) + '.' + ext;

  // Build relative path for chrome.downloads
  const baseDownloadDir = sanitizeSegment(settings.downloadsSubdir || '', 48, '');
  const pathSegments = [];
  if (baseDownloadDir) pathSegments.push(baseDownloadDir);
  if (subDir) pathSegments.push(subDir);
  pathSegments.push(fileName);

  return {
    ext,
    mime,
    subDir,
    fileName,
    downloadsRelativePath: pathSegments.join('/')
  };
}
