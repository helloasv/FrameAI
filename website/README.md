# FrameAI 会员商城

[选购](https://ai.thelinkfx.com/) · [查单与付款](https://ai.thelinkfx.com/?orders=1) · [预选 Plus](https://ai.thelinkfx.com/?service=chatgpt-plus#catalog)

## 客户操作

订单确认页显示商品、价格、规格和联系邮箱。订单创建后点「查看订单与付款」。回访时通过订单号与原邮箱查单。商户为该单设置支付宝付款链接后，客户可扫码或点击付款。付款后向商户报告，人工核对到账、办理并更新结果。没有付款链接或需要帮助时可请求人工客服。客服在后台为该单提供联系方式。没有自动发信、收款回调或第三方自动交付。

## 部署

部署七个静态文件 `index.html`、`styles.css`、`logo.svg`、`app.js`、`booking.css`、`booking.js` 和 `order-qr.js`。二维码在本地生成，库版权与 MIT 声明随文件保留。确保服务器支持 JS 模块、同源连接与 HTTPS。下载文件单独校验和部署。独立的 website 分支与主分支的 website/ 目录一致。

先按[订单服务说明](https://github.com/helloasv/FrameAI/tree/main/booking) 升级 v3 数据库、管理员命令和 Nginx。公开目录只含静态文件和已验证的下载。用户信息、付款链接和管理员脚本不得放入站点目录。价格由 `GET /api/catalog` 提供，`POST /api/bookings` 创建订单，`POST /api/order-status` 处理单笔查询、请求客服与付款上报。禁止在 URL 放入客户查询凭据。原订购客户端可以继续创建订单。

## 验证

从完整仓库安装依赖后执行以下命令。集成测试还需要 Python 3 和 Node 24。

```sh
node website/website.test.cjs
node --test website/booking.test.cjs
node website/checkout.integration.cjs
```

集成测试自动建立临时库，模拟访问者下单和管理员操作，拦截所有付款跳转。请勿用真实客户订单测试。下载目录包含 `FrameAI-CC-4.0.62-win-x64.zip`、`FrameAI-CC-4.0.62-source.zip` 和 `SHA256SUMS.txt`，应与同版 GitHub 公测发布一致。
