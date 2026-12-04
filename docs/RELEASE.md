# MiniWeb 发布流程（Microsoft Edge Add-ons）

> 本文档由 **1.2.0 → 1.3.2 的真实发布过程**沉淀而来，每条"坑"都发生过。
> 照此执行可从零完成一次发版；遇到异常先查第 9 节「已知陷阱」。
>
> 适用范围：`B:\项目\MiniWeb`（VC）、`192.168.197.11`（GAME）

---

## 0. 版本号约定

语义化版本，`major.minor.patch`：

| 变更性质 | 涨哪一位 | 例子 |
|---|---|---|
| 破坏性变更 / 不兼容数据 | major | 1.x → 2.0.0 |
| 新增功能 | minor | 1.2.0 → 1.3.0 |
| 只修 bug | patch | 1.3.1 → 1.3.2 |

> 商店要求新版本号**严格大于**线上版本，否则上传会被拒。
> 同一版本号不能重复提交。

---

## 1. 前置检查（每次必做，30 秒）

```powershell
cd "B:\项目\MiniWeb"

# 1.1 工作区是否干净（有未提交改动要先确认是什么）
git status --short

# 2.2 当前线上版本（对照 Partner Center 显示）
(Get-Content manifest.json -Raw | ConvertFrom-Json).version

# 1.3 确认没有残留的临时目录影响打包
Get-ChildItem tmp -ErrorAction SilentlyContinue
```

**判定**：`tmp/`、`bak/` 已被 `.gitignore` 排除，不影响打包，可以保留。

---

## 2. 改版本号与认证说明

### 2.1 改 manifest.json 的 version

> ⚠️ **绝对禁止**用 `Set-Content -Encoding UTF8` 或 `Out-File` 改这个文件。
> Windows PowerShell 5.1 会写入 **UTF-8 BOM**，浏览器会**直接拒绝加载扩展**。
> 这个坑已经踩过两次（1.2.0 和 1.3.1 各一次）。

**正确做法**：用 Python 以 `utf-8`（无 BOM）写回。

```powershell
cd "B:\项目\MiniWeb"
python -c "import io,json,re; p='manifest.json'; raw=io.open(p,'rb').read(); bom=raw[:3]==b'\xef\xbb\xbf'; t=raw.decode('utf-8-sig'); t=re.sub(r'\"version\":\s*\"\d+\.\d+\.\d+\"','\"version\": \"X.Y.Z\"',t,count=1); io.open(p,'w',encoding='utf-8-sig' if bom else 'utf-8',newline='').write(t); print(json.loads(t)['version'])"
```

把 `X.Y.Z` 换成目标版本。**不要在 PowerShell 里直接拼接**，用单行 Python 更安全。

### 2.2 更新 certification-notes-en.txt

两处必改：

| 位置 | 改什么 |
|---|---|
| `6) Submission context` 里的 `Version: X.Y.Z.` | 改成新版本号 |
| 文件末尾 | **追加**一节 `N) Changes in X.Y.Z`，写清本版改动 |

> 认证说明是审核员看的英文材料，**每版都要更新**。
> 内容要点：无账号要求 / 核心测试路径 / 本版改动 / 权限是否变化。

### 2.3 验证两处一致

```powershell
cd "B:\项目\MiniWeb"
$v = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
if (Select-String -Path certification-notes-en.txt -Pattern $v -Quiet) { "OK $v" } else { "MISMATCH $v" }
```

---

## 3. 发布体检

```powershell
cd "B:\项目\MiniWeb"
$env:PYTHONIOENCODING='utf-8'
python tools\preflight.py
```

**共 16 项检查，必须全部 PASS**，任何 FAIL 都要先修：

