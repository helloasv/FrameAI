# FrameAI 会员商城

[官网](https://ai.thelinkfx.com/) 直接展示会员和点数，保留免费 Windows 下载入口。公开目录只部署 `index.html`、`styles.css`、`logo.svg`、`app.js`、`booking.css`、`booking.js` 及已校验的下载文件。主项目的 `website/` 与独立的 `website` 分支同步。

## 按标价下单

例如 [ChatGPT Plus 购买](https://ai.thelinkfx.com/?service=chatgpt-plus#catalog) 可直接选中套餐。安装与配置指导默认折叠。客户端和网页共用 `app.js` 的表单和产品定义。服务端 `GET /api/catalog` 返回当前价格，空值显示「询价」。访客先确认一份商品的规格和金额，提供联系邮箱并同意保存，主动提交时才会调用 `POST /api/bookings`。提交成功显示可复制的订单编号和未付款状态，由人工联系，线下确认收款与履约。页面不会扣款、收集登录信息或自动续费。

用 [主分支订单服务说明](https://github.com/helloasv/FrameAI/tree/main/booking) 部署后端、限流和清理任务。内容安全策略须允许 `connect-src 'self'`。订单、管理工具和数据库均须与公开目录隔离。配置价格时用服务端管理命令，已创建的订单保留下单时的价格。逐项标价后显示购买操作。调回 `ask` 时相应商品恢复人工报价。所有静态资源与公开源码均不内置运营方采购成本。

## 发布检查

在主仓库安装锁定的依赖后，运行 `node website/website.test.cjs` 与 `node --test website/booking.test.cjs`。先完成订单库迁移，检查目录、价格变化、重复提交、人工报价和管理员回读。只清理本次的合成记录。保留兼容新订单的后端，单独切换静态前端。

下载目录 `downloads/` 含 `FrameAI-CC-4.0.62-win-x64.zip`、`FrameAI-CC-4.0.62-source.zip` 和 `SHA256SUMS.txt`。核对官网与 GitHub 公开制品的 SHA256，保留 MIT 许可证和上游署名。
