// Classic script injected into all frames on demand via chrome.scripting.executeScript.
// Handles Shadow DOM traversal, multi-video scoring, L1 OffscreenCanvas capture,
// and exact cross-origin iframe viewport rect calculation for L2 fallback.

(function (root) {
  if (root.__VCI_PROBE__) return;

  const candidateMap = new Map();
  let candidateSeq = 0;
  let lastContextClick = { x: -1, y: -1, ts: 0 };

  const KNOWN_PLAYER_SELECTORS = [
    '.bpx-player-video-wrap video',
    '.video-player-mount video',
    '.live-player-mount video',
    '#live-player video',
    '.live-video-player video',
    '.art-video',
    '.artplayer-app video',
    '.html5-main-video',
    '.dplayer-video',
    '.xgplayer video',
    '.vjs-tech',
    '.plyr video',
    '[data-a-target="player-overlay-click-handler"] video'
  ];

  // Passively remember the latest right-click position for multi-video feeds
  try {
    document.addEventListener('contextmenu', (e) => {
      lastContextClick = { x: e.clientX, y: e.clientY, ts: Date.now() };
    }, true);
  } catch {
    // ignore
  }

  // ============================================================
  // Recursive DOM + Open Shadow DOM Traversal
  // ============================================================
  function queryAllDeep(selector, startRoot = document) {
    const results = [];
    const seenRoots = new Set();

    function walk(node) {
      if (!node || seenRoots.has(node)) return;
      seenRoots.add(node);

      if (typeof node.querySelectorAll === 'function') {
        const matched = node.querySelectorAll(selector);
        for (let i = 0; i < matched.length; i++) {
          results.push(matched[i]);
        }

        const all = node.querySelectorAll('*');
        for (let i = 0; i < all.length; i++) {
          if (all[i].shadowRoot) {
            walk(all[i].shadowRoot);
          }
        }
      }
    }

    walk(startRoot);
    return Array.from(new Set(results));
  }

  function getDeepFullscreenElement() {
    let el = document.fullscreenElement || document.webkitFullscreenElement || null;
    while (el && el.shadowRoot && el.shadowRoot.fullscreenElement) {
      el = el.shadowRoot.fullscreenElement;
    }
    return el;
  }

  function isKnownPlayerVideo(video, extraSelectors) {
    for (let i = 0; i < KNOWN_PLAYER_SELECTORS.length; i++) {
      try {
        if (video.matches(KNOWN_PLAYER_SELECTORS[i])) return true;
      } catch {
        // ignore invalid selector
      }
    }
    if (Array.isArray(extraSelectors)) {
      for (let i = 0; i < extraSelectors.length; i++) {
        try {
          if (video.matches(extraSelectors[i])) return true;
        } catch {
          // ignore invalid selector
        }
      }
    }
    return false;
  }

  // ============================================================
  // Cross-Origin Iframe Offset Resolution (for L2 captureVisibleTab crop)
  // ============================================================
  function getIframeContentBox(iframe) {
    const r = iframe.getBoundingClientRect();
    const cs = window.getComputedStyle(iframe);
    const bl = parseFloat(cs.borderLeftWidth) || 0;
    const bt = parseFloat(cs.borderTopWidth) || 0;
    const br = parseFloat(cs.borderRightWidth) || 0;
    const bb = parseFloat(cs.borderBottomWidth) || 0;
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    const pr = parseFloat(cs.paddingRight) || 0;
    const pb = parseFloat(cs.paddingBottom) || 0;
    return {
      left: r.left + bl + pl,
      top: r.top + bt + pt,
      width: Math.max(0, r.width - bl - br - pl - pr),
      height: Math.max(0, r.height - bt - bb - pt - pb)
    };
  }

  function clampRect(rect, minX, minY, maxX, maxY) {
    const x1 = Math.max(minX, rect.x);
    const y1 = Math.max(minY, rect.y);
    const x2 = Math.min(maxX, rect.x + rect.width);
    const y2 = Math.min(maxY, rect.y + rect.height);
    return {
      x: x1,
      y: y1,
      width: Math.max(0, x2 - x1),
      height: Math.max(0, y2 - y1)
    };
  }

  // Parent listener: translates child-frame rect into parent coordinates and forwards upward
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.__vciOffsetReq !== true || !event.ports || !event.ports[0]) return;

    const replyPort = event.ports[0];
    const iframes = queryAllDeep('iframe', document);
    let matchedIframe = null;
    for (let i = 0; i < iframes.length; i++) {
      try {
        if (iframes[i].contentWindow === event.source) {
          matchedIframe = iframes[i];
          break;
        }
      } catch {
        // ignore
      }
    }

    if (!matchedIframe) {
      replyPort.postMessage({ ok: false });
      return;
    }

    const box = getIframeContentBox(matchedIframe);
    const childW = data.childInnerWidth || box.width || 1;
    const childH = data.childInnerHeight || box.height || 1;
    const scaleX = box.width / childW;
    const scaleY = box.height / childH;

    let translated = {
      x: box.left + data.rect.x * scaleX,
      y: box.top + data.rect.y * scaleY,
      width: data.rect.width * scaleX,
      height: data.rect.height * scaleY
    };

    translated = clampRect(translated, 0, 0, window.innerWidth, window.innerHeight);

    if (window === window.top) {
      replyPort.postMessage({
        ok: true,
        rect: translated,
        dpr: window.devicePixelRatio || 1
      });
      return;
    }

    // Forward recursively to parent frame
    const upChannel = new MessageChannel();
    const timer = setTimeout(() => {
      replyPort.postMessage({ ok: false });
    }, 500);

    upChannel.port1.onmessage = (upEvent) => {
      clearTimeout(timer);
      replyPort.postMessage(upEvent.data);
    };

    window.parent.postMessage(
      {
        __vciOffsetReq: true,
        rect: translated,
        childInnerWidth: window.innerWidth,
        childInnerHeight: window.innerHeight
      },
      '*',
      [upChannel.port2]
    );
  });

  function resolveTopViewportRect(localRect) {
    const clampedLocal = clampRect(localRect, 0, 0, window.innerWidth, window.innerHeight);
    if (window === window.top) {
      return Promise.resolve({
        ok: true,
        rect: clampedLocal,
        dpr: window.devicePixelRatio || 1
      });
    }

    // Fast path for same-origin iframe chain
    try {
      let curWin = window;
      let curRect = { ...clampedLocal };
      while (curWin !== curWin.top) {
        const fe = curWin.frameElement;
        if (!fe) throw new Error('cross-origin');
        const box = getIframeContentBox(fe);
        const scaleX = box.width / (curWin.innerWidth || box.width || 1);
        const scaleY = box.height / (curWin.innerHeight || box.height || 1);
        curRect = {
          x: box.left + curRect.x * scaleX,
          y: box.top + curRect.y * scaleY,
          width: curRect.width * scaleX,
          height: curRect.height * scaleY
        };
        curWin = curWin.parent;
        curRect = clampRect(curRect, 0, 0, curWin.innerWidth, curWin.innerHeight);
      }
      return Promise.resolve({
        ok: true,
        rect: curRect,
        dpr: curWin.devicePixelRatio || window.devicePixelRatio || 1
      });
    } catch {
      // Cross-origin postMessage handshake up to window.top
      return new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => {
          resolve({
            ok: false,
            rect: clampedLocal,
            dpr: window.devicePixelRatio || 1
          });
        }, 700);

        channel.port1.onmessage = (e) => {
          clearTimeout(timer);
          resolve(e.data || { ok: false, rect: clampedLocal, dpr: window.devicePixelRatio || 1 });
        };

        try {
          window.parent.postMessage(
            {
              __vciOffsetReq: true,
              rect: clampedLocal,
              childInnerWidth: window.innerWidth,
              childInnerHeight: window.innerHeight
            },
            '*',
            [channel.port2]
          );
        } catch {
          clearTimeout(timer);
          resolve({ ok: false, rect: clampedLocal, dpr: window.devicePixelRatio || 1 });
        }
      });
    }
  }

  // ============================================================
  // Accurate Rendered Video Content Rect (respects object-fit / object-position)
  // ============================================================
  function parsePositionRatio(token, containerSize, contentSize) {
    if (!token) return 0.5;
    if (token === 'left' || token === 'top') return 0;
    if (token === 'center') return 0.5;
    if (token === 'right' || token === 'bottom') return 1;
    if (token.endsWith('%')) {
      const pct = parseFloat(token);
      return Number.isFinite(pct) ? pct / 100 : 0.5;
    }
    if (token.endsWith('px')) {
      const px = parseFloat(token);
      const diff = containerSize - contentSize;
      if (Number.isFinite(px) && diff !== 0) return px / diff;
    }
    return 0.5;
  }

  function computeVideoContentRect(video) {
    const r = video.getBoundingClientRect();
    const cs = window.getComputedStyle(video);
    const bl = parseFloat(cs.borderLeftWidth) || 0;
    const bt = parseFloat(cs.borderTopWidth) || 0;
    const br = parseFloat(cs.borderRightWidth) || 0;
    const bb = parseFloat(cs.borderBottomWidth) || 0;
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    const pr = parseFloat(cs.paddingRight) || 0;
    const pb = parseFloat(cs.paddingBottom) || 0;

    const boxX = r.left + bl + pl;
    const boxY = r.top + bt + pt;
    const boxW = Math.max(0, r.width - bl - br - pl - pr);
    const boxH = Math.max(0, r.height - bt - bb - pt - pb);

    if (!boxW || !boxH || !video.videoWidth || !video.videoHeight) {
      return { x: boxX, y: boxY, width: boxW, height: boxH };
    }

    const fit = (cs.objectFit || 'contain').toLowerCase();
    const posTokens = (cs.objectPosition || '50% 50%').trim().split(/\s+/);
    const posXToken = posTokens[0] || '50%';
    const posYToken = posTokens[1] || '50%';

    if (fit === 'fill' || fit === 'cover') {
      return { x: boxX, y: boxY, width: boxW, height: boxH };
    }

    const videoAspect = video.videoWidth / video.videoHeight;
    const boxAspect = boxW / boxH;

    let renderW = boxW;
    let renderH = boxH;

    if (fit === 'none') {
      renderW = Math.min(boxW, video.videoWidth);
      renderH = Math.min(boxH, video.videoHeight);
    } else {
      // 'contain' or 'scale-down'
      if (videoAspect > boxAspect) {
        renderW = boxW;
        renderH = boxW / videoAspect;
      } else {
        renderH = boxH;
        renderW = boxH * videoAspect;
      }
      if (fit === 'scale-down') {
        renderW = Math.min(renderW, video.videoWidth);
        renderH = Math.min(renderH, video.videoHeight);
      }
    }

    const rx = parsePositionRatio(posXToken, boxW, renderW);
    const ry = parsePositionRatio(posYToken, boxH, renderH);

    return {
      x: boxX + (boxW - renderW) * rx,
      y: boxY + (boxH - renderH) * ry,
      width: renderW,
      height: renderH
    };
  }

  // ============================================================
  // Video Candidate Scoring
  // ============================================================
  function scoreVideo(v, opts, fullscreenEl) {
    const rect = v.getBoundingClientRect();
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;

    const visX1 = Math.max(0, rect.left);
    const visY1 = Math.max(0, rect.top);
    const visX2 = Math.min(vw, rect.right);
    const visY2 = Math.min(vh, rect.bottom);
    const visW = Math.max(0, visX2 - visX1);
    const visH = Math.max(0, visY2 - visY1);
    const visibleArea = visW * visH;
    const totalArea = Math.max(1, rect.width * rect.height);
    const visibleRatio = Math.min(1, visibleArea / totalArea);

    const isPiP = document.pictureInPictureElement === v;
    const isFullscreen = Boolean(fullscreenEl && (fullscreenEl === v || fullscreenEl.contains(v)));
    const isPlaying = !v.paused && !v.ended;
    const isAudible = !v.muted && v.volume > 0;

    // Check style visibility
    let isHiddenByCss = false;
    try {
      const cs = window.getComputedStyle(v);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) {
        isHiddenByCss = true;
      }
    } catch {
      // ignore
    }

    let score = 0;

    if (isPiP) score += 50000;
    if (isFullscreen) score += 40000;

    // Right-click inside this exact video
    if (
      opts.isContextMenu &&
      opts.isPreferredFrame &&
      Date.now() - lastContextClick.ts < 12000 &&
      lastContextClick.x >= rect.left &&
      lastContextClick.x <= rect.right &&
      lastContextClick.y >= rect.top &&
      lastContextClick.y <= rect.bottom
    ) {
      score += 30000;
    }

    if (opts.isContextMenu && opts.isPreferredFrame) {
      score += 2500;
    }

    if (isPlaying) {
      score += 1500;
      if (isAudible) score += 450;
    } else if (v.currentTime > 0) {
      // High priority for paused main video that the user has been watching
      score += 320;
      if (isAudible) score += 120;
    }

    if (visibleArea > 0 && !isHiddenByCss) {
      score += Math.min(1100, Math.sqrt(visibleArea) * 1.1);
      score += visibleRatio * 300;

      // Center proximity bonus
      const cx = (visX1 + visX2) / 2;
      const cy = (visY1 + visY2) / 2;
      const dist = Math.hypot((cx - vw / 2) / vw, (cy - vh / 2) / vh);
      score += Math.max(0, 220 * (1 - dist));
    } else if (!isPiP && !isFullscreen) {
      // Offscreen or CSS-hidden video
      score -= isPlaying ? 350 : 2500;
    }

    if (isKnownPlayerVideo(v, opts.extraPlayerSelectors)) {
      score += 260;
    }

    // Prefer higher native resolution (helps pick main stream over tiny thumbnail videos)
    score += Math.min(240, Math.sqrt(v.videoWidth * v.videoHeight) / 8);

    // Slight penalty for tiny decorative/gif-like videos
    if (rect.width < 120 || rect.height < 80) {
      if (!isPiP && !isFullscreen) score -= 400;
    }

    return {
      score,
      isPiP,
      isFullscreen,
      isPlaying,
      isAudible,
      visibleArea,
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
    };
  }

  // ============================================================
  // Public API 1: probeFrame
  // ============================================================
  function probeFrame(opts = {}) {
    candidateMap.clear();

    const videos = queryAllDeep('video', document);
    const fullscreenEl = getDeepFullscreenElement();

    let best = null;
    let unloadedCount = 0;

    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      if (!v.videoWidth || !v.videoHeight || v.readyState < 2) {
        unloadedCount++;
        continue;
      }

      const metrics = scoreVideo(v, opts, fullscreenEl);
      if (!best || metrics.score > best.score) {
        const id = ++candidateSeq;
        candidateMap.set(id, v);
        const isLive = !Number.isFinite(v.duration) || v.duration === Infinity;
        best = {
          candidateId: id,
          score: metrics.score,
          isPlaying: metrics.isPlaying,
          isFullscreen: metrics.isFullscreen,
          isPiP: metrics.isPiP,
          videoWidth: v.videoWidth,
          videoHeight: v.videoHeight,
          currentTime: Number.isFinite(v.currentTime) ? v.currentTime : 0,
          duration: Number.isFinite(v.duration) ? v.duration : null,
          isLive,
          visibleArea: metrics.visibleArea
        };
      }
    }

    let siteInfo = null;
    if (window === window.top && root.__VCI_ADAPTERS__) {
      siteInfo = root.__VCI_ADAPTERS__.extractSiteInfo(document, window.location);
    }

    return {
      isTopFrame: window === window.top,
      videoCount: videos.length,
      unloadedCount,
      best,
      siteInfo
    };
  }

  // ============================================================
  // Helpers for Blob -> DataURL & DRM Black-Frame Check
  // ============================================================
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
      reader.readAsDataURL(blob);
    });
  }

  function isLikelyDrmBlackFrame(video, sourceCanvas) {
    // Only flag DRM if EME mediaKeys is active AND sampled pixels are completely black.
    // This prevents false positives on genuine dark/black transition scenes.
    if (!video.mediaKeys) return false;
    try {
      const sample = new OffscreenCanvas(16, 16);
      const sctx = sample.getContext('2d');
      sctx.drawImage(sourceCanvas, 0, 0, 16, 16);
      const data = sctx.getImageData(0, 0, 16, 16).data;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 2 || data[i + 1] > 2 || data[i + 2] > 2) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  async function tryWriteClipboardInFrame(pngBlob) {
    if (!window.isSecureContext || !navigator.clipboard || typeof ClipboardItem === 'undefined') {
      return false;
    }
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      return true;
    } catch {
      return false;
    }
  }

  // ============================================================
  // Public API 2: captureCandidate (L1 raw frame or TAINTED -> L2)
  // ============================================================
  async function captureCandidate(opts = {}) {
    const v = candidateMap.get(opts.candidateId);
    if (!v) {
      return { status: 'NOT_FOUND', error: '目标视频元素已失效' };
    }

    const w = v.videoWidth;
    const h = v.videoHeight;
    if (!w || !h) {
      return { status: 'NOT_READY', error: '视频尚未加载完成' };
    }

    const mime = opts.mime || 'image/png';
    const quality = typeof opts.quality === 'number' ? opts.quality : 0.92;
    const wantClipboard = Boolean(opts.copyToClipboard);

    try {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(v, 0, 0, w, h);

      // Export target format (throws SecurityError immediately if canvas is CORS-tainted)
      const encodeOpts = mime === 'image/png' ? { type: 'image/png' } : { type: mime, quality };
      const diskBlob = await canvas.convertToBlob(encodeOpts);

      // Check DRM black frame (only when EME mediaKeys active)
      if (isLikelyDrmBlackFrame(v, canvas)) {
        return {
          status: 'DRM_PROTECTED',
          width: w,
          height: h,
          error: '该视频受 DRM 版权保护，浏览器禁止直接读取视频帧像素'
        };
      }

      let clipboardCopied = false;
      let pngDataUrlForClipboard = null;

      if (wantClipboard) {
        const pngBlob = mime === 'image/png'
          ? diskBlob
          : await canvas.convertToBlob({ type: 'image/png' });

        // Fast path: write directly if we are in focused top secure frame
        if (window === window.top && document.hasFocus()) {
          clipboardCopied = await tryWriteClipboardInFrame(pngBlob);
        }

        // If inside an iframe (or write failed), return PNG dataUrl so top frame can attempt clipboard write
        if (!clipboardCopied && mime !== 'image/png') {
          pngDataUrlForClipboard = await blobToDataUrl(pngBlob);
        }
      }

      const dataUrl = await blobToDataUrl(diskBlob);

      // Generate lightweight preview thumbnail for Toast
      let thumbDataUrl = null;
      try {
        const tw = 96;
        const th = Math.max(36, Math.round((tw * h) / w));
        const tc = new OffscreenCanvas(tw, th);
        tc.getContext('2d').drawImage(canvas, 0, 0, tw, th);
        const tb = await tc.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
        thumbDataUrl = await blobToDataUrl(tb);
      } catch {
        // optional
      }

      return {
        status: 'OK',
        method: 'L1_RAW',
        width: w,
        height: h,
        mime,
        dataUrl,
        thumbDataUrl,
        clipboardCopied,
        pngDataUrlForClipboard: clipboardCopied ? null : (mime === 'image/png' ? dataUrl : pngDataUrlForClipboard),
        currentTime: Number.isFinite(v.currentTime) ? v.currentTime : 0,
        isLive: !Number.isFinite(v.duration) || v.duration === Infinity
      };
    } catch (err) {
      const msg = String(err?.message || err || '');
      const isSecurityErr =
        err?.name === 'SecurityError' ||
        /tainted|cross-origin|insecure/i.test(msg);

      if (isSecurityErr) {
        const contentRect = computeVideoContentRect(v);
        const topResult = await resolveTopViewportRect(contentRect);
        return {
          status: 'TAINTED',
          width: w,
          height: h,
          topRect: topResult.rect,
          dpr: topResult.dpr,
          rectResolved: topResult.ok,
          currentTime: Number.isFinite(v.currentTime) ? v.currentTime : 0,
          isLive: !Number.isFinite(v.duration) || v.duration === Infinity
        };
      }

      return {
        status: 'ERROR',
        error: msg || '截图导出失败'
      };
    }
  }

  root.__VCI_PROBE__ = {
    probeFrame,
    captureCandidate,
    queryAllDeep,
    computeVideoContentRect
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