| 检查项 | 含义 | 常见 FAIL 原因 |
|---|---|---|
| `manifest has no BOM` | 无 UTF-8 BOM | 用了 PowerShell 写文件（见 2.1） |
| `manifest parses` | JSON 合法 | 手工编辑漏逗号 |
| `version is 3-part semver` | 三段版本号 | 写成 `1.3` |
| `node --check all JS` | 全部 JS 语法通过 | 改代码后没检查 |
| `manifest references resolve` | 声明文件都存在 | 删了文件没改 manifest |
| `web_accessible globs match files` | 通配符能匹配到文件 | `_favicon/*` 是虚拟路径，已在白名单 |
| `shippable inputs present` | 7 个目录 + 5 个文件齐全 | 误删 |
| `dead files removed` | 已废弃文件不在 | `overlay.js` 等复活 |
| `no local/test paths` | 无 `127.0.0.1` / 本地绝对路径 | 测试代码没删 |
| `debug switches off` | `ENABLE_*DEBUG` 全 false | 调试开关忘了关 |
| `locales complete` | 中英文 key 齐全 | 加文案只加了一边 |
| `html has no blank-line runs` | 无双空行 | 编辑 HTML 留下 |
| `certification notes match version` | 认证说明含当前版本号 | 见 2.2 |
| `no zip/md inside shipped dirs` | 发布目录里没杂物 | 手动丢文件进去 |
| `unpacked size reported` | 报告体积 | 仅提示 |

---

## 4. 打包

```powershell
cd "B:\项目\MiniWeb"
$env:PYTHONIOENCODING='utf-8'
python tools\pack.py
```

**pack.py 会自动**：读 manifest 版本 → 跑 preflight（失败即中止）→ 按白名单打包 → 输出 sha256。

产出：`MiniWeb-edge-release-X.Y.Z.zip`（约 120 KB / 24 个条目）

**白名单**（只有这些进包）：
- 目录：`_locales/`、`background/`、`content/`、`launcher/`、`options/`、`action-popup/`、`icons/`
- 文件：`manifest.json`、`LICENSE`、`certification-notes-en.txt`、`miniweb-custom-css.txt`、`flame-custom-css.txt`

**绝不进包**：`bak/`、`tmp/`、`进度/`、`docs/`、`tools/`、`.git`、`*.md`、`*.zip`

> 记录下 `PACK_OK` 输出里的 `sha256`，后面核对用。
> 若只想重新打包不跑体检：`python tools/pack.py --no-check`（不推荐）。

---

## 5. 产物冒烟（关键，别跳）

**必须测解压后的 zip，不能只测源码目录**——源码目录通过不代表打包产物通过。

```powershell
cd "B:\项目\MiniWeb"
$env:PYTHONIOENCODING='utf-8'
python tools\smoke.py
```

**16 项检查，必须全 PASS**。它会在隔离的 headless Edge 里：

1. 解压 zip 到 `tmp/_pkg_smoke`
2. `--load-extension=<解压目录>` 加载（不是源码目录）
3. 验证清单：

| 项 | 验证内容 |
|---|---|
| `packaged version` | 解压包的 manifest 版本 = 期望版本 |
| `permissions intact` | 7 个权限一个不少 |
| `extension page reachable` | options 页可打开 |
| `pinned links stored` | 加链接能落盘 |
| `first activation creates one popup` | **首次激活只开 1 个窗口** |
| `second activation reuses the popup` | **二次激活复用同一窗口（同 id）** |
| `icon bar rendered in package` | 图标栏渲染 |
| `drag reorder in package` | 拖拽排序生效 |
| `reorder persisted` | 排序落盘 |
| `pip message handled without throwing` | PiP 消息不抛错 |
| `service worker no errors` | SW 零 console 错误 |
| `popup no exceptions` | popup 零异常 |

结果写到 `tmp/_smoke_out.json`。

> 用 19995 / 9360 端口，若被占用会失败，先关掉占用进程。

---

## 6. git 入库

```powershell
cd "B:\项目\MiniWeb"
git add -A
git status --short      # 核对：不应包含 bak/ tmp/ 进度/
```

提交信息模板：

