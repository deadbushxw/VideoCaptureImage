// Classic script injected into the top frame on demand.
// Provides:
// 1. Isolated Shadow DOM Toast notifications (works inside fullscreen elements too!)
// 2. Top-frame Clipboard image write helper (for cross-origin iframe / L2 captures)

(function (root) {
  if (root.__VCI_UI__) return;

  const HOST_ID = 'vci-toast-host-root';
  let hideTimer = null;

  async function writeClipboardFromDataUrl(pngDataUrl) {
    if (!window.isSecureContext || !navigator.clipboard || typeof ClipboardItem === 'undefined') {
      return { ok: false, reason: 'INSECURE_CONTEXT' };
    }
    try {
      const resp = await fetch(pngDataUrl);
      const blob = await resp.blob();
      const pngBlob = blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err?.name || 'CLIPBOARD_ERROR', message: String(err?.message || err) };
    }
  }

  function getToastMountTarget() {
    let fs = document.fullscreenElement || document.webkitFullscreenElement;
    while (fs && fs.shadowRoot && fs.shadowRoot.fullscreenElement) {
      fs = fs.shadowRoot.fullscreenElement;
    }
    return fs || document.documentElement || document.body;
  }

  function removeExistingToast() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();
    // Also clean up if previously mounted inside a fullscreen container
    const fs = getToastMountTarget();
    if (fs && fs !== document.documentElement && fs !== document.body) {
      const inFs = fs.querySelector('#' + HOST_ID);
      if (inFs) inFs.remove();
    }
  }

  function showToast(options = {}) {
    removeExistingToast();

    const {
      type = 'success',      // 'success' | 'warning' | 'error' | 'info'
      title = '截图完成',
      detail = '',
      subDetail = '',
      thumbDataUrl = null,
      action = null,         // { label: string, message: object }
      duration = action ? 7500 : 3000
    } = options;

    const mountTarget = getToastMountTarget();
    if (!mountTarget) return;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'right: 20px',
      'bottom: 20px',
      'z-index: 2147483647',
      'pointer-events: none'
    ].join(' !important; ') + ' !important;';

    const shadow = host.attachShadow({ mode: 'closed' });

    const accentMap = {
      success: '#10b981',
      warning: '#f59e0b',
      error: '#ef4444',
      info: '#3b82f6'
    };
    const iconMap = {
      success: '✓',
      warning: '!',
      error: '✕',
      info: 'i'
    };
    const accent = accentMap[type] || accentMap.info;
    const iconChar = iconMap[type] || iconMap.info;

    const style = document.createElement('style');
    style.textContent = `
      .card {
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 240px;
        max-width: 400px;
        padding: 11px 14px;
        border-radius: 12px;
        background: rgba(18, 22, 31, 0.92);
        color: #f8fafc;
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.42), 0 0 0 1px rgba(0, 0, 0, 0.25);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 13px;
        line-height: 1.4;
        opacity: 0;
        transform: translateY(12px) scale(0.98);
        transition: opacity 0.2s ease, transform 0.2s ease;
      }
      .card.show {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
      .badge {
        flex: 0 0 auto;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: ${accent};
        color: #fff;
        font-weight: 700;
        font-size: 13px;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .thumb {
        flex: 0 0 auto;
        width: 68px;
        height: 40px;
        object-fit: cover;
        border-radius: 6px;
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: #000;
      }
      .body {
        flex: 1 1 auto;
        min-width: 0;
      }
      .title {
        font-weight: 600;
        font-size: 13px;
        color: #ffffff;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .detail {
        margin-top: 2px;
        font-size: 12px;
        color: #cbd5e1;
        word-break: break-all;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .sub {
        margin-top: 2px;
        font-size: 11px;
        color: #94a3b8;
      }
      .actions {
        margin-top: 8px;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .btn {
        appearance: none;
        border: none;
        border-radius: 7px;
        padding: 5px 11px;
        background: #2563eb;
        color: #fff;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease;
      }
      .btn:hover {
        background: #1d4ed8;
      }
      .close {
        flex: 0 0 auto;
        align-self: flex-start;
        background: transparent;
        border: none;
        color: #94a3b8;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
        padding: 2px 4px;
        border-radius: 4px;
      }
      .close:hover {
        color: #fff;
        background: rgba(255, 255, 255, 0.1);
      }
    `;

    const card = document.createElement('div');
    card.className = 'card';

    if (thumbDataUrl) {
      const img = document.createElement('img');
      img.className = 'thumb';
      img.src = thumbDataUrl;
      card.appendChild(img);
    } else {
      const badge = document.createElement('div');
      badge.className = 'badge';
      badge.textContent = iconChar;
      card.appendChild(badge);
    }

    const body = document.createElement('div');
    body.className = 'body';

    const titleEl = document.createElement('div');
    titleEl.className = 'title';
    titleEl.textContent = title;
    body.appendChild(titleEl);

    if (detail) {
      const detailEl = document.createElement('div');
      detailEl.className = 'detail';
      detailEl.textContent = detail;
      body.appendChild(detailEl);
    }

    if (subDetail) {
      const subEl = document.createElement('div');
      subEl.className = 'sub';
      subEl.textContent = subDetail;
      body.appendChild(subEl);
    }

    if (action && action.label) {
      const actionsEl = document.createElement('div');
      actionsEl.className = 'actions';
      const btn = document.createElement('button');
      btn.className = 'btn';
      btn.type = 'button';
      btn.textContent = action.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        try {
          chrome.runtime.sendMessage(action.message || { action: 'openFolderSetup' });
        } catch {
          // ignore
        }
        dismiss();
      });
      actionsEl.appendChild(btn);
      body.appendChild(actionsEl);
    }

    card.appendChild(body);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'close';
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dismiss();
    });
    card.appendChild(closeBtn);

    shadow.appendChild(style);
    shadow.appendChild(card);
    mountTarget.appendChild(host);

    const dismiss = () => {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      card.classList.remove('show');
      setTimeout(() => {
        if (host.parentNode) host.parentNode.removeChild(host);
      }, 220);
    };

    const scheduleDismiss = () => {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(dismiss, duration);
    };

    card.addEventListener('mouseenter', () => {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    });
    card.addEventListener('mouseleave', scheduleDismiss);

    requestAnimationFrame(() => {
      card.classList.add('show');
    });
    scheduleDismiss();
    return { ok: true };
  }

  root.__VCI_UI__ = {
    showToast,
    writeClipboardFromDataUrl
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
