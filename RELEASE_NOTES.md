# FrameAI 4.0.62 · Windows x64 公测 3

[下载与使用说明](https://github.com/helloasv/FrameAI/blob/main/README_ZH.md) · [会员商城](https://ai.thelinkfx.com/) · [CC Switch 上游](https://github.com/farion1231/cc-switch/tree/v4.0.62)

## 一个页面管理账号

- 启动默认进入「账号」。按平台、名称或邮箱查找，直接看各账号的可查询额度。点「添加账号」选择平台，使用原有官方授权。ChatGPT 允许选择浏览器或设备代码登录。
- 「API」「Skills」保留快捷入口。原有供应商、路由等功能收在「高级」。任务分工可生成规划和执行提示词，由用户复制到相应工具。
- Codex 直连模式的「应用到 Codex」更新绑定的官方配置。多张匹配时手动选择。**运行中的 Codex 窗口可能仍保留原身份**，请保存工作并核对，必要时完整退出后重开。请勿同时使用多个配置管理器。

## 软件内和网页都可询价

- 支持 ChatGPT、Claude、Google AI 会员和 Codex 点数。网页首页直接显示套餐，安装与配置指导收在下方。软件仍免费。
- 选择套餐，填写联系邮箱并确认保存，提交后获得订单编号。由人工报价、线下确认收款与履约。不会自动扣款或代登录。无需提交密码、验证码、Session 或 API Key。
- 自部署者请先按 [订单服务说明](https://github.com/helloasv/FrameAI/tree/main/booking) 升级数据库与价格接口，再切换前端。保留原订单及下单时的价格。

## Windows 下载

选择 `FrameAI-CC-4.0.62-win-x64.zip`，按本页的 `SHA256SUMS.txt` 校验后解压并打开 `FrameAI.exe`。需 WebView2，未签名，无自动更新。与之前公测共用 FrameAI 本地目录，文件版本仍为 4.0.62，请按发布标签和校验值识别版本。

本次使用命令行和隔离夹具验证。未进行真实授权、实时额度或运行中 Windows 客户端切换验收。源代码与上游版权说明按 MIT 许可分发。