```
release: vX.Y.Z - <一句话概括>

- <改动点 1>
- <改动点 2>

发布包 MiniWeb-edge-release-X.Y.Z.zip（24 条目，N bytes）
sha256 <从 pack.py 输出复制>

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
```

```powershell
# 提交（用文件传中文消息，避免命令行编码问题）
$msg = @'
...上面的内容...
'@
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText("tmp\_msg.txt", $msg, $utf8)
git commit -F tmp\_msg.txt --quiet
Remove-Item tmp\_msg.txt

# 打标签并推送
git tag -a vX.Y.Z -m "MiniWeb X.Y.Z - <简述>"
git push origin main
git push origin vX.Y.Z
```

**验证**：

```powershell
git --no-pager log --oneline -1 origin/main   # 应与本地 HEAD 一致
git --no-pager ls-remote --tags origin | Select-String "vX.Y.Z"
git status --short                            # 应为空
```

---

## 7. Partner Center 提审

入口：<https://partner.microsoft.com/zh-cn/dashboard/microsoftedge/>
→ 找到 **MiniWeb** → 点进去

### 7.1 若上一版还在审核 → 必须先撤回

进入概述页，会看到类似：

```
更新 - MiniWeb 版本 X.Y.Z    正在审阅    [更新] [取消提交]
MiniWeb 版本 1.1.0          Live       [取消发布]
```

**审核中无法发布新提交**，点「发布」会提示「你的扩展正在审核中」。

1. 点 **「取消提交」**
2. 弹出确认框 → 再点一次 **「取消提交」**
3. 等 **1–5 分钟**（页面提示 5–10 分钟，实测 2 分钟左右）
4. 刷新页面，状态应变为 **「正在草拟」**，出现 **「编辑」** 按钮

> 撤回不丢东西：新版本会包含旧版全部内容。

### 7.2 上传新包

1. 点 **「编辑」**（或「更新」）→ 进入 **程序包** 页
2. 点 **「替换」** → 文件选择器选 `MiniWeb-edge-release-X.Y.Z.zip`
3. 等 15–25 秒，出现 **「已验证当前程序包」**
4. **核对**：文件名、版本号、权限列表（应为 7 个权限 + 2 个 host，与上版一致）
5. 点 **「继续」**

### 7.3 依次走完各环节

| 环节 | 操作 |
|---|---|
| **可用性** | 沿用原设置（公用 + 241 市场）→ 「保存并继续」 |
| **属性** | 沿用（类别「高效工作」、网站、支持邮箱、无成人内容）→ 「保存并继续」 |
| **隐私** | 同一提交内替换包会**保留**已填内容，核对后 → 「保存并继续」 |
| **Store 一览** | 中英双语描述/徽标/截图/搜索词沿用；**Edge 没有独立的 Release notes 字段** → 点「发布」进提交页 |

> 隐私页首次提交要重填，后续在同一条提交内换包会保留。
> 若隐私页是空的（旧提交被撤回后新建），需要重填：
> - 单一用途描述（约 365 字符）
> - 7 个权限理由 + 主机权限理由
> - 远程代码：**否**
> - 数据使用量：**全部不勾**（MiniWeb 不收集数据）
> - 三项法律披露：**必须勾选**

### 7.4 提交页的两个必填（都容易踩）

页面：`.../submission`

#### ① 测试凭据 —— **默认是「需要凭据」，必须改**

```
○ 不需要，测试人员无需任何附加信息即可访问和测试所有功能   ← 选这个
● 是，我需要为测试人员提供凭据、帐户或其他信息            ← 默认选中的是这个
```

**每次都是默认「需要」**，不改的话审核员找账号找不到 → 驳回。

#### ② 认证说明 —— ≤ 2000 字符

- 段落可参考 `certification-notes-en.txt`
- **计数器只提示不阻止**，超过 2000 必须自己删到以内
- 该 textarea 在选择「不需要凭据」后会变成 `readonly`，
  自动化填写需用原生 setter：

