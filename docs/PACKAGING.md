# 打包注意事项

活文档。记的是「再打一次安装包时不要重踩」的坑，不是某一次发布的流水账。
2026-11-23 当天的过程在 [`archive/RELEASE-RETRO-2026-11-23.md`](archive/RELEASE-RETRO-2026-11-23.md)，那份是快照，以本文和 [`electron-builder.yml`](../electron-builder.yml) 为准。

当前工具（0.99.5）：Electron **44.10.1**，electron-builder / app-builder-lib **26.18.0**，better-sqlite3 **13.0.3**（N-API 预编译包 `prebuilds/${platform}-${arch}.node`）。不要为了躲开下面某个报错去升这些版本。

## 现在打出来的是什么

| 平台 | 产物 | 签名 | 用户实际看到的 |
|---|---|---|---|
| Windows x64 | `miyako-<version>-setup.exe`、`miyako-<version>-portable.exe` | 自签名 `CN=elifia-flora`，DigiCert 时间戳 | 数字签名里有这个名字。证书链不受信任，SmartScreen 仍提示未知发布者 |
| macOS arm64 + x64 | dmg 和 zip | ad-hoc（`identity: "-"`），**不是** GitHub 用户名 | Apple Silicon 肯启动。没有公证，浏览器下载后第一次常要右键打开 |
| Linux x64 | glibc AppImage | 没有 GPG | `chmod +x` 后能跑。不覆盖 musl / arm64 |

三份都只带**正在打的那一台机器、那一个架构**的 `better-sqlite3` 预编译包。缺了，`afterPack`（[`tools/verify-native.cjs`](../tools/verify-native.cjs)）会让构建失败，而不是放出一个窗口还没出现就退出的包。

## 怎么打、怎么发

本机：

```text
npm run dist:win
npm run dist:mac      # 只能在 macOS 上，依赖 hdiutil / codesign
npm run dist:linux
```

正式三平台包不要在 Windows 上交叉编译。推 `v*` tag，[`.github/workflows/build.yml`](../.github/workflows/build.yml) 会在三个 runner 上各打各的，并 `gh release upload --clobber` 到同名 Release。`workflow_dispatch` 只有填了 `release_tag` 才上传。

注意：

- tag 检出的是 tag 上的那次提交。证书脚本改完必须打**新 tag**，不要 force-push 旧 tag。
- 不要把 CI 产物下载回本机再上传。本机到 GitHub 很慢，而且 `--clobber` 会盖掉 CI 刚传上去的文件。
- `origin` 是 `elifia-flora/miyako`。`friend` 是另一份远程，不要顺手推上去。
- 0.99.2、0.99.3、0.99.4 的 Windows 任务失败，Release 说明指向 0.99.5。不要把那三版标回 latest。

## Windows 签名

`npm run dist:win` 先编译，再跑 [`tools/dist-win.mjs`](../tools/dist-win.mjs)：

- 已经设置 `WIN_CSC_LINK`（以后若买了正式 pfx）就沿用，不再造自签名。
- 没设置就跑 [`tools/win-sign-cert.ps1`](../tools/win-sign-cert.ps1)，把临时 pfx 放进 `WIN_CSC_LINK`，口令放进 `CSC_KEY_PASSWORD`。
- **不要**把 Windows 证书塞进 `CSC_LINK`。那条是 macOS 证书通道。

证书脚本只用 .NET：`CertificateRequest.CreateSelfSigned`，代码签名 EKU `1.3.6.1.5.5.7.3.3`，再用字符串口令 `Export(Pfx, password)`。口令写在脚本里，和主体同名，这是一次性自签名，不是要保密的正式证书。

`electron-builder.yml` 里 `forceCodeSigning: true`、`signingHashAlgorithms: [sha256]`。时间戳是 electron-builder 的默认 RFC3161：`http://timestamp.digicert.com`。Electron 自带的 dll 保持原签名，不用这张不受信任的证书盖掉。

核对时看两件事，不要只看一个退出码：

1. 签名者是 `CN=elifia-flora`，并且 signtool 写明 **The signature is timestamped**，时间戳链是 DigiCert。
2. `signtool verify /pa` **失败**、`Get-AuthenticodeSignature` 的 Status 是 `UnknownError`（证书链不受信任）。这是自签名的预期，不是时间戳坏了，也不是没签上。

买到 OV/EV 之后：把 pfx 配到 `WIN_CSC_LINK`，不要再走自签名脚本。不买的话，SmartScreen 不会因为「我们已经签名」就消失。

