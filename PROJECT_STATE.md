# FrameAI Windows 公开构建与发布

## 项目映射

- 仓库 [helloasv/FrameAI](https://github.com/helloasv/FrameAI)，工作分支 `frameai/windows`，公开主分支 `main`。基线 [CC Switch 4.0.62](https://github.com/farion1231/cc-switch/commit/bca0bb63986be5d99b1de4229e5a1ae3f73fe8ba)，独立版本标签 `frameai-4.0.62-beta.5`。包含上游的 Unix 测试条件修正。
- 客户端采用 Tauri、React、Rust。沿用原授权中心。公测 5 默认在一个页面搜索、筛选和添加账号，支持的平台按账号显示额度。高级视图保留上游功能。任务分工只生成手动交接提示。账号行复用上游直连切换，匹配账号绑定并在多卡时显式选择。配置更新和已打开的桌面窗口身份分别判断。Windows 使用 `pro.frameai.cc`，数据目录为 `~/.frameai-cc`。外部客户端的工作配置仍由多个工具共同使用。启动时不迁移既有 Codex 历史，遇到无法证明归属的路由标记时保留现场。
- [ai.thelinkfx.com](https://ai.thelinkfx.com/) 的静态前端存放在 `website/`。网页和桌面商城共用产品表单、公开价格和下单接口。桌面原生请求只发往固定官网地址，不跟随重定向。同源 [订单服务](booking/README.md) 使用 Python、SQLite 和 Linux systemd。网站注册后下单并按身份查单，旧单和桌面仍使用订单号及邮箱。管理员通过 /admin 工作台改价、配置全站客服、发出客服邀请，也可用受限命令行。客服在工作台处理回访、付款和交付。默认人工收款。官网可选[支付宝直连](booking/ALIPAY.md)或 [ZPAY](booking/ZPAY.md)，开启后工作台提示已收款待办，客服人工充值。原桌面单保留人工核销。业务数据库在站点与仓库之外，订单、预约和审计记录保留 30 天后按日清理，账号单独保存。下载文件单独部署。服务器地址、身份及部署凭据不入库。
- 保留上游 MIT 版权。官网和 GitHub 仅发布公开版。桌面程序不使用上游自动更新服务。

官网按品牌展示会员及地区起价。v9 订单服务新增网站专属的注册指导，保留历史回执和管理员定价。16 款商品显示服务范围、核对步骤和售后说明。仅 ChatGPT 会员分地区。ZPAY 支持指定通道和单层封装查单响应，离线验证扫码内容、自动核销、客服提醒、补查和人工交付。默认仍由客服核账。Windows 公测 5、对应源码与校验文件继续使用原发布版本。网站单独通过 main 与 website 分支同步，变更见 [网站发布说明](website/README.md)。

此前的 v9 补丁允许未登记邮箱的账号在确认订单时补填一次并随订单保存。先部署后端再发布网页。用临时空邮箱管理员账号补测下单、重试、查单和收款通知。

确认页将输入框放在「联系邮箱」行。修改店铺脚本或样式后，用 `node website/version-assets.cjs` 更新入口引用，连同资源一起发布。入口页每次重新验证缓存。复核商品直达链接加载的脚本和样式版本，并以无邮箱模拟账号测试输入与下单。

ZPAY 使用 `FRAMEAI_ZPAY_CHECKOUT=mapi` 获取平台付款码。按[部署步骤](booking/ZPAY.md)更新代理超时、受信来源地址及原单取码接口。托管链接仅展示按钮，保留原回调、数据库、商户绑定及未决订单。模拟余额不足、同单重取、扫码内容、回调核账和客服提醒。二维码和共享模块的版本号随入口脚本一并更新。

## 收款和交付

工作台默认进入充值台，仅展示支付平台已确认到账且已提交办理的会员单。经办人接单，核对客户授权后生成唯一办理单。仅登记人工办理渠道和受理单号，异常须查原交易，权益到账后人工确认交付。管理端可本机匹配回执。未付款、待查账和历史人工单在「订单与客服」处理。已移除演练入口，服务端接单校验支付记录，使用 v11 数据库。顾客端显示总价、支付宝、账号确认和交付进度。未连接外部充值 API，不接收用户登录凭据。详见[工作台说明](website/README.md)。

v11 新增订单办理资料表。顾客在自动收款的网站会员单确认目标账号和订阅状态。客服可先接单，锁定前必须有顾客提交的资料。权益核实后才能确认交付。历史已锁定工单继续按原进度办理。回环模拟覆盖独立授权、预检、余额不足、超时查原单、防重及权益核对。模拟结果不代表已接入真实充值渠道。桌面程序和下载包不变。

## Windows x64 命令行构建

使用 Node 24、pnpm 10.12.3、Windows MSVC 与 Windows SDK。上游固定工具链见 `rust-toolchain.toml`，本次本地验证使用 Rust 1.100.1 MSVC。请先安装 Microsoft Edge WebView2 运行时。不要对生产账户执行测试。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
pnpm run typecheck
pnpm exec vitest run tests/components/CodexAccountApply.test.tsx tests/components/CodexOauthAccountQuota.test.tsx tests/hooks/CodexAccountQuotaCache.test.tsx tests/components/CodexStaleClientsNotice.test.tsx tests/components/AuthCenterGroups.test.tsx tests/components/AuthCenterPanel.test.tsx tests/components/CodexOAuthSection.test.tsx tests/hooks/useManagedAuth.test.tsx tests/components/FirstRunNoticeDialog.test.tsx tests/contexts/FrameAIUpdateContext.test.tsx tests/integration/App.test.tsx tests/components/AboutSection.test.tsx tests/contexts/UpdateContext.autoUpdate.test.tsx src/components/frameai/frame-store.test.tsx src/components/frameai/FrameHome.test.tsx src/components/frameai/TaskSplit.test.tsx tests/components/CompactAccounts.test.tsx tests/components/FrameShellHeader.test.tsx --maxWorkers=3 --minWorkers=1 --testTimeout=30000
node website/website.test.cjs
node --test website/booking.test.cjs
node website/checkout.integration.cjs
python -m pip install -r booking/requirements-payments.txt
node website/alipay.integration.cjs
node website/zpay.integration.cjs
node website/zpay.integration.cjs --legacy-owner
node website/zpay.integration.cjs --hosted --legacy-owner
node website/zpay.integration.cjs --balance --legacy-owner
node --test website/admin.test.cjs website/store-payment.test.cjs
node website/portal.integration.cjs
python -m unittest discover -s booking -p "test_*.py" -v
pnpm run build:renderer
Set-Location src-tauri
$env:CARGO_PROFILE_RELEASE_LTO='false'
$env:CARGO_PROFILE_RELEASE_OPT_LEVEL='1'
cargo test --locked --release --lib --features custom-protocol --config 'profile.release.package.cc-switch.opt-level=0' -- frameai_data_is_isolated_from_original_cc_switch frame_store::tests:: frame_shop::tests:: startup_preserves_foreign_proxy_without_own_write_evidence startup_moves_legacy_takeover_state_over_to_the_modes codex_direct_account_switch_reports_the_cached_login sync_creates_one_card_per_saved_account_across_all_supported_apps sync_is_idempotent_preserves_edits_and_skips_already_bound_accounts switch_to_managed_codex_official_with_unresolvable_account_keeps_current_unchanged codex_route_view_reports_clients_stale_after_a_mode_switch --test-threads=1
cargo build --locked --release --bin cc-switch --features custom-protocol --config 'profile.release.package.cc-switch.codegen-units=64'
```

[结账沙箱](booking/SANDBOX.md) 使用临时库和回环 HTTP，模拟付款与余额。Linux 下全量后端测试使用已有授权的服务身份执行。测试文件不部署到站点或线上服务目录。

公开构建只启用 `custom-protocol`，内嵌 `catalog.public.json`。禁止发布启用了 `internal-catalog` 的制品，也不要使用 `--all-features`。单独的测试配置与发布输出应彼此隔离。普通 Cargo 目标目录中生成 `target/release/cc-switch.exe`，分发时命名为 `FrameAI.exe`。

## 发布门禁

1. 检查分支、文件范围、`git diff --check`、许可证、构建结果、产品名、版本和程序架构。不可将本机临时路径、私有报价、真实配置或会话加入源码及下载包。
2. 从干净的已提交源码根目录运行 `python scripts/pack-frameai.py <公开版EXE> <新的空输出目录>`，分别生成 Windows ZIP 和带有 MIT 许可证的源码 ZIP。Windows 包含主程序、许可和使用说明。用 SHA256 验证压缩包与内部文件。
3. 在 `helloasv/FrameAI` 的已验收提交上创建 GitHub 预发布。使用 `frameai-*` 标签。上游 `v*` 工作流和更新签名配置不适用于此分支。
4. 官网按 [网站说明](website/README.md) 部署静态资源和同批公开下载包。[订单后端](booking/README.md) 单独部署，不得将数据库、管理命令或测试工具放到网站目录。从 v10 升级至 v11 前暂停写入和清理并备份。按订单服务说明先升级后端，双向核对原来的 18 张表，第 19 张表记录顾客办理资料。验证完整性、外键与索引，确认旧单、价格与已有利润快照不变。只在重新接单前允许还原备份。核对桌面目录 15 项和网站目录 16 项后再切换网站。单独提高定价接口的请求体上限，测试管理员整表保存、版本冲突及客服权限。地区报价单独配置。核实九个根目录文件、四张 WebP 商品图及新单收款后的自动交接，检查默认人工模式及独立回调路由，保留旧单收款未知的语义。更新进度接口独立限流和管理员命令。核对目录价格、幂等回执、单笔报价、查单权限及清理计时器。检查二维码模块、按单链接和客服待办。上线前逐项核对实际销售价格，管理员可单独改价或用 ask 恢复询价。检查后端拒绝过期价格，重试不重复插单。先校验再切换，验证 HTTPS、下载文件的 SHA256 和相邻站点健康。如有异常，保留已升级的兼容后端，已有新会员订单时，静态站也必须兼容自动交接与旧单手动提交。不要将新订单库交给旧后端。
5. 命令行测试覆盖构建、模拟账号、订单接收和隔离的付款模拟，不能证明真实扣款、交付或界面显示效果。真实浏览器授权、账号切换、目标客户端重载和实时额度需要另行实机验收，发布说明须保留此限制。