```javascript
const ta = document.querySelector('textarea[name="certificationNotes"]');
ta.readOnly = false;
ta.removeAttribute('readonly');
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(ta, text);
ta.dispatchEvent(new Event('input', { bubbles: true }));
ta.dispatchEvent(new Event('change', { bubbles: true }));
```

### 7.5 提交并确认

1. 点右上角 **「发布」**
2. 出现 **「正在发布」** 进度条，等 20–30 秒
3. 回到概述页刷新，确认状态：

```
更新 - MiniWeb 版本 X.Y.Z    正在审阅    [更新] [取消提交]
MiniWeb 版本 1.1.0          Live
```

**「正在审阅」= 提交成功**。预计 7 个工作日内出结果。

---

## 8. 部署到其他机器（可选）

> 仅当需要在另一台机器（如 GAME）本地维护同一版本时执行。
> **商店版用户不需要这一步**——他们会通过商店自动更新。

### 8.1 两种策略，优先选「保持目录名」

| 策略 | 目录名 | 扩展 ID | 数据 | 快捷键 | 代价 |
|---|---|---|---|---|---|
| **保持原名**（推荐） | 不变 | **不变** | 不动 | 不动 | 只需重启 Edge |
| 改名 | 改成 `-X.Y.Z` | **会变** | 要重迁 | 要重绑 | 关两遍 Edge + 手动重载 + 迁数据 + 绑快捷键 |

**原因**：解压加载的扩展 ID 由**注册路径**决定。改名 = 换 ID = 数据目录换了 = 快捷键记录对不上。

### 8.2 保持原名部署（推荐）

```powershell
$k='C:\Users\white\.ssh\id_ed25519_game'; $h='white@192.168.197.11'
# 1) 上传 zip
scp -i $k -o BatchMode=yes "MiniWeb-edge-release-X.Y.Z.zip" "${h}:B:/MiniWeb-edge-release-X.Y.Z.zip"
```

然后在目标机执行（脚本要点）：

1. 备份当前部署目录 → `.bak_<时间戳>`
2. **关闭 Edge**（`taskkill /PID <pid>`，不带 `/F` 让它正常保存）
3. 备份 `Local Extension Settings\<id>`（**必须先关 Edge**，LevelDB 的 LOCK 被占用会失败）
4. 清空部署目录内容 → 解压新 zip 进去
5. 校验 manifest 版本
6. 写 `DEPLOYED_VERSION.txt` 注明实际版本与回滚目录

> **必须完全重启 Edge 才生效**。unpacked 扩展只在浏览器启动时读磁盘。

### 8.3 改名部署（会换 ID，慎用）

额外步骤：

1. 删除旧目录（备份保留）
2. **用户在目标机手动**：`edge://extensions` → 移除失效条目 → 开发人员模式 → 加载新目录
3. 探测新扩展 ID
4. 迁移数据（见 8.4）
5. 重绑快捷键（见 8.5）

### 8.4 数据迁移（换 ID 时必做）

```python
# 目标机执行，Edge 必须先关闭
src = r"...\Local Extension Settings\<旧ID>"
dst = r"...\Local Extension Settings\<新ID>"
# 1) 备份 dst
# 2) 清空 dst（保留 LOCK）
# 3) 复制 src 的 000003.log / CURRENT / MANIFEST-000001
# 4) 同样处理 Sync Extension Settings
# 5) 校验：目标 blob 里含 pinnedLinksLocalBackupV1 / siteFixRulesConfigV1 等 key
```

**存储位置**（Edge Default profile）：

```
C:\Users\<user>\AppData\Local\Microsoft\Edge\User Data\<Profile>\
    Local Extension Settings\<扩展ID>\     ← chrome.storage.local
    Sync Extension Settings\<扩展ID>\      ← chrome.storage.sync
```

### 8.5 快捷键重绑（换 ID 后必做，且**不参与云同步**）

快捷键存在 `Preferences → extensions.commands`，形如：