### 造证书时踩过的三连失败

GitHub Actions 的 Windows runner 上，下面三条都真实失败过，所以脚本里现在一条都不许出现：

| 版本 | 做法 | CI 上的结果 |
|---|---|---|
| 0.99.2 | `New-SelfSignedCertificate`，走 `Cert:` | `A drive with the name 'Cert' does not exist` |
| 0.99.3 | 先 `Import-Module PKI`，仍走 `Cert:` | 驱动器还是没有 |
| 0.99.4 | `ConvertTo-SecureString` 再导出 | `Microsoft.PowerShell.Security` 这个模块加载不了 |

`dist-win.mjs` 固定调用 `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`，不要改成 PATH 上的 `powershell.exe` / `pwsh`。证书脚本本身已经不碰 `Cert:`，但 CI 默认的那只 PowerShell 就是上面失败的那只。

另有一次本地事故：改脚本时注释换行丢了，`Export` 那一行被注释掉，`WriteAllBytes` 收到 null。导出后要检查字节长度，空文件不要往下签。

不能拿 `.bin` 当签名探针。Authenticode 签不了那种格式（`This file format cannot be signed`）。用真正的 exe。

## macOS

`mac.identity` 必须是 `"-"`。工作流设置了 `CSC_IDENTITY_AUTO_DISCOVERY=false`；这时如果不写 identity，electron-builder 26 会整段跳过签名，连 ad-hoc 都不打。

不要用 `CN=elifia-flora` 的自签名去签 Mac。证书链不受信任，AMFI 直接杀掉，右键打开也没用。要让签名者显示 GitHub 名，得有 Apple Developer ID：删掉 `identity: "-"`，把证书放进 `CSC_LINK`，再谈公证。没有 Developer ID 之前，签名者就是 adhoc。

`hardenedRuntime: true` 时权限文件必须在：

- `com.apple.security.cs.allow-jit`（V8）
- `com.apple.security.cs.disable-library-validation`（ad-hoc 没有 Team ID，和 Electron Framework 上的 Apple Team ID 不一致，不关这个会启动即被杀）

`gatekeeperAssess: false`。ad-hoc 过不了 `spctl`，开着会把一次本来成功的打包判失败。`xattr -cr` 只去掉隔离属性，不补签名；完全没签名的 arm64 包即使用它也会闪退。

Intel（x64）和 Apple Silicon（arm64）都打。旧复盘里「还没有 Intel 包」已经过时。

## Linux

只有 x64、glibc 的 AppImage。`maintainer: elifia-flora`。没有 GPG 签名；要签得有自己保管的密钥，不要为了「三个平台都有签名」临时造一把然后把私钥写进仓库。

## better-sqlite3 与 files 规则

`${platform}` 展开的是**主机**的 `process.platform`（`win32` / `darwin` / `linux`），`${arch}` 才是这次的目标架构。CI 每个系统在自己的 runner 上打，所以和预编译包文件名对得上。不要在一台 Windows 上指望这个宏变成 `darwin`。

这些写法会再次打出「一点就退」的包：

- 在 `win:` / `mac:` / `linux:` 下面另写 `files`。平台级 `files` 从「全部文件」重新起算，0.99.1 第一次构建因此把 `src/`、`tools/` 和冒烟代码一起打进去了。
- 写 `!prebuilds/darwin-*` 或 `!prebuilds/linux*`。那会删掉 mac / linux 唯一能加载的 `.node`。
- `npmRebuild: true`，或打包时再去 GitHub 拉原生模块。构建机经常连不上；而且 `build/` 整段被排除了，就算编出来也不进包。预编译包已经是 Node-API，直接给 Electron 用。

`files` 是「先排除整个 `node_modules`，再放回 better-sqlite3 真正运行要的那几样」。显式写了 `files` 之后，electron-builder 默认会把整个 `node_modules` 塞进 asar。`.gitignore` 挡不住打包：`assets/` 里的母带、歌词、封面要在 yml 里排除。

**同样，`.gitignore` 也挡不住 `data/tracks`。** `extraResources` 原先直接 `from: data/tracks`，本机打包会把**全部** 224 份档案（含没提交的私人作品）打进去 —— CI 上只有仓库里的那 27 份，所以这个坑只在本地打包时出现。现在改走 `build/release-data/`，由 `tools/prepare-release-data.cjs` 挂在 `beforePack` 上生成：

