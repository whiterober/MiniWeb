(() => {
  const STORAGE_KEY = "pinnedLinks";
  const ENABLED_KEY = "overlayEnabled";
  const ROOT_ID = "miniweb-overlay-root";
  const DEFAULT_ICON =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23e2e8f0'/%3E%3Cpath d='M18 22h28v20H18z' fill='%2394a3b8'/%3E%3Ccircle cx='26' cy='30' r='3' fill='%23e2e8f0'/%3E%3C/svg%3E";

  let root = null;

  const SYNC_PREF_KEY = "syncEnabledV1";
  let _syncEnabled = true;
  void chrome.storage.local.get(SYNC_PREF_KEY).then((r) => {
    if (SYNC_PREF_KEY in r) { _syncEnabled = r[SYNC_PREF_KEY] !== false; }
  }).catch(() => {});
  function dataStorage() {
    return _syncEnabled ? chrome.storage.sync : chrome.storage.local;
  }

  const LINKS_META_KEY = "pinnedLinks__meta";
  const LINKS_SHARD_PREFIX = "pinnedLinks__s";
  const LINKS_LOCAL_BACKUP_KEY = "pinnedLinksLocalBackupV1";
  const SYNC_ITEM_SOFT_LIMIT = 7000;

  function splitJsonByBytes(json, limit) {
    const encoder = new TextEncoder();
    const shards = [];
    let current = "";
    let size = 0;
    for (const ch of json) {
      const bytes = encoder.encode(ch).length;
      if (size + bytes > limit && current) {
        shards.push(current);
        current = "";
        size = 0;
      }
      current += ch;
      size += bytes;
    }
    if (current) {
      shards.push(current);
    }
    return shards;
  }

  async function readLinksCompat() {
    try {
      const area = dataStorage();
      const all = await area.get([STORAGE_KEY, LINKS_META_KEY]);
      const meta = all[LINKS_META_KEY];
      if (meta && Number(meta.count) > 0) {
        const keys = [];
        for (let i = 0; i < Number(meta.count); i += 1) {
          keys.push(LINKS_SHARD_PREFIX + i);
        }
        const shards = await area.get(keys);
        const json = keys.map((key) => (typeof shards[key] === "string" ? shards[key] : "")).join("");
        try {
          const parsed = JSON.parse(json);
          if (Array.isArray(parsed)) {
            return parsed;
          }
        } catch {
          // fall through to legacy key
        }
      }
      if (Array.isArray(all[STORAGE_KEY])) {
        return all[STORAGE_KEY];
      }
    } catch {
      // ignore
    }
    try {
      const local = await chrome.storage.local.get(LINKS_LOCAL_BACKUP_KEY);
      if (Array.isArray(local[LINKS_LOCAL_BACKUP_KEY])) {
        return local[LINKS_LOCAL_BACKUP_KEY];
      }
    } catch {
      // ignore
    }
    return [];
  }

  async function writeLinksCompat(list) {
    const area = dataStorage();
    const json = JSON.stringify(list);
    const totalBytes = new TextEncoder().encode(json).length;
    let staleKeys = [];
    try {
      const all = await area.get(null);
      staleKeys = Object.keys(all).filter(
        (key) => key === STORAGE_KEY || key === LINKS_META_KEY || key.startsWith(LINKS_SHARD_PREFIX)
      );
    } catch {
      // ignore
    }
    if (totalBytes <= SYNC_ITEM_SOFT_LIMIT) {
      await area.set({ [STORAGE_KEY]: list });
      const toRemove = staleKeys.filter((key) => key === LINKS_META_KEY || key.startsWith(LINKS_SHARD_PREFIX));
      if (toRemove.length > 0) {
        await area.remove(toRemove);
      }
    } else {
      const shards = splitJsonByBytes(json, SYNC_ITEM_SOFT_LIMIT);
      const payload = {};
      shards.forEach((shard, index) => {
        payload[LINKS_SHARD_PREFIX + index] = shard;
      });
      payload[LINKS_META_KEY] = { v: 1, count: shards.length, updatedAt: Date.now() };
      await area.set(payload);
      const kept = new Set(shards.map((_, index) => LINKS_SHARD_PREFIX + index));
      const toRemove = staleKeys.filter(
        (key) => key === STORAGE_KEY || (key.startsWith(LINKS_SHARD_PREFIX) && !kept.has(key))
      );
      if (toRemove.length > 0) {
        await area.remove(toRemove);
      }
    }
    try {
      await chrome.storage.local.set({ [LINKS_LOCAL_BACKUP_KEY]: list });
    } catch {
      // ignore
    }
  }

  function t(key, substitutions, fallback = "") {
    try {
      const value = chrome.i18n?.getMessage(key, substitutions);
      if (value) {
        return value;
      }
    } catch {
      // ignore
    }
    return fallback || key;
  }

  init().catch((error) => {
    console.error("MiniWeb overlay init failed", error);
  });

  async function init() {
    bindRuntimeEvents();

    const state = await dataStorage().get([ENABLED_KEY]);
    if (state[ENABLED_KEY]) {
      await mountOrRefresh();
    }
  }

  function bindRuntimeEvents() {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === "miniweb-overlay-enable") {
        void enableOverlay();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" && area !== "sync") {
        return;
      }

      if (area === "local" && SYNC_PREF_KEY in changes) {
        _syncEnabled = changes[SYNC_PREF_KEY].newValue !== false;
      }

      if (changes[ENABLED_KEY]) {
        const enabled = Boolean(changes[ENABLED_KEY].newValue);
        if (enabled) {
          void mountOrRefresh();
        } else {
          unmountOverlay();
        }
      }

      if ((changes[STORAGE_KEY] || changes[LINKS_META_KEY]) && root) {
        void mountOrRefresh();
      }
    });
  }

  async function enableOverlay() {
    await dataStorage().set({ [ENABLED_KEY]: true });
    await mountOrRefresh();
  }

  async function mountOrRefresh() {
    const state = await dataStorage().get(ENABLED_KEY);
    if (!state[ENABLED_KEY]) {
      return;
    }

    const links = await readLinksCompat();
    renderOverlay(links);
  }

  function renderOverlay(links) {
    if (!root) {
      root = document.createElement("div");
      root.id = ROOT_ID;
      document.documentElement.appendChild(root);
    }

    document.documentElement.classList.add("miniweb-overlay-on");

    root.innerHTML = "";
    const bar = document.createElement("div");
    bar.className = "miniweb-bar";

    const brand = document.createElement("div");
    brand.className = "miniweb-brand";
    brand.textContent = "MiniWeb";

    const linksWrap = document.createElement("div");
    linksWrap.className = "miniweb-links";

    for (const link of links) {
      if (!link || typeof link.url !== "string") {
        continue;
      }

      const button = document.createElement("button");
      button.className = "miniweb-item";
      button.type = "button";
      button.title = `${link.title || link.url}\n${link.url}`;

      const image = document.createElement("img");
      image.src = link.faviconUrl || DEFAULT_ICON;
      image.alt = String(link.title || "link");
      image.onerror = () => {
        image.src = DEFAULT_ICON;
      };

      button.appendChild(image);
      button.addEventListener("click", () => {
        window.location.assign(link.url);
      });

      linksWrap.appendChild(button);
    }

    const actions = document.createElement("div");
    actions.className = "miniweb-actions";

    const pinButton = document.createElement("button");
    pinButton.className = "miniweb-btn";
    pinButton.type = "button";
    pinButton.textContent = t("overlayPinCurrent", undefined, "Pin 当前页");
    pinButton.addEventListener("click", () => {
      void pinCurrentPage();
    });

    const closeButton = document.createElement("button");
    closeButton.className = "miniweb-btn";
    closeButton.type = "button";
    closeButton.textContent = t("overlayClose", undefined, "关闭");
    closeButton.addEventListener("click", () => {
      void dataStorage().set({ [ENABLED_KEY]: false });
    });

    actions.appendChild(pinButton);
    actions.appendChild(closeButton);

    bar.appendChild(brand);
    bar.appendChild(linksWrap);
    bar.appendChild(actions);
    root.appendChild(bar);
  }

  async function pinCurrentPage() {
    const url = window.location.href;
    if (!/^https?:\/\//.test(url)) {
      return;
    }

    const links = await readLinksCompat();

    const record = {
      id: `link_${hash(url)}`,
      title: String(document.title || url).slice(0, 180),
      url,
      faviconUrl: getFavicon(url),
      createdAt: Date.now()
    };

    const next = links.filter((item) => item && item.url !== record.url);
    next.unshift(record);
    await writeLinksCompat(next);
  }

  function getFavicon(url) {
    const base = chrome.runtime.getURL("/_favicon/");
    const query = new URLSearchParams({ pageUrl: url, size: "32" });
    return `${base}?${query.toString()}`;
  }

  function hash(input) {
    let h = 0;
    for (let i = 0; i < input.length; i += 1) {
      h = (h << 5) - h + input.charCodeAt(i);
      h |= 0;
    }
    return Math.abs(h);
  }

  function unmountOverlay() {
    if (root) {
      root.remove();
      root = null;
    }
    document.documentElement.classList.remove("miniweb-overlay-on");
  }
})();