```json
"windows:Ctrl+Shift+M": {
  "command_name": "miniweb-toggle",
  "extension": "<扩展ID>",
  "global": true
}
```

**关键行为**：
- 这是**设备本地偏好**，`chrome.storage.sync` **完全不含**
- **停用/删除扩展不会自动清理该条目**，残留记录仍占着组合键
- **Edge 不会为已装扩展补分配 `suggested_key`**：首次安装时若冲突，永久缺失

修复：**关 Edge → 备份 Preferences → 把 `extension` 改成目标 ID → 重启 Edge**

---

## 9. 已知陷阱清单（血泪教训，逐条都发生过）

### 9.1 文件编码类

| # | 陷阱 | 后果 | 正确做法 |
|---|---|---|---|
| 1 | PowerShell `Set-Content -Encoding UTF8` 写 `manifest.json` | **BOM 导致扩展无法加载** | 用 Python `io.open(..., encoding='utf-8', newline='')` |
| 2 | PowerShell `*>` 重定向写日志 | 产出 UTF-16LE，读到乱码 | Python 包装 + `PYTHONIOENCODING=utf-8` |
| 3 | 远端 Python `print` 中文 | GBK 编码崩溃 | 只落盘不打印，或设 `PYTHONIOENCODING` |

### 9.2 Partner Center 交互类

| # | 陷阱 | 现象 | 对策 |
|---|---|---|---|
| 4 | 测试凭据默认「需要」 | 审核员找不到账号 → 驳回 | **每次手动改成「不需要」** |
| 5 | 认证说明超 2000 字符 | 只提示不阻止 | 自己盯计数器 |
| 6 | 认证说明 textarea `readonly` | 自动化填不进去 | 原生 setter + 派发 input/change |
| 7 | 复选框被 label 内 span 挡住 | `check()` 永远超时 | 用 `el.click()` 原生点击 |
| 8 | 审核中无法发布 | 提示「正在审核中」 | 先「取消提交」，等 1–5 分钟 |
| 9 | 假「会话已过期」对话框 | 页面看着坏了 | **截图确认**——多半是隐藏残留元素，不影响操作 |
| 10 | 上传后需等 15–25 秒 | 太快点「继续」按钮是 disabled | 等「已验证当前程序包」出现 |

### 9.3 扩展机制类

| # | 陷阱 | 现象 | 说明 |
|---|---|---|---|
| 11 | 解压扩展 ID 由路径决定 | 改名 → ID 变 → 数据/快捷键全失效 | 优先"保持目录名"部署 |
| 12 | `chrome.storage` 按 ID 隔离 | 两版本数据不互通 | 换 ID 必须迁移 |
| 13 | **复制 `Sync Extension Settings` 文件 ≠ 上传云端** | 另一台机器拉不到 | 必须调用 `storage.sync.set()` 才会真正上传 |
| 14 | 快捷键不参与云同步 | 另一台没快捷键 | 每台机器单独设 |
| 15 | 扩展删除后 `Secure Preferences` 留残留 | 误判为"还在运行" | 必须校验 `path` 是否真实存在，不能只看 `disable_reasons` |
| 16 | `Secure Preferences` 有 HMAC 签名 | 手工改会被判损重置 | **禁止手改**，只用 `Preferences` |
| 17 | 停用扩展不影响其图标栏注入 | 视觉上像还在运行 | 结合 `path_exists` 判断 |
| 18 | unpacked 换内容必须重启浏览器 | 重载扩展也可能不够 | 关掉所有 Edge 进程再开 |

### 9.4 环境类

| # | 陷阱 | 说明 |
|---|---|---|
| 19 | 新版 Windows 已移除 `wmic` | 查父进程 `FileNotFoundError`；改用 `taskkill /PID` 逐个发信号 |
| 20 | LevelDB 的 `LOCK` 被运行中浏览器占用 | 备份/复制存储**必须先关 Edge** |
| 21 | `tools/smoke.py` 用固定端口 19995/9360 | 被占用会失败 |

