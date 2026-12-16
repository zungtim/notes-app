# 开发与构建

## 启动与测试

使用受支持的 Node.js LTS（最低 22）。从仓库根目录执行 `npm start`，访问 `http://127.0.0.1:4317`。`PORT` 可指定端口。不要向公网开放本地服务，也不要同时运行两个服务读写同一份数据。

`npm test` 会检查 `config/release-files.json`，在 `_workspace/` 内复制列明的源码、文档及测试，用独立数据运行。`npm run prepare:release` 生成源码副本及 SHA-256 清单，不会上传。修改文件范围时须同步更新清单。

## 桌面版构建

需要 Windows x64、.NET Framework 4.8、Windows PowerShell 5.1、WebView2 Evergreen 运行时及 Node.js。关闭桌面窗口后，在仓库根目录执行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-desktop.ps1 -Install
```

构建脚本从 NuGet 获取 Microsoft.Web.WebView2，验证固定的 SHA-256 后将两个托管组件嵌入 EXE；可传 `-PackagePath` 使用同版本的离线 nupkg。安装到 `runtime/desktop/` 后会在实际安装位置验证 WebView2。此检查不启动笔记服务。

## Windows 下载包

在 Windows PowerShell 中运行 `./scripts/package-windows.ps1`。脚本从全新编译的桌面程序及明确列出的 Web 资源、启动脚本、许可和指南生成 ZIP，逐文件回读校验，并输出 `.sha256` 文件。不要直接打包工作目录。

GitHub Actions 的 `Windows release` 在 `v1.1.1` 标签推送后从对应提交测试并构建，只将 ZIP 和校验文件作为 Release 附件上传。下载包根目录仅有 `笔记.exe` 一个启动入口。内部脚本供桌面程序调用，无需单独执行。

## 存储与兼容

`src/server.mjs` 提供本机 HTTP 接口；`src/lib/` 负责笔记、图片和偏好。`src/public/` 包含界面、白板和阅读器；`src/desktop/` 负责 Windows 窗口及关闭前的保存确认。

旧版笔记沿用原 ID 和连接。新增的可选 `board` 字段记录类型和所属子白板；入口必须同主题且不能成环。节点位置与尺寸按视图单独保存。内容更新使用版本号检查，遇到冲突不覆盖已有数据。修改这些行为时请补充合成测试，尤其是跨版本导入、连接和空库启动。
