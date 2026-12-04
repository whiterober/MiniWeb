(function () {
  "use strict";

  // 常量
  const SITE_FIX_CONFIG_KEY = "siteFixRulesConfigV1";
  const AUTO_HIDE_SITES_KEY = "autoHideSitesV1";
  const NO_MAIN_FRAME_REWRITE_KEY = "noMainFrameRewriteHostsV1";
  const SYNC_PREF_KEY = "syncEnabledV1";
  const SYNC_DATA_KEYS = ["pinnedLinks", "siteFixRulesConfigV1", "noMainFrameRewriteHostsV1", "embedRuleHosts", "overlayEnabled"];
  const DEFAULT_NO_MAIN_FRAME_REWRITE_HOSTS = ["qq.xx.com"];
  const DEFAULT_AUTO_HIDE_SITE_PATTERNS = ["(^|\\.)gemini\\.google\\.com$"];

  const LINKS_STORAGE_KEY = "pinnedLinks";
  const LINKS_META_KEY = "pinnedLinks__meta";
  const LINKS_SHARD_PREFIX = "pinnedLinks__s";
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

  async function readLinksFromArea(area) {
    const all = await area.get([LINKS_STORAGE_KEY, LINKS_META_KEY]);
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
    return Array.isArray(all[LINKS_STORAGE_KEY]) ? all[LINKS_STORAGE_KEY] : [];
  }

  async function writeLinksToArea(area, list) {
    const json = JSON.stringify(list);
    const totalBytes = new TextEncoder().encode(json).length;
    let staleKeys = [];
    try {
      const all = await area.get(null);
      staleKeys = Object.keys(all).filter(
        (key) => key === LINKS_STORAGE_KEY || key === LINKS_META_KEY || key.startsWith(LINKS_SHARD_PREFIX)
      );
    } catch {
      // ignore
    }
    if (totalBytes <= SYNC_ITEM_SOFT_LIMIT) {
      await area.set({ [LINKS_STORAGE_KEY]: list });
      const toRemove = staleKeys.filter((key) => key === LINKS_META_KEY || key.startsWith(LINKS_SHARD_PREFIX));
      if (toRemove.length > 0) {
        await area.remove(toRemove);
      }
      return;
    }
    const shards = splitJsonByBytes(json, SYNC_ITEM_SOFT_LIMIT);
    const payload = {};
    shards.forEach((shard, index) => {
      payload[LINKS_SHARD_PREFIX + index] = shard;
    });
    payload[LINKS_META_KEY] = { v: 1, count: shards.length, updatedAt: Date.now() };
    await area.set(payload);
    const kept = new Set(shards.map((_, index) => LINKS_SHARD_PREFIX + index));
    const toRemove = staleKeys.filter(
      (key) => key === LINKS_STORAGE_KEY || (key.startsWith(LINKS_SHARD_PREFIX) && !kept.has(key))
    );
    if (toRemove.length > 0) {
      await area.remove(toRemove);
    }
  }

  const DEFAULT_SITE_FIX_RULES = [
    {
      id: "zashboard",
      enabled: true,
      matchType: "hrefRegex",
      pattern: "zashboard",
      selectors: [".need-blur"],
      useForEachRoot: false,
      useObserver: false,
      disableContextMenuPip: false,
      cookieSyncEnabled: true,
      doubleOpenCompensation: false,
      blockedRetryDelayMs: 260
    },
    {
      id: "home-assistant",
      enabled: true,
      matchType: "hostnameRegex",
      pattern: "(^|\\.)hass\\.example\\.com$",
      selectors: [".header", "app-header", "ha-top-app-bar-fixed", "hui-view-header", ".mdc-top-app-bar"],
      useForEachRoot: true,
      useObserver: true,
      disableContextMenuPip: false,
      cookieSyncEnabled: true,
      doubleOpenCompensation: false,
      blockedRetryDelayMs: 260
    },
    {
      id: "ariang",
      enabled: true,
      matchType: "hostnameRegex",
      pattern: "(^|\\.)ariang\\.example\\.com$",
      selectors: [".main-header"],
      useForEachRoot: false,
      useObserver: false,
      disableContextMenuPip: false,
      cookieSyncEnabled: true,
      doubleOpenCompensation: false,
      blockedRetryDelayMs: 260
    },
    {
      id: "deepseek",
      enabled: true,
      matchType: "hostnameRegex",
      pattern: "(^|\\.)chat\\.deepseek\\.com$",
      selectors: ["._2be88ba._1551317"],
      useForEachRoot: false,
      useObserver: false,
      disableContextMenuPip: false,
      cookieSyncEnabled: true,
      doubleOpenCompensation: false,
      blockedRetryDelayMs: 260
    },
    {
      id: "claude-new-body",
      enabled: true,
      matchType: "hrefRegex",
      pattern: "^https://claude\\.ai/new(?:/)?(?:[?#].*)?$",
      selectors: [
        "button[data-testid=\"pin-sidebar-toggle\"]",
        "button[aria-label=\"Use incognito\"]"
      ],
      useForEachRoot: false,
      useObserver: false,
      disableContextMenuPip: false,
      cookieSyncEnabled: true,
      doubleOpenCompensation: false,
      blockedRetryDelayMs: 260
    }
  ];
  const CLAUDE_NEW_BUTTON_SELECTORS = [
    "button[data-testid=\"pin-sidebar-toggle\"]",
    "button[aria-label=\"Use incognito\"]"
  ];

  // DOM 节点
  const rulesListEl    = document.getElementById("rulesList");
  const addRuleBtn     = document.getElementById("addRule");
  const resetBtn       = document.getElementById("resetDefaults");
  const saveBtn        = document.getElementById("saveRules");
  const statusEl       = document.getElementById("status");
  const rulesJsonEl    = document.getElementById("rulesJson");
  const syncFromJsonBtn = document.getElementById("syncFromJson");
  const manualAddUrlEl = document.getElementById("manualAddUrl");
  const manualAddTitleEl = document.getElementById("manualAddTitle");
  const manualAddStatusEl = document.getElementById("manualAddStatus");
  const manualAddSubmitBtn = document.getElementById("manualAddSubmit");
  const syncToggleEl   = document.getElementById("syncToggle");
  const syncStatusEl   = document.getElementById("syncStatus");
  const exportLinksBtn = document.getElementById("exportLinks");
  const importLinksBtn = document.getElementById("importLinks");
  const importLinksFileEl = document.getElementById("importLinksFile");
  const backupStatusEl = document.getElementById("backupStatus");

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

  function applyStaticI18n() {
    document.title = t("optionsPageTitle", undefined, "MiniWeb 扩展选项");
    document.getElementById("headTitle").textContent = t("optionsHeaderTitle", undefined, "MiniWeb 扩展选项");
    document.getElementById("headDesc").textContent = t("optionsHeaderDesc", undefined, "MiniWeb 扩展的配置页。下方可管理站点修复规则，解决特定网页与图标栏的兼容问题。");
    document.getElementById("guideTitle").textContent = t("optionsGuideTitle", undefined, "扩展说明");
    document.getElementById("guideIntro").textContent = t("optionsGuideIntro", undefined, "MiniWeb 是一个右键菜单启动的常用网页启动器，你可以把常用页面固定为图标并在小窗中快速切换。");
    document.getElementById("guideEntry").textContent = t("optionsGuideEntry", undefined, "入口：在任意网页点右键，菜单中选“当前页加入 MiniWeb”，即可将当前页固定为图标。");
    document.getElementById("guidePin").textContent = t("optionsGuidePin", undefined, "固定链接：支持右键菜单直接固定当前页，也可在本页最下方“手动加入链接”处填写网址加入。");
    document.getElementById("guideOpen").textContent = t("optionsGuideOpen", undefined, "点击图标：在小窗内切换到该链接。若站点限制内嵌加载，内容区会显示错误提示，此时可改用 Ctrl+点击或右键图标方式打开。");
    document.getElementById("guideCtrlClick").textContent = t("optionsGuideCtrlClick", undefined, "Ctrl（Mac 为 Cmd）+ 点击图标：直接在浏览器新标签页打开链接，可绕过内嵌限制。");
    document.getElementById("guideContextPip").textContent = t("optionsGuideContextPip", undefined, "右键图标栏中的图标：在置顶小窗中打开该链接（置顶小窗始终浮在所有窗口最上层）。");
    document.getElementById("guideDelete").textContent = t("optionsGuideDelete", undefined, "删除链接：鼠标移到小窗左上角的 MiniWeb 图标上，会出现减号按钮；点击后长按即可删除当前选中的链接（长按设计为防止误操作）。");
    document.getElementById("guideShortcut").textContent = t("optionsGuideShortcut", undefined, "快捷键：默认 Ctrl+Shift+M，可快速打开或切换 MiniWeb；可在 Chrome 设置 → 扩展 → 快捷键 中自定义修改。");
    document.getElementById("guideTips").textContent = t("optionsGuideTips", undefined, "站点修复规则：下方规则区用于解决特定页面“顶部被图标栏遮挡”或动态内容样式失效等问题，普通用户无需修改。");
    rulesListEl.setAttribute("aria-label", t("optionsRulesListAria", undefined, "规则列表"));
    if (syncToggleEl) {
      syncToggleEl.setAttribute("aria-label", t("optionsSyncToggleAria", undefined, "同步开关"));
    }
    if (document.getElementById("syncTitle")) {
      document.getElementById("syncTitle").textContent = t("optionsSyncTitle", undefined, "配置同步");
    }
    if (document.getElementById("syncDesc")) {
      document.getElementById("syncDesc").textContent = t("optionsSyncDesc", undefined, "开启后，固定链接和规则将通过浏览器账号（Edge / Chrome）跨设备同步。");
    }
    addRuleBtn.textContent = t("optionsAddRuleBtn", undefined, "＋ 添加站点规则");
    resetBtn.textContent = t("optionsResetBtn", undefined, "恢复默认");
    saveBtn.textContent = t("optionsSaveBtn", undefined, "保存所有配置");
    document.getElementById("advSummary").textContent = t("optionsAdvancedSummary", undefined, "高级：直接编辑 JSON");
    rulesJsonEl.setAttribute("aria-label", t("optionsRulesJsonAria", undefined, "站点修复规则 JSON"));
    syncFromJsonBtn.textContent = t("optionsSyncFromJsonBtn", undefined, "从 JSON 导入到上方卡片");
    document.getElementById("manualTitle").textContent = t("optionsManualTitle", undefined, "手动加入链接");
    document.getElementById("manualDesc").textContent = t("optionsManualDesc", undefined, "当目标网页屏蔽右键菜单时，可在这里直接把链接加入 MiniWeb。");
    document.getElementById("manualAddUrlLabel").textContent = t("optionsManualUrlLabel", undefined, "页面地址");
    document.getElementById("manualAddTitleLabel").textContent = t("optionsManualTitleLabel", undefined, "显示名称");
    manualAddTitleEl.setAttribute("placeholder", t("optionsManualTitlePlaceholder", undefined, "可选，不填则使用地址"));
    manualAddSubmitBtn.textContent = t("optionsManualSubmitBtn", undefined, "加入 MiniWeb");
  }

  // 内存状态（UI 实时反映，保存时才写入 storage）
  let workingRules = [];
  let _syncEnabled = true;
  void chrome.storage.local.get(SYNC_PREF_KEY).then((r) => {
    if (SYNC_PREF_KEY in r) { _syncEnabled = r[SYNC_PREF_KEY] !== false; }
  }).catch(() => {});
  function dataStorage() {
    return _syncEnabled ? chrome.storage.sync : chrome.storage.local;
  }

  // The service worker treats chrome.storage.local as the authoritative store and
  // browser sync as a best-effort mirror. Reading the option page from a single
  // area made the list look empty whenever the mirror was stale or over quota, so
  // display/export use the same local-first rule.
  async function readLinksForDisplay() {
    let localLinks = [];
    try {
      localLinks = await readLinksFromArea(chrome.storage.local);
    } catch {
      localLinks = [];
    }
    if (Array.isArray(localLinks) && localLinks.length > 0) {
      return localLinks;
    }
    try {
      const syncLinks = await readLinksFromArea(chrome.storage.sync);
      return Array.isArray(syncLinks) ? syncLinks : [];
    } catch {
      return [];
    }
  }

  async function writeLinksAuthoritative(list) {
    await writeLinksToArea(chrome.storage.local, list);
    try {
      await chrome.storage.local.set({ pinnedLinksLocalBackupV1: list });
    } catch {
      // ignore local backup failure
    }
    if (_syncEnabled) {
      try {
        await writeLinksToArea(chrome.storage.sync, list);
      } catch {
        // sync is a mirror only; a quota failure must not lose the local write
      }
    }
  }

  // 工具函数
  function setStatus(text, type) {
    statusEl.textContent = String(text || "");
    statusEl.classList.remove("ok", "error");
    if (type) { statusEl.classList.add(type); }
  }

  function normalizeSelectors(input) {
    if (!Array.isArray(input)) { return []; }
    return input.map((s) => String(s || "").trim()).filter(Boolean);
  }

  function selectorsToText(arr) {
    return normalizeSelectors(arr).join("\n");
  }

  function textToSelectors(text) {
    return String(text || "")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function genId() {
    return "rule-" + Math.random().toString(36).slice(2, 8);
  }

  function safeRegexTest(pattern) {
    try { new RegExp(pattern, "i"); return true; }
    catch { return false; }
  }

  function normalizeBlockedRetryDelayMs(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) {
      return 260;
    }
    return Math.max(0, Math.min(2000, Math.round(n)));
  }

  function setManualAddStatus(text, type) {
    manualAddStatusEl.textContent = String(text || "");
    manualAddStatusEl.classList.remove("ok", "error");
    if (type) {
      manualAddStatusEl.classList.add(type);
    }
  }

  function setSyncStatus(text, type) {
    if (!syncStatusEl) { return; }
    syncStatusEl.textContent = String(text || "");
    syncStatusEl.classList.remove("ok", "error");
    if (type) { syncStatusEl.classList.add(type); }
  }

  async function loadSyncPref() {
    if (!syncToggleEl) { return; }
    try {
      const r = await chrome.storage.local.get(SYNC_PREF_KEY);
      const enabled = r[SYNC_PREF_KEY] !== false; // undefined 默认 true
      syncToggleEl.checked = enabled;
      setSyncStatus(
        enabled
          ? t("optionsSyncEnabled", undefined, "同步已开启 — 数据将通过浏览器账号自动同步")
          : t("optionsSyncDisabled", undefined, "同步已关闭 — 数据仅存于本机"),
        enabled ? "ok" : ""
      );
    } catch {
      if (syncToggleEl) { syncToggleEl.checked = true; }
    }
  }

  async function migrateToArea(fromArea, toArea) {
    const nonLinkKeys = SYNC_DATA_KEYS.filter((key) => key !== LINKS_STORAGE_KEY);
    const data = await fromArea.get(nonLinkKeys);
    const toSet = {};
    for (const key of nonLinkKeys) {
      if (key in data) {
        toSet[key] = data[key];
      }
    }
    if (Object.keys(toSet).length > 0) {
      await toArea.set(toSet);
    }
    const links = await readLinksFromArea(fromArea);
    if (links.length > 0) {
      await writeLinksToArea(toArea, links);
    }
  }

  async function handleSyncToggle(newEnabled) {
    if (!syncToggleEl) { return; }
    syncToggleEl.disabled = true;    _syncEnabled = newEnabled; // apply immediately so subsequent ops use correct area    setSyncStatus(t("optionsSyncMigrating", undefined, "正在迁移数据，请稍候..."));
    try {
      if (newEnabled) {
        await migrateToArea(chrome.storage.local, chrome.storage.sync);
      } else {
        await migrateToArea(chrome.storage.sync, chrome.storage.local);
      }
      await chrome.storage.local.set({ [SYNC_PREF_KEY]: newEnabled });
      setSyncStatus(
        newEnabled
          ? t("optionsSyncEnabled", undefined, "同步已开启 — 数据将通过浏览器账号自动同步")
          : t("optionsSyncDisabled", undefined, "同步已关闭 — 数据仅存于本机"),
        newEnabled ? "ok" : ""
      );
    } catch (err) {
      _syncEnabled = !newEnabled; // revert on failure
      syncToggleEl.checked = !newEnabled; // revert
      setSyncStatus(t("optionsSyncFailed", [String(err?.message || err)], `迁移失败：${String(err?.message || err)}`), "error");
    } finally {
      syncToggleEl.disabled = false;
    }
  }

  function normalizeHttpUrl(input) {
    const raw = String(input || "").trim();
    if (!raw) {
      return "";
    }
    try {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return "";
      }
      return u.toString();
    } catch {
      return "";
    }
  }

  async function addManualPinnedLink() {
    const url = normalizeHttpUrl(manualAddUrlEl.value);
    const title = String(manualAddTitleEl.value || "").trim();

    if (!url) {
      setManualAddStatus(t("optionsManualInvalidUrl", undefined, "请输入合法的 http/https 地址"), "error");
      manualAddUrlEl.focus();
      return;
    }

    setManualAddStatus(t("optionsManualAdding", undefined, "正在加入..."));
    try {
      const response = await chrome.runtime.sendMessage({
        type: "miniweb-overlay-pin-current",
        url,
        title
      });
      if (!response?.ok) {
        throw new Error(String(response?.error || t("optionsManualAddFailed", undefined, "加入失败")));
      }
      setManualAddStatus(t("optionsManualAdded", undefined, "已加入 MiniWeb"), "ok");
      manualAddUrlEl.value = "";
      manualAddTitleEl.value = "";
    } catch (error) {
      setManualAddStatus(t("optionsManualAddFailedWithReason", [String(error?.message || error)], `加入失败：${String(error?.message || error)}`), "error");
    }
  }

  function escHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ensureDefaultRulesPresent(rules) {
    let changed = false;
    const list = Array.isArray(rules)
      ? rules.map((item) => {
          if (!item || typeof item !== "object") {
            return item;
          }
          const ruleId = String(item.id || "").trim();
          const selectors = normalizeSelectors(item.selectors);
          if (ruleId === "claude-new-body" && selectors.length === 1 && selectors[0].toLowerCase() === "body") {
            changed = true;
            return { ...item, selectors: [...CLAUDE_NEW_BUTTON_SELECTORS] };
          }
          return {
            ...item,
            forceFloating: item.forceFloating === true,
            disableContextMenuPip: item.disableContextMenuPip === true,
            cookieSyncEnabled: item.cookieSyncEnabled !== false,
            doubleOpenCompensation: item.doubleOpenCompensation === true,
            blockedRetryDelayMs: normalizeBlockedRetryDelayMs(item.blockedRetryDelayMs)
          };
        })
      : [];
    const existingIds = new Set(list.map((item) => String(item?.id || "")).filter(Boolean));

    for (const rule of DEFAULT_SITE_FIX_RULES) {
      const ruleId = String(rule?.id || "");
      if (!ruleId || existingIds.has(ruleId)) {
        continue;
      }
      list.push({ ...rule });
      existingIds.add(ruleId);
      changed = true;
    }

    return { rules: list, changed };
  }

  function ensureFloatingRuleId(base, index) {
    const slug = String(base || "floating")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase();
    return `floating-${slug || "site"}-${index}`;
  }

  function escapeRegexLiteral(text) {
    return String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function buildHostnameRegexPattern(host) {
    const safeHost = String(host || "").trim().toLowerCase();
    return `(^|\\.)${escapeRegexLiteral(safeHost).replace(/\\\./g, "\\.")}$`;
  }

  function inferHostnameFromRule(rule) {
    if (!rule || String(rule.matchType || "") !== "hostnameRegex") {
      return "";
    }

    const raw = String(rule.pattern || "").trim();
    if (!raw) {
      return "";
    }

    const directHost = raw.toLowerCase();
    if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(directHost)) {
      return directHost;
    }

    const wrapped = raw.match(/^\(\^\|\\\.\)([a-zA-Z0-9\\.-]+)\$$/);
    if (!wrapped || !wrapped[1]) {
      return "";
    }

    const host = String(wrapped[1]).replace(/\\\./g, ".").toLowerCase();
    return /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(host) ? host : "";
  }

  function createDirectOpenRuleForHost(host, index) {
    const safeHost = String(host || "").trim().toLowerCase();
    return {
      id: `direct-open-${safeHost.replace(/[^a-z0-9]+/g, "-") || String(index)}`,
      enabled: true,
      matchType: "hostnameRegex",
      pattern: buildHostnameRegexPattern(safeHost),
      selectors: [],
      useForEachRoot: false,
      useObserver: false,
      forceFloating: false,
      noMainFrameRewrite: true,
      disableContextMenuPip: false,
      cookieSyncEnabled: true,
      doubleOpenCompensation: false,
      blockedRetryDelayMs: 260,
      _name: t("optionsDirectOpenPrefix", [safeHost], `直接打开：${safeHost}`)
    };
  }

  function mergeNoRewriteHostsIntoRules(rules, hosts) {
    const list = Array.isArray(rules)
      ? rules.map((item) => ({
          ...item,
          noMainFrameRewrite: item?.noMainFrameRewrite === true,
          disableContextMenuPip: item?.disableContextMenuPip === true,
          cookieSyncEnabled: item?.cookieSyncEnabled !== false,
          doubleOpenCompensation: item?.doubleOpenCompensation === true,
          blockedRetryDelayMs: normalizeBlockedRetryDelayMs(item?.blockedRetryDelayMs)
        }))
      : [];
    const normalizedHosts = Array.isArray(hosts)
      ? hosts.map((h) => String(h || "").trim().toLowerCase()).filter(Boolean)
      : [];

    let changed = false;
    const coveredHosts = new Set();

    for (const rule of list) {
      const host = inferHostnameFromRule(rule);
      if (!host) {
        continue;
      }
      if (normalizedHosts.includes(host)) {
        coveredHosts.add(host);
        if (rule.noMainFrameRewrite !== true) {
          rule.noMainFrameRewrite = true;
          changed = true;
        }
      }
    }

    normalizedHosts.forEach((host, index) => {
      if (coveredHosts.has(host)) {
        return;
      }
      list.push(createDirectOpenRuleForHost(host, index + 1));
      changed = true;
    });

    return { rules: list, changed };
  }

  function collectNoRewriteHostsFromRules(rules) {
    const hostSet = new Set();
    for (const rule of Array.isArray(rules) ? rules : []) {
      if (rule?.noMainFrameRewrite !== true) {
        continue;
      }
      const host = inferHostnameFromRule(rule);
      if (host) {
        hostSet.add(host);
      }
    }
    return [...hostSet];
  }

  function mergeLegacyFloatingPatternsIntoRules(rules, patterns) {
    const list = Array.isArray(rules) ? [...rules] : [];
    const normalizedPatterns = Array.isArray(patterns)
      ? patterns.map((p) => String(p || "").trim()).filter(Boolean)
      : [];
    if (normalizedPatterns.length === 0) {
      return { rules: list, changed: false };
    }

    let changed = false;
    const existingIds = new Set(list.map((item) => String(item?.id || "")).filter(Boolean));

    normalizedPatterns.forEach((pattern, index) => {
      const hit = list.find((item) =>
        item && typeof item === "object" && item.enabled !== false &&
        String(item.matchType || "hostnameRegex") === "hostnameRegex" &&
        String(item.pattern || "").trim() === pattern
      );

      if (hit) {
        if (hit.forceFloating !== true) {
          hit.forceFloating = true;
          changed = true;
        }
        return;
      }

      let nextId = ensureFloatingRuleId(pattern, index);
      while (existingIds.has(nextId)) {
        nextId = `${nextId}-x`;
      }
      existingIds.add(nextId);
      list.push({
        id: nextId,
        enabled: true,
        matchType: "hostnameRegex",
        pattern,
        selectors: [],
        useForEachRoot: false,
        useObserver: false,
        forceFloating: true,
        _name: t("optionsFloatingPageName", undefined, "浮层页面")
      });
      changed = true;
    });

    return { rules: list, changed };
  }

  // 从卡片 DOM 读出一条规则对象
  function readCardRule(card) {
    const enabledEl   = card.querySelector(".rule-enabled");
    const nameEl      = card.querySelector(".rule-name");
    const matchTypeEl = card.querySelector(".rule-matchtype");
    const patternEl   = card.querySelector(".rule-pattern");
    const selectorsEl = card.querySelector(".rule-selectors");
    const shadowDomEl = card.querySelector(".rule-shadow-dom");
    const observerEl  = card.querySelector(".rule-observer");
    const forceFloatingEl = card.querySelector(".rule-force-floating");
    const noMainFrameRewriteEl = card.querySelector(".rule-no-mainframe");
    const disableContextMenuPipEl = card.querySelector(".rule-disable-context-pip");
    const cookieSyncEnabledEl = card.querySelector(".rule-cookie-sync-enabled");
    const doubleOpenCompensationEl = card.querySelector(".rule-double-open-compensation");
    const blockedRetryDelayEl = card.querySelector(".rule-blocked-retry-delay");

    return {
      id:            card.dataset.ruleId || genId(),
      enabled:       Boolean(enabledEl?.checked),
      matchType:     String(matchTypeEl?.value || "hostnameRegex"),
      pattern:       String(patternEl?.value || "").trim(),
      selectors:     textToSelectors(selectorsEl?.value),
      useForEachRoot: Boolean(shadowDomEl?.checked),
      useObserver:    Boolean(observerEl?.checked),
      forceFloating:  Boolean(forceFloatingEl?.checked),
      noMainFrameRewrite: Boolean(noMainFrameRewriteEl?.checked),
      disableContextMenuPip: Boolean(disableContextMenuPipEl?.checked),
      cookieSyncEnabled: cookieSyncEnabledEl ? Boolean(cookieSyncEnabledEl.checked) : true,
      doubleOpenCompensation: Boolean(doubleOpenCompensationEl?.checked),
      blockedRetryDelayMs: normalizeBlockedRetryDelayMs(blockedRetryDelayEl?.value),
      _name:         String(nameEl?.value || "").trim()
    };
  }

  // 校验单条规则，返回错误信息数组（空 = 无错）
  function validateRule(rule) {
    const errors = [];
    if (!rule.enabled) { return errors; }

    if (!rule.pattern) {
      errors.push(t("optionsRulePatternEmpty", undefined, "“匹配内容”不能为空"));
    } else if (!safeRegexTest(rule.pattern)) {
      errors.push(t("optionsRulePatternInvalid", undefined, "“匹配内容”正则不合法，请检查特殊字符"));
    }

    const hasCustomBlockedRetryDelay = normalizeBlockedRetryDelayMs(rule.blockedRetryDelayMs) !== 260;
    if (rule.selectors.length === 0 && !rule.forceFloating && !rule.noMainFrameRewrite && !rule.disableContextMenuPip && !rule.cookieSyncEnabled && !rule.doubleOpenCompensation && !hasCustomBlockedRetryDelay) {
      errors.push(t("optionsRuleSelectorsRequired", undefined, "“CSS 选择器”至少填一行"));
    }

    return errors;
  }

  // 把错误信息显示到卡片
  function showCardErrors(card, errors) {
    const errEl = card.querySelector(".rule-error");
    if (!errEl) { return; }
    if (errors.length === 0) {
      errEl.hidden = true;
      errEl.textContent = "";
      card.classList.remove("has-error");
    } else {
      errEl.hidden = false;
      errEl.textContent = errors.join("\uFF1B");
      card.classList.add("has-error");
    }
  }

  // 卡片渲染
  function createRuleCard(rule) {
    const card = document.createElement("div");
    card.className = "rule-card" + (rule.enabled ? "" : " is-disabled");
    card.dataset.ruleId = rule.id || genId();

    const displayName = rule._name || rule.id || t("optionsRuleNew", undefined, "新规则");

    card.innerHTML = `
      <div class="card-head">
        <div class="toggle-wrap">
          <label class="toggle" title="${rule.enabled ? t("optionsRuleEnabledTitle", undefined, "已启用（点击禁用）") : t("optionsRuleDisabledTitle", undefined, "已禁用（点击启用）")}">
            <input type="checkbox" class="rule-enabled" ${rule.enabled ? "checked" : ""}>
            <span class="toggle-track"></span>
          </label>
        </div>
        <input type="text" class="rule-name" placeholder="${escHtml(t("optionsRuleNamePlaceholder", undefined, "规则名称（方便识别）"))}" value="${escHtml(displayName)}">
        <button type="button" class="rule-delete">${escHtml(t("optionsRuleDelete", undefined, "删除"))}</button>
      </div>
      <div class="card-body">
        <div class="field-row">
          <label>${escHtml(t("optionsRuleMatchTypeLabel", undefined, "匹配方式"))}</label>
          <select class="rule-matchtype">
            <option value="hostnameRegex" ${rule.matchType === "hostnameRegex" ? "selected" : ""}>${escHtml(t("optionsRuleMatchHost", undefined, "域名匹配"))}</option>
            <option value="hrefRegex"     ${rule.matchType === "hrefRegex"     ? "selected" : ""}>${escHtml(t("optionsRuleMatchHref", undefined, "网址包含（支持路径）"))}</option>
          </select>
        </div>
        <div class="field-row">
          <label>${escHtml(t("optionsRulePatternLabel", undefined, "匹配内容"))}</label>
          <input type="text" class="rule-pattern" value="${escHtml(rule.pattern)}"
            placeholder="${escHtml(t("optionsRulePatternPlaceholder", undefined, "如: chat\\.deepseek\\.com 或 zashboard"))}">
        </div>
        <p class="field-hint">${escHtml(t("optionsRuleHint", undefined, "域名匹配：直接填域名即可，如 chat.deepseek.com。网址包含：填关键词或正则，如 zashboard。"))}</p>
        <div class="field-row">
          <label>${escHtml(t("optionsRuleSelectorsLabel", undefined, "CSS 选择器"))}</label>
          <textarea class="rule-selectors" rows="3"
            placeholder="${escHtml(t("optionsRuleSelectorsPlaceholder", undefined, "每行一个，如：\n.main-header\napp-header"))}">${escHtml(selectorsToText(rule.selectors))}</textarea>
        </div>
        <details class="adv-card">
          <summary>${escHtml(t("optionsRuleAdvancedSummary", undefined, "高级选项"))}</summary>
          <div class="adv-card-body">
            <label class="checkbox-row">
              <input type="checkbox" class="rule-shadow-dom" ${rule.useForEachRoot ? "checked" : ""}>
              ${escHtml(t("optionsRuleShadowDom", undefined, "遍历 Shadow DOM（页面用 Web Components 时必须勾选）"))}
            </label>
            <label class="checkbox-row">
              <input type="checkbox" class="rule-observer" ${rule.useObserver ? "checked" : ""}>
              ${escHtml(t("optionsRuleObserver", undefined, "MutationObserver 自动补样式（页面动态加载时仍持续生效）"))}
            </label>
            <label class="checkbox-row">
              <input type="checkbox" class="rule-force-floating" ${rule.forceFloating ? "checked" : ""}>
              ${escHtml(t("optionsRuleForceFloating", undefined, "图标栏始终使用浮层样式（fixed）"))}
            </label>
            <label class="checkbox-row">
              <input type="checkbox" class="rule-no-mainframe" ${rule.noMainFrameRewrite ? "checked" : ""}>
              ${escHtml(t("optionsRuleNoMainframe", undefined, "直接打开模式（主框架不改写请求/响应头）"))}
            </label>
            <label class="checkbox-row">
              <input type="checkbox" class="rule-disable-context-pip" ${rule.disableContextMenuPip ? "checked" : ""}>
              ${escHtml(t("optionsRuleDisableContextPip", undefined, "禁用图标右键打开 PiP（右键仅提示，不执行）"))}
            </label>
            <label class="checkbox-row">
              <input type="checkbox" class="rule-cookie-sync-enabled" ${rule.cookieSyncEnabled !== false ? "checked" : ""}>
              ${escHtml(t("optionsRuleCookieSync", undefined, "启用 PiP Cookie 同步（实验性）"))}
            </label>
            <label class="checkbox-row">
              <input type="checkbox" class="rule-double-open-compensation" ${rule.doubleOpenCompensation ? "checked" : ""}>
              ${escHtml(t("optionsRuleDoubleOpen", undefined, "启用二次打开补偿（Popup + PiP）"))}
            </label>
            <div class="field-row" style="margin-top:8px;">
              <label>${escHtml(t("optionsRuleBlockedRetryLabel", undefined, "首跳阻止重试延迟(ms)"))}</label>
              <input type="number" class="rule-blocked-retry-delay" min="0" max="2000" step="10" value="${normalizeBlockedRetryDelayMs(rule.blockedRetryDelayMs)}">
            </div>
          </div>
        </details>
        <div class="rule-error" hidden></div>
      </div>
    `;

    // 启用开关 <-> 卡片灰显
    card.querySelector(".rule-enabled").addEventListener("change", (e) => {
      card.classList.toggle("is-disabled", !e.target.checked);
    });

    // 删除
    card.querySelector(".rule-delete").addEventListener("click", () => {
      if (confirm(t("optionsRuleDeleteConfirm", [displayName], `确定删除规则“${displayName}”？`))) {
        card.remove();
        syncJsonFromCards();
      }
    });

    // 实时校验 + JSON 同步
    card.querySelectorAll("input, select, textarea").forEach((el) => {
      el.addEventListener("input", () => {
        const r = readCardRule(card);
        showCardErrors(card, validateRule(r));
        syncJsonFromCards();
      });
      el.addEventListener("change", () => {
        const r = readCardRule(card);
        showCardErrors(card, validateRule(r));
        syncJsonFromCards();
      });
    });

    return card;
  }

  // 列表渲染
  function renderRulesList(rules) {
    rulesListEl.textContent = "";
    if (!rules || rules.length === 0) {
      const empty = document.createElement("div");
      empty.className = "rules-empty";
      empty.textContent = t("optionsRulesEmpty", undefined, "暂无规则。点击下方“添加站点规则”按钮创建第一条规则。");
      rulesListEl.appendChild(empty);
      return;
    }
    for (const rule of rules) {
      rulesListEl.appendChild(createRuleCard(rule));
    }
  }

  // JSON 高级区域同步
  function syncJsonFromCards() {
    const rules = collectAllCards();
    rulesJsonEl.value = JSON.stringify(rules, null, 2);
  }

  function collectAllCards() {
    const cards = rulesListEl.querySelectorAll(".rule-card");
    const rules = [];
    for (const card of cards) {
      const r = readCardRule(card);
      rules.push({
        id: r.id,
        enabled: r.enabled,
        matchType: r.matchType,
        pattern: r.pattern,
        selectors: r.selectors,
        useForEachRoot: r.useForEachRoot,
        useObserver: r.useObserver,
        forceFloating: r.forceFloating,
        noMainFrameRewrite: r.noMainFrameRewrite,
        disableContextMenuPip: r.disableContextMenuPip,
        cookieSyncEnabled: r.cookieSyncEnabled,
        doubleOpenCompensation: r.doubleOpenCompensation,
        blockedRetryDelayMs: normalizeBlockedRetryDelayMs(r.blockedRetryDelayMs),
        _name: r._name
      });
    }
    return rules;
  }

  // 规则校验（全量）
  function validateAllCards() {
    const cards = rulesListEl.querySelectorAll(".rule-card");
    let hasError = false;
    for (const card of cards) {
      const r = readCardRule(card);
      const errors = validateRule(r);
      showCardErrors(card, errors);
      if (errors.length > 0) { hasError = true; }
    }
    return !hasError;
  }

  // 存储读写
  async function loadRules() {
    setStatus(t("optionsLoading", undefined, "正在加载配置..."));
    try {
      const result = await dataStorage().get([SITE_FIX_CONFIG_KEY, AUTO_HIDE_SITES_KEY, NO_MAIN_FRAME_REWRITE_KEY]);
      const raw = result?.[SITE_FIX_CONFIG_KEY];
      const legacyFloatingPatterns = result?.[AUTO_HIDE_SITES_KEY];
      const noRewriteHosts = Array.isArray(result?.[NO_MAIN_FRAME_REWRITE_KEY])
        ? result[NO_MAIN_FRAME_REWRITE_KEY].filter((h) => typeof h === "string" && h)
        : [...DEFAULT_NO_MAIN_FRAME_REWRITE_HOSTS];
      let rules;
      let changed = false;
      if (Array.isArray(raw) && raw.length > 0) {
        const merged = ensureDefaultRulesPresent(raw);
        rules = merged.rules;
        changed = merged.changed;
      } else {
        rules = [...DEFAULT_SITE_FIX_RULES];
        changed = true;
      }
      const migrated = mergeLegacyFloatingPatternsIntoRules(rules, legacyFloatingPatterns);
      rules = migrated.rules;
      changed = changed || migrated.changed;
      const mergedNoRewrite = mergeNoRewriteHostsIntoRules(rules, noRewriteHosts);
      rules = mergedNoRewrite.rules;
      changed = changed || mergedNoRewrite.changed;
      if (changed) {
        await dataStorage().set({ [SITE_FIX_CONFIG_KEY]: rules });
        if (Array.isArray(legacyFloatingPatterns) && legacyFloatingPatterns.length > 0) {
          await chrome.storage.local.remove(AUTO_HIDE_SITES_KEY);
        }
      }
      workingRules = rules;
      renderRulesList(workingRules);
      syncJsonFromCards();
      setStatus(t("optionsLoaded", undefined, "已加载"), "ok");
    } catch (error) {
      workingRules = [...DEFAULT_SITE_FIX_RULES];
      renderRulesList(workingRules);
      syncJsonFromCards();
      setStatus(t("optionsLoadFailed", [String(error?.message || error)], `读取失败，已加载默认配置：${String(error?.message || error)}`), "error");
    }
  }

  async function saveRules() {
    if (!validateAllCards()) {
      setStatus(t("optionsFixErrorsFirst", undefined, "请先修正红色标记的错误"), "error");
      return;
    }
    setStatus(t("optionsSaving", undefined, "正在保存..."));
    try {
      const rules = collectAllCards();
      const noRewriteHosts = collectNoRewriteHostsFromRules(rules);
      await dataStorage().set({
        [SITE_FIX_CONFIG_KEY]: rules,
        [NO_MAIN_FRAME_REWRITE_KEY]: noRewriteHosts
      });
      rulesJsonEl.value = JSON.stringify(rules, null, 2);
      setStatus(t("optionsSaved", undefined, "保存成功，打开的目标页面将在 1 秒内自动应用新规则"), "ok");
    } catch (error) {
      setStatus(t("optionsSaveFailed", [String(error?.message || error)], `保存失败：${String(error?.message || error)}`), "error");
    }
  }

  // 事件绑定
  addRuleBtn.addEventListener("click", () => {
    const newRule = {
      id: genId(),
      enabled: true,
      matchType: "hostnameRegex",
      pattern: "",
      selectors: [],
      useForEachRoot: false,
      useObserver: false,
      forceFloating: false,
      disableContextMenuPip: false,
      cookieSyncEnabled: true,
      doubleOpenCompensation: false,
      blockedRetryDelayMs: 260,
      _name: t("optionsRuleNew", undefined, "新规则")
    };
    const card = createRuleCard(newRule);
    const empty = rulesListEl.querySelector(".rules-empty");
    if (empty) { empty.remove(); }
    rulesListEl.appendChild(card);
    card.querySelector(".rule-name")?.focus();
    syncJsonFromCards();
  });

  resetBtn.addEventListener("click", () => {
    if (confirm(t("optionsResetConfirm", undefined, "确定恢复默认规则？当前所有修改将丢失。"))) {
      renderRulesList([...DEFAULT_SITE_FIX_RULES]);
      syncJsonFromCards();
      setStatus(t("optionsResetDone", undefined, "已恢复默认模板，点击“保存所有配置”后生效"), "ok");
    }
  });

  saveBtn.addEventListener("click", () => { void saveRules(); });

  syncFromJsonBtn.addEventListener("click", () => {
    try {
      const parsed = JSON.parse(String(rulesJsonEl.value || "[]"));
      if (!Array.isArray(parsed)) { throw new Error(t("optionsJsonMustArray", undefined, "必须是数组")); }
      renderRulesList(parsed);
      setStatus(t("optionsJsonImported", undefined, "已从 JSON 导入到卡片，记得点《保存所有配置》"), "ok");
    } catch (error) {
      setStatus(t("optionsJsonParseFailed", [String(error?.message || error)], `JSON 解析失败：${String(error?.message || error)}`), "error");
    }
  });

  manualAddSubmitBtn.addEventListener("click", () => {
    void addManualPinnedLink();
  });

  function setBackupStatus(text, type) {
    if (!backupStatusEl) { return; }
    backupStatusEl.textContent = String(text || "");
    backupStatusEl.classList.remove("ok", "error");
    if (type) { backupStatusEl.classList.add(type); }
  }

  async function exportPinnedLinks() {
    try {
      const links = await readLinksForDisplay();
      const blob = new Blob([JSON.stringify(links, null, 1)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `MiniWeb-pages-${stamp}.json`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupStatus(t("optionsExportDone", [String(links.length)], `已导出 ${links.length} 个页面`), "ok");
    } catch (error) {
      setBackupStatus(t("optionsExportFailed", [String(error?.message || error)], `导出失败：${String(error?.message || error)}`), "error");
    }
  }

  async function importPinnedLinks(file) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.pinnedLinks) ? parsed.pinnedLinks : null);
      if (!list) { throw new Error(t("optionsJsonMustArray", undefined, "必须是数组")); }
      const cleaned = list
        .filter((item) => item && typeof item.url === "string" && /^https?:\/\//.test(item.url))
        .map((item) => ({
          id: String(item.id || ("link_" + Math.random().toString(36).slice(2, 8))),
          title: String(item.title || item.url).slice(0, 180),
          url: String(item.url),
          faviconUrl: (() => {
            try {
              const base = chrome.runtime.getURL("/_favicon/");
              const query = new URLSearchParams({ pageUrl: String(item.url), size: "32" });
              return `${base}?${query.toString()}`;
            } catch {
              return "";
            }
          })(),
          createdAt: Number(item.createdAt) || Date.now(),
          ...(item.iconInvert === "on" || item.iconInvert === "off" ? { iconInvert: item.iconInvert } : {})
        }));
      if (cleaned.length === 0) { throw new Error(t("optionsImportEmpty", undefined, "文件中没有有效页面")); }
      await writeLinksAuthoritative(cleaned);
      setBackupStatus(t("optionsImportDone", [String(cleaned.length)], `已恢复 ${cleaned.length} 个页面`), "ok");
    } catch (error) {
      setBackupStatus(t("optionsImportFailed", [String(error?.message || error)], `导入失败：${String(error?.message || error)}`), "error");
    }
  }

  // ===== 图标反色 =====
  const iconInvertListEl = document.getElementById("iconInvertList");
  const iconInvertEmptyEl = document.getElementById("iconInvertEmpty");
  const iconInvertStatusEl = document.getElementById("iconInvertStatus");
  const ICON_INVERT_OPTIONS = [
    { value: "auto", label: "跟随自动" },
    { value: "on", label: "强制反色" },
    { value: "off", label: "强制不反色" }
  ];

  function setIconInvertStatus(text, kind) {
    if (!iconInvertStatusEl) {
      return;
    }
    iconInvertStatusEl.textContent = text || "";
    iconInvertStatusEl.dataset.kind = kind || "";
  }

  function buildFaviconUrlForOptions(url) {
    try {
      const base = chrome.runtime.getURL("/_favicon/");
      const query = new URLSearchParams({ pageUrl: String(url), size: "32" });
      return `${base}?${query.toString()}`;
    } catch {
      return "";
    }
  }

  function resolveIconInvert(link) {
    const mode = String(link?.iconInvert || "").toLowerCase();
    return mode === "on" || mode === "off" ? mode : "auto";
  }

  async function persistIconInvert(url, mode) {
    // Prefer routing through the service worker so its links lock serializes
    // writes. Fall back to a direct write when the worker does not answer
    // (older worker instance still running after a reload, or closed channel).
    const viaWorker = await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(value);
      };
      const timer = window.setTimeout(() => finish({ ok: false, error: "timeout" }), 3000);
      try {
        chrome.runtime.sendMessage({ type: "miniweb-set-link-icon-invert", url, mode }, (response) => {
          window.clearTimeout(timer);
          void chrome.runtime.lastError;
          finish(response || { ok: false, error: "no response" });
        });
      } catch (error) {
        window.clearTimeout(timer);
        finish({ ok: false, error: String(error) });
      }
    });
    if (viaWorker?.ok) {
      return viaWorker.links || [];
    }

    const links = await readLinksForDisplay();
    let touched = false;
    const next = links.map((item) => {
      if (!item || item.url !== url) {
        return item;
      }
      touched = true;
      const updated = { ...item };
      if (mode === "auto") {
        delete updated.iconInvert;
      } else {
        updated.iconInvert = mode;
      }
      return updated;
    });
    if (!touched) {
      throw new Error(viaWorker?.error || "link not found");
    }
    await writeLinksAuthoritative(next);
    return next;
  }

  function renderIconInvertRow(link) {
    const row = document.createElement("li");
    row.className = "icon-invert-row";
    row.dataset.url = link.url;

    const preview = document.createElement("img");
    preview.className = "icon-invert-preview";
    preview.alt = "";
    preview.src = buildFaviconUrlForOptions(link.url);
    row.appendChild(preview);

    const titleEl = document.createElement("span");
    titleEl.className = "icon-invert-title";
    titleEl.textContent = String(link.title || link.url);
    titleEl.title = String(link.url);
    row.appendChild(titleEl);

    const select = document.createElement("select");
    select.className = "icon-invert-select";
    select.setAttribute("aria-label", `图标反色：${String(link.title || link.url)}`);
    ICON_INVERT_OPTIONS.forEach((option) => {
      const opt = document.createElement("option");
      opt.value = option.value;
      opt.textContent = option.label;
      select.appendChild(opt);
    });
    select.value = resolveIconInvert(link);
    select.addEventListener("change", () => {
      const mode = select.value;
      select.disabled = true;
      void persistIconInvert(link.url, mode)
        .then(() => {
          if (mode === "on") {
            preview.style.filter = "invert(1)";
          } else if (mode === "off") {
            preview.style.filter = "";
          } else {
            preview.style.filter = "";
          }
          setIconInvertStatus("已保存", "ok");
          window.setTimeout(() => setIconInvertStatus(""), 1600);
        })
        .catch((error) => {
          setIconInvertStatus(`保存失败：${String(error?.message || error)}`, "error");
          select.value = resolveIconInvert(link);
        })
        .finally(() => {
          select.disabled = false;
        });
    });
    row.appendChild(select);

    preview.style.filter = resolveIconInvert(link) === "on" ? "invert(1)" : "";
    return row;
  }

  async function loadIconInvertList() {
    if (!iconInvertListEl) {
      return;
    }
    let links = [];
    try {
      links = await readLinksForDisplay();
    } catch {
      links = [];
    }
    const valid = links.filter((item) => item && /^https?:\/\//.test(String(item.url || "")));
    iconInvertListEl.textContent = "";
    valid.forEach((link) => {
      iconInvertListEl.appendChild(renderIconInvertRow(link));
    });
    if (iconInvertEmptyEl) {
      iconInvertEmptyEl.hidden = valid.length > 0;
    }
  }

  if (exportLinksBtn) {
    exportLinksBtn.addEventListener("click", () => { void exportPinnedLinks(); });
  }
  if (importLinksBtn && importLinksFileEl) {
    importLinksBtn.addEventListener("click", () => { importLinksFileEl.click(); });
    importLinksFileEl.addEventListener("change", () => {
      const file = importLinksFileEl.files && importLinksFileEl.files[0];
      if (file) { void importPinnedLinks(file); }
      importLinksFileEl.value = "";
    });
  }
  manualAddUrlEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void addManualPinnedLink();
    }
  });
  manualAddTitleEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void addManualPinnedLink();
    }
  });

  if (syncToggleEl) {
    syncToggleEl.addEventListener("change", () => {
      void handleSyncToggle(syncToggleEl.checked);
    });
  }

  // 启动
  applyStaticI18n();
  void loadRules();
  void loadSyncPref();
  void loadIconInvertList();
})();