---

## 10. 回滚

### 10.1 商店版本回滚

Partner Center 无法"回退到旧版本"，只能**发一个更高版本号**（如 1.3.3）把旧行为改回来。
紧急情况可在概述页点 **「取消发布」**（会下架，谨慎）。

### 10.2 本地部署回滚

| 场景 | 回滚方法 |
|---|---|
| 部署目录被换 | 删新目录，把 `.bak_<时间戳>` 改回原名 |
| 数据被覆盖 | 恢复 `Local/Sync Extension Settings\<id>.bak_<时间戳>` |
| 快捷键写错 | 恢复 `Preferences.bak_sc_<时间戳>` |

所有脚本都在操作前备份，路径会打印在输出里。

---

## 11. 发版检查清单

复制这份清单，逐条打勾再提审：

```
□ 1. 版本号已定（minor / patch 判断正确）
□ 2. manifest.json 版本已改，且无 BOM
□ 3. certification-notes-en.txt 版本号 + Changes 章节已更新
□ 4. python tools/release.py 全绿（= 体检 + 打包 + 冒烟 三步合一）
□ 5. 记录 zip 的 sha256
□ 6. git commit + tag vX.Y.Z + push 成功
□ 7. Partner Center 旧提交已撤回（若在审核）
□ 8. 新包已上传且显示「已验证」
□ 9. 权限列表与上版一致
□ 10. 可用性/属性/隐私/Store 一览 逐项确认
□ 11. 测试凭据已改为「不需要」
□ 12. 认证说明 ≤ 2000 字符
□ 13. 点「发布」后状态变为「正在审阅」
□ 14.（可选）其他机器已部署并验证
```

---

## 12. 工具速查

| 命令 | 用途 | 前置条件 |
|---|---|---|
| **`python tools/release.py`** | **一键：体检 + 打包 + 冒烟（推荐）** | 无 |
| `python tools/release.py --skip-smoke` | 体检 + 打包，跳过冒烟 | 无 |
| `python tools/preflight.py` | 16 项发布体检 | 无 |
| `python tools/pack.py` | 体检 + 白名单打包 | 无 |
| `python tools/pack.py --no-check` | 只打包 | 无 |
| `python tools/smoke.py` | 产物冒烟（16 项） | 已存在对应版本的 zip |

**推荐用法**：第 3–5 节三步直接用一条命令代替

```powershell
cd "B:\项目\MiniWeb"
$env:PYTHONIOENCODING='utf-8'
python tools\release.py
```

脚本会在任一门失败时立刻停止并给出原因，全部通过后打印 zip 名、体积、sha256
以及后续要执行的 git 命令和 Partner Center 操作要点。

环境要求：
- Python 3.11+（`$env:PYTHONIOENCODING='utf-8'`）
- Node.js（`node --check` 语法检查）
- Microsoft Edge（安装路径 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）
- Python 包：`websockets`（smoke.py 用 CDP）

> 打包是确定性的：同样的源码重复打包，sha256 一致，可用于核对产物是否被篡改。

---

## 13. 关键标识（便于排查）

| 项 | 值 |
|---|---|
| 商店 CRX ID | `clhhgganbmnekgheajhebfeaclenmamk` |
| 产品 ID | `39515d9e-1339-461a-aef3-54173f8ecfae` |
| Microsoft Store ID | `0RDCKFSRPWJ3` |
| 商店链接 | <https://microsoftedge.microsoft.com/addons/detail/clhhgganbmnekgheajhebfeaclenmamk> |
| VC 开发版 ID（解压加载） | `bmknhfhkehkamefoicfonecglaiejmfj`（路径 `B:\项目\MiniWeb`） |
| VC 商店版 profile | `Default` |
| GAME 商店版 profile | `Profile 2` |
| 快捷键 | `Ctrl+Shift+M` → `miniweb-toggle` |

---

_最后更新：2026-12-04（v1.3.2 发布完成后沉淀）_
