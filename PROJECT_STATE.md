# FrameAI Windows 公开构建与发布

## 项目映射

- 仓库 [helloasv/FrameAI](https://github.com/helloasv/FrameAI)，工作分支 `frameai/windows`，公开主分支 `main`。基线 [CC Switch 4.0.62](https://github.com/farion1231/cc-switch/commit/bca0bb63986be5d99b1de4229e5a1ae3f73fe8ba)，独立版本标签 `frameai-4.0.62-beta.1`。包含上游的 Unix 测试条件修正。
- 客户端采用 Tauri、React、Rust。原授权中心提供本人账号登录、用量和默认账号选择。Windows 使用 `pro.frameai.cc`，数据目录为 `~/.frameai-cc`。外部客户端的工作配置仍由多个工具共同使用。启动时不迁移既有 Codex 历史，遇到无法证明归属的路由标记时保留现场。
- [ai.thelinkfx.com](https://ai.thelinkfx.com/) 为独立静态站，仓库内 `website/` 存放源码。网站没有登录、结算或客户数据后台。下载文件单独部署。服务器地址、身份及部署凭据不入库。
- 保留上游 MIT 版权。官网和 GitHub 仅发布公开版。桌面程序不使用上游自动更新服务。

## Windows x64 命令行构建

使用 Node 24、pnpm 10.12.3、Windows MSVC 与 Windows SDK。上游固定工具链见 `rust-toolchain.toml`，本次本地验证使用 Rust 1.100.1 MSVC。请先安装 Microsoft Edge WebView2 运行时。不要对生产账户执行测试。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm exec vitest run tests/components/AuthCenterGroups.test.tsx tests/components/AuthCenterPanel.test.tsx tests/components/CodexOAuthSection.test.tsx tests/hooks/useManagedAuth.test.tsx tests/components/FirstRunNoticeDialog.test.tsx tests/contexts/FrameAIUpdateContext.test.tsx tests/integration/App.test.tsx tests/components/AboutSection.test.tsx tests/contexts/UpdateContext.autoUpdate.test.tsx src/components/frameai/frame-store.test.tsx --maxWorkers=3 --minWorkers=1 --testTimeout=30000
node website/website.test.cjs
pnpm run build:renderer
Set-Location src-tauri
$env:CARGO_PROFILE_RELEASE_LTO='false'
$env:CARGO_PROFILE_RELEASE_OPT_LEVEL='1'
cargo test --locked --release --lib --features custom-protocol --config 'profile.release.package.cc-switch.opt-level=0' -- frameai_data_is_isolated_from_original_cc_switch frame_store::tests:: startup_preserves_foreign_proxy_without_own_write_evidence startup_moves_legacy_takeover_state_over_to_the_modes --test-threads=1
cargo build --locked --release --bin cc-switch --features custom-protocol --config 'profile.release.package.cc-switch.codegen-units=64'
```

公开构建只启用 `custom-protocol`，内嵌 `catalog.public.json`。禁止发布启用了 `internal-catalog` 的制品，也不要使用 `--all-features`。单独的测试配置与发布输出应彼此隔离。普通 Cargo 目标目录中生成 `target/release/cc-switch.exe`，分发时命名为 `FrameAI.exe`。

## 发布门禁

1. 检查分支、文件范围、`git diff --check`、许可证、构建结果、产品名、版本和程序架构。不可将本机临时路径、私有报价、真实配置或会话加入源码及下载包。
2. 从干净的已提交源码根目录运行 `python scripts/pack-frameai.py <公开版EXE> <新的空输出目录>`，分别生成 Windows ZIP 和带有 MIT 许可证的源码 ZIP。Windows 包含主程序、许可和使用说明。用 SHA256 验证压缩包与内部文件。
3. 在 `helloasv/FrameAI` 的已验收提交上创建 GitHub 预发布。使用 `frameai-*` 标签。上游 `v*` 工作流和更新签名配置不适用于此分支。
4. 官网按 [网站说明](website/README.md) 仅部署静态资源和同批公开下载包。先校验再切换，验证 HTTPS、下载文件的 SHA256 和相邻站点健康。如有异常，保留旧目录并切回已核对的版本。
5. 这里的测试只覆盖模拟行为和构建。真实浏览器授权、账号切换、目标客户端重载和实时额度需要另行实机验收，发布说明须保留此限制。
