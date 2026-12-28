// Classic script (injected via chrome.scripting.executeScript into top frame)
// Also exports cleanly for Node.js unit testing.

(function (root) {
  if (root.__VCI_ADAPTERS__) return;

  function formatTimeHMS(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return (
      String(h).padStart(2, '0') + '_' +
      String(m).padStart(2, '0') + '_' +
      String(sec).padStart(2, '0')
    );
  }

  function cleanText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  // ============================================================
  // Bilibili Live Duration Parser (preserved from BilibiliVideoCaptureImage)
  // ============================================================
  function getBilibiliLiveDuration(doc) {
    // 1. Parse live_time Unix timestamp from window.__NEPTUNE_IS_MY_WAIFU__ script
    try {
      const scripts = doc.querySelectorAll('script');
      const prefix = 'window.__NEPTUNE_IS_MY_WAIFU__';
      for (let si = 0; si < scripts.length; si++) {
        const content = scripts[si].textContent || '';
        const idx = content.indexOf(prefix);
        if (idx === -1) continue;

        const eqIdx = content.indexOf('=', idx + prefix.length);
        if (eqIdx === -1) continue;

        const start = eqIdx + 1;
        let depth = 0;
        let inStr = false;
        let jsonStart = -1;
        for (let ci = start; ci < content.length; ci++) {
          const ch = content[ci];
          if (inStr) {
            if (ch === '\\') { ci++; continue; }
            if (ch === '"') inStr = false;
            continue;
          }
          if (ch === '"') { inStr = true; continue; }
          if (ch === '{') {
            if (depth === 0) jsonStart = ci;
            depth++;
          } else if (ch === '}') {
            depth--;
            if (depth === 0 && jsonStart !== -1) {
              const data = JSON.parse(content.substring(jsonStart, ci + 1));
              const liveTime = data?.roomInitRes?.data?.live_time;
              if (liveTime && liveTime > 0) {
                const now = Math.floor(Date.now() / 1000);
                const secs = now - liveTime;
                if (secs >= 60 && secs <= 86400) return formatTimeHMS(secs);
              }
              break;
            }
          }
        }
      }
    } catch {
      // ignore and fall back to DOM scan
    }

    // 2. Targeted DOM scan for HH:MM:SS
    const selectors = [
      "[class*='live-time']",
      "[class*='live-timer']",
      "[class*='room-header'] [class*='time']",
      "[class*='header-info'] [class*='time']",
      "[class*='live-status']",
      "[class*='live-info'] [class*='time']",
      "[class*='timer']",
      "[class*='duration']"
    ];

    for (let i = 0; i < selectors.length; i++) {
      const els = doc.querySelectorAll(selectors[i]);
      for (let j = 0; j < els.length; j++) {
        const m = cleanText(els[j].textContent).match(/(\d+):(\d+):(\d+)/);
        if (m) {
          const secs = parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
          if (secs >= 60 && secs <= 86400) return formatTimeHMS(secs);
        }
      }
    }

    // 3. Broad DOM fallback scan
    const allEls = doc.querySelectorAll('span, div, p, label');
    let best = null;
    for (let i = 0; i < allEls.length; i++) {
      const el = allEls[i];
      if (el.children && el.children.length > 0) continue;
      const text = cleanText(el.textContent);
      if (text.length > 24) continue;
      const m = text.match(/(\d+):(\d+):(\d+)/);
      if (m) {
        const secs = parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
        if (secs >= 60 && secs <= 86400) {
          if (best === null || secs < best) best = secs;
        }
      }
    }
    return best !== null ? formatTimeHMS(best) : null;
  }

  // ============================================================
  // Custom Adapter Registry (loaded dynamically from custom_adapters/)
  // ============================================================
  const customAdapters = [];
  const adapterHelpers = { cleanText, formatTimeHMS };

  function registerAdapter(adapter) {
    if (!adapter || typeof adapter.match !== 'function' || typeof adapter.extract !== 'function') {
      return false;
    }
    const id = adapter.id || '';
    if (id) {
      const idx = customAdapters.findIndex((a) => a.id === id);
      if (idx !== -1) {
        customAdapters[idx] = adapter;
        return true;
      }
    }
    customAdapters.push(adapter);
    return true;
  }

  function clearCustomAdapters() {
    customAdapters.length = 0;
  }

  function getExtraPlayerSelectors(loc) {
    let url = null;
    try {
      url = loc instanceof URL ? loc : new URL(loc ? loc.href : root.location.href);
    } catch {
      url = null;
    }

    const selectors = [];
    for (let i = 0; i < customAdapters.length; i++) {
      const adapter = customAdapters[i];
      if (!Array.isArray(adapter.playerSelectors) || adapter.playerSelectors.length === 0) {
        continue;
      }
      if (!url || safeMatch(adapter, url)) {
        for (let j = 0; j < adapter.playerSelectors.length; j++) {
          const s = adapter.playerSelectors[j];
          if (typeof s === 'string' && s.trim()) selectors.push(s.trim());
        }
      }
    }
    return Array.from(new Set(selectors));
  }

  function safeMatch(adapter, url) {
    try {
      return Boolean(adapter.match(url));
    } catch {
      return false;
    }
  }

  // ============================================================
  // Built-in Site Adapters (ordered by specificity)
  // ============================================================
  const ADAPTERS = [
    // 1. Bilibili Live
    {
      match: (url) => url.hostname === 'live.bilibili.com',
      extract: (doc, url) => {
        const m = url.pathname.match(/^\/(?:blanc\/)?(\d+)/);
        const id = m ? 'live' + m[1] : 'liveunknown';
        const liveDuration = getBilibiliLiveDuration(doc);
        return {
          siteKey: 'bilibili',
          siteLabel: 'Bilibili 直播',
          prefix: id,
          isLive: true,
          liveDuration,
          omitLiveTagWhenNoDuration: true,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 2. Bilibili Video / Bangumi / List
    {
      match: (url) => /(^|\.)bilibili\.com$/i.test(url.hostname),
      extract: (doc, url) => {
        let id = '';
        const bvMatch = url.pathname.match(/\/video\/(BV[\w]+|av\d+)/i);
        const bgMatch = url.pathname.match(/\/bangumi\/play\/(ep\d+|ss\d+)/i);
        const queryBvid = url.searchParams.get('bvid');

        if (bvMatch) {
          id = bvMatch[1];
        } else if (bgMatch) {
          id = bgMatch[1];
        } else if (queryBvid && /^BV[\w]+$/i.test(queryBvid)) {
          id = queryBvid;
        } else {
          id = 'unknown';
        }

        return {
          siteKey: 'bilibili',
          siteLabel: 'Bilibili',
          prefix: id,
          isLive: false,
          liveDuration: null,
          // Deliberate +1s alignment for Bilibili VOD playback time
          timeOffsetSeconds: 1,
          isGeneric: false
        };
      }
    },

    // 3. YouTube
    {
      match: (url) => /(^|\.)(youtube\.com|youtu\.be)$/i.test(url.hostname),
      extract: (doc, url) => {
        let id = '';
        let isLive = false;

        if (/youtu\.be$/i.test(url.hostname)) {
          id = url.pathname.replace(/^\/+/, '').split('/')[0] || '';
        } else if (url.pathname.startsWith('/watch')) {
          id = url.searchParams.get('v') || '';
        } else {
          const m = url.pathname.match(/^\/(shorts|live|embed)\/([^/?#]+)/i);
          if (m) {
            id = m[2];
            if (m[1].toLowerCase() === 'live') isLive = true;
          }
        }

        // Detect live player badge on /watch pages
        if (!isLive) {
          const liveBadge = doc.querySelector('.ytp-live-badge');
          if (liveBadge) {
            const style = root.getComputedStyle ? root.getComputedStyle(liveBadge) : null;
            if (!style || (style.display !== 'none' && style.visibility !== 'hidden')) {
              const cls = liveBadge.className || '';
              if (!/ytp-live-badge-is-livehead/.test(cls) || liveBadge.getAttribute('disabled') !== null) {
                // Only mark live when video element itself reports live or badge is genuinely visible
                const text = cleanText(liveBadge.textContent);
                if (text) isLive = true;
              }
            }
          }
        }

        return {
          siteKey: 'youtube',
          siteLabel: 'YouTube',
          prefix: id ? `yt_${id}` : 'youtube',
          isLive,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 4. Twitch
    {
      match: (url) => /(^|\.)twitch\.tv$/i.test(url.hostname),
      extract: (doc, url) => {
        const vod = url.pathname.match(/^\/videos\/(\d+)/i);
        const clip = url.pathname.match(/\/clip\/([^/?#]+)/i);
        const channel = url.pathname.match(/^\/([^/?#]+)/i);

        if (vod) {
          return {
            siteKey: 'twitch',
            siteLabel: 'Twitch',
            prefix: `twitch_vod_${vod[1]}`,
            isLive: false,
            liveDuration: null,
            timeOffsetSeconds: 0,
            isGeneric: false
          };
        }
        if (clip) {
          return {
            siteKey: 'twitch',
            siteLabel: 'Twitch',
            prefix: `twitch_clip_${clip[1].slice(0, 32)}`,
            isLive: false,
            liveDuration: null,
            timeOffsetSeconds: 0,
            isGeneric: false
          };
        }
        const chName = channel && !['directory', 'downloads', 'jobs', 'turbo'].includes(channel[1].toLowerCase())
          ? channel[1]
          : 'live';
        return {
          siteKey: 'twitch',
          siteLabel: 'Twitch',
          prefix: `twitch_${chName}`,
          isLive: true,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 5. Douyu (斗鱼)
    {
      match: (url) => /(^|\.)douyu\.com$/i.test(url.hostname),
      extract: (doc, url) => {
        const rid = url.searchParams.get('rid') || (url.pathname.match(/^\/(\d+)/) || [])[1] || 'room';
        return {
          siteKey: 'douyu',
          siteLabel: '斗鱼',
          prefix: `douyu_${rid}`,
          isLive: true,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 6. Huya (虎牙)
    {
      match: (url) => /(^|\.)huya\.com$/i.test(url.hostname),
      extract: (doc, url) => {
        const m = url.pathname.match(/^\/([^/?#]+)/);
        const rid = m ? m[1] : 'room';
        return {
          siteKey: 'huya',
          siteLabel: '虎牙',
          prefix: `huya_${rid}`,
          isLive: true,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 7. Douyin (抖音)
    {
      match: (url) => /(^|\.)douyin\.com$/i.test(url.hostname),
      extract: (doc, url) => {
        const isLiveHost = url.hostname === 'live.douyin.com';
        const m = url.pathname.match(/\/(?:video|note)\/(\d+)/) || url.pathname.match(/^\/(\d+)/);
        const modalId = url.searchParams.get('modal_id');
        const id = modalId || (m ? m[1] : '');
        return {
          siteKey: 'douyin',
          siteLabel: isLiveHost ? '抖音直播' : '抖音',
          prefix: id ? `douyin_${id}` : 'douyin',
          isLive: isLiveHost,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 8. Xiaohongshu (小红书)
    {
      match: (url) => /(^|\.)xiaohongshu\.com$/i.test(url.hostname),
      extract: (doc, url) => {
        const m = url.pathname.match(/\/(?:explore|discovery\/item)\/([\w]+)/);
        return {
          siteKey: 'xiaohongshu',
          siteLabel: '小红书',
          prefix: m ? `xhs_${m[1]}` : 'xhs',
          isLive: false,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 9. X / Twitter
    {
      match: (url) => /(^|\.)(x\.com|twitter\.com)$/i.test(url.hostname),
      extract: (doc, url) => {
        const status = url.pathname.match(/\/([^/?#]+)\/status\/(\d+)/);
        const prefix = status ? `x_${status[1]}_${status[2]}` : 'x_video';
        return {
          siteKey: 'x',
          siteLabel: 'X',
          prefix,
          isLive: false,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 10. AcFun
    {
      match: (url) => /(^|\.)acfun\.cn$/i.test(url.hostname),
      extract: (doc, url) => {
        const isLive = url.hostname.startsWith('live.');
        const m = url.pathname.match(/\/(ac\d+|aa\d+)/i) || url.pathname.match(/^\/live\/(\d+)/i);
        return {
          siteKey: 'acfun',
          siteLabel: 'AcFun',
          prefix: m ? (isLive ? `aclive_${m[1]}` : m[1]) : 'acfun',
          isLive,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 11. Niconico
    {
      match: (url) => /(^|\.)nicovideo\.jp$/i.test(url.hostname),
      extract: (doc, url) => {
        const isLive = url.hostname.startsWith('live.');
        const m = url.pathname.match(/\/watch\/([a-z]{2}\d+)/i);
        return {
          siteKey: 'niconico',
          siteLabel: 'Niconico',
          prefix: m ? m[1] : 'niconico',
          isLive,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },

    // 12. iQiyi / Tencent Video / Youku
    {
      match: (url) => /(^|\.)iqiyi\.com$/i.test(url.hostname),
      extract: (doc) => {
        const title = cleanText(doc.title).replace(/[-_–—|].*爱奇艺.*$/, '').trim();
        return {
          siteKey: 'iqiyi',
          siteLabel: '爱奇艺',
          prefix: title || 'iqiyi',
          isLive: false,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },
    {
      match: (url) => /(^|\.)v\.qq\.com$/i.test(url.hostname),
      extract: (doc) => {
        const title = cleanText(doc.title).replace(/[-_–—|].*腾讯视频.*$/, '').trim();
        return {
          siteKey: 'qqvideo',
          siteLabel: '腾讯视频',
          prefix: title || 'qqvideo',
          isLive: false,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    },
    {
      match: (url) => /(^|\.)youku\.com$/i.test(url.hostname),
      extract: (doc) => {
        const title = cleanText(doc.title).replace(/[-_–—|].*优酷.*$/, '').trim();
        return {
          siteKey: 'youku',
          siteLabel: '优酷',
          prefix: title || 'youku',
          isLive: false,
          liveDuration: null,
          timeOffsetSeconds: 0,
          isGeneric: false
        };
      }
    }
  ];

  /**
   * Extract a clean folder-friendly siteKey from an arbitrary URL.
   */
  function deriveGenericSiteKey(url) {
    if (url.protocol === 'file:') return 'local';
    let host = (url.hostname || 'web').toLowerCase();

    // IP address or localhost
    if (host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return host.replace(/\./g, '_');
    }

    // Strip common non-identifying prefixes
    host = host.replace(/^(www|m|mobile|v|video|play|watch)\./, '');
    const parts = host.split('.').filter(Boolean);
    if (parts.length <= 1) return parts[0] || 'web';

    // Handle multi-part public suffixes like .co.jp, .com.cn, .org.cn, .co.uk
    const lastTwo = parts.slice(-2).join('.');
    const multiPartTlds = new Set([
      'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
      'co.jp', 'ne.jp', 'or.jp', 'co.uk', 'org.uk',
      'com.tw', 'com.hk', 'com.au', 'co.kr'
    ]);

    if (multiPartTlds.has(lastTwo) && parts.length >= 3) {
      return parts[parts.length - 3];
    }
    return parts[parts.length - 2];
  }

  function extractSiteInfo(doc, loc) {
    let url;
    try {
      url = loc instanceof URL ? loc : new URL(loc ? loc.href : root.location.href);
    } catch {
      return {
        siteKey: 'other',
        siteLabel: 'Web',
        prefix: 'video',
        genericTitle: cleanText(doc?.title),
        isLive: false,
        liveDuration: null,
        timeOffsetSeconds: 0,
        isGeneric: true
      };
    }

    // 1. User-defined custom adapters take highest priority
    for (let i = 0; i < customAdapters.length; i++) {
      if (safeMatch(customAdapters[i], url)) {
        try {
          const res = customAdapters[i].extract(doc, url, adapterHelpers);
          if (res && typeof res === 'object') return res;
        } catch {
          // continue to next adapter if custom adapter throws
        }
      }
    }

    // 2. Built-in adapters
    for (let i = 0; i < ADAPTERS.length; i++) {
      if (ADAPTERS[i].match(url)) {
        try {
          return ADAPTERS[i].extract(doc, url, adapterHelpers);
        } catch {
          break;
        }
      }
    }

    const siteKey = deriveGenericSiteKey(url);
    const title = cleanText(doc?.title);
    return {
      siteKey,
      siteLabel: url.hostname || siteKey,
      prefix: siteKey,
      genericTitle: title,
      isLive: false,
      liveDuration: null,
      timeOffsetSeconds: 0,
      isGeneric: true
    };
  }

  const api = {
    extractSiteInfo,
    deriveGenericSiteKey,
    registerAdapter,
    clearCustomAdapters,
    getExtraPlayerSelectors
  };
  root.__VCI_ADAPTERS__ = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