- 只取 `git ls-files data/tracks` 登记过的那批；
- 删掉 `timeline.audioPath`（本机音频绝对路径）和任何 `monitor` 配置 —— 否则别人装上以后，seed 的 `existsSync` 可能**命中他们机器上的同名路径**，去读一堆无关文件；顺带也把本机用户名、目录结构从 Release 里拿掉。

打完之后可以这样核对：

```text
ls dist/win-unpacked/resources/data/tracks | wc -l     # 应等于仓库里跟踪的份数（当前 27）
grep -rl "audioPath" dist/win-unpacked/resources/data/tracks   # 应无输出
```

曲库不要写在安装目录。Program Files 只读，升级还会盖掉。第一次启动把种子复制到 `%APPDATA%\miyako`（portable 也是这里，不是 exe 旁边）。

## NSIS 与免安装版

`oneClick: false`、`perMachine: false`：默认装当前用户，向导里可以改成所有用户。安装版会写卸载项；`portable` 的 nsi **不写**安装 / 卸载注册表。应用自己的代码也不写注册表。

`author` 在 `package.json` 里是字符串，不是 `{ name }`。卸载项里的发布者名字因此可能是空的。不要为了填这个字段去改 author 的形状，除非同时改所有读取它的地方。

## 本机网络与 winCodeSign

### Electron 压缩包下载超时

本机让 electron-builder 重新下载 Electron zip，会出现 `Timeout awaiting 'request' for 600000ms`。依赖已经在 `node_modules/electron/dist` 时，跳过这次下载：

```text
npm run dist:win -- --config.electronDist=node_modules/electron/dist
```

这只影响**本机核对**。Release 上的三平台包以 CI 打出来的为准，体积和本机这份可以不一样。

### 不要整库删缓存

Windows 签名工具是 electron-builder 自己管的，不要改依赖版本去换一套，也不要删整个 `%LOCALAPPDATA%\electron-builder\Cache` 或 npm 缓存。

当前用的是 toolset 默认 `0.0.0`，实际下载旧包 **winCodeSign-2.6.0**（不是 beta 的 1.0.0 / 1.1.0，那两套现在没用）：

- 地址：`https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-2.6.0/winCodeSign-2.6.0.7z`
- 大小：5635384 字节
- SHA-256：`cdaec7154dda7cc31f88d886e2489379a0625a737d610b5ae7f62a12f16743a4`

解压时 7-Zip 可能对包里的 macOS 符号链接 `libcrypto.dylib` / `libssl.dylib` 报退出码 2（「客户端没有所需的特权」）。Windows 上的 `signtool.exe` 这时已经在 `windows-10\x64\` 里，缓存仍会被标成完成。看到 exit 2 不要把整个 Cache 删掉重来。

只想强制重下这一份时，删这两个位置（有才删）：

- `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign-2.6.0\`
- `%LOCALAPPDATA%\electron-builder\Cache\downloads\5db8ec4e4d81df3a662548d5f1b46fece6e20113bae229cb6f3838c1baf16b03\`

重下仍然失败时，手工补上，不要换工具版本：

1. 按上面的大小和 SHA-256 核对 7z。
2. 放到 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign-2.6.0\winCodeSign-2.6.0.7z`，让 electron-builder 自己解压。
3. 或者设 `ELECTRON_BUILDER_BINARIES_MIRROR`（例如 `https://npmmirror.com/mirrors/electron-builder-binaries/`）后再打。
4. 机器上已经有 Windows SDK 的 signtool 时，设 `SIGNTOOL_PATH` 为那个 `signtool.exe` 的完整路径。这是 electron-builder 认的覆盖，不是另写一套签名脚本。

## 改打包配置时先看的测试

`tests/packaging.test.mjs` 锁着这几条：预编译包文件名、不再排除 darwin/linux、`afterPack`、mac 的 `identity: "-"` 和 entitlements、Windows 强制 sha256、证书脚本里有 `CreateSelfSigned`、没有 `Cert:\CurrentUser`、没有 `ConvertTo-SecureString`。改 yml 或证书脚本后至少跑：

```text
node --test tests/packaging.test.mjs
```

## 还没做，也不要顺手做

- 公共信任的 Windows 发布者：要买证书，配 `WIN_CSC_LINK`。
- Apple 公证：要 Developer ID，并删掉 `identity: "-"`。
- Linux GPG：要自己的密钥，不要写进仓库。
- 为了躲开 winCodeSign / 证书模块，升级 electron-builder 或其它依赖。
