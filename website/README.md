# FrameAI 会员商店

[首页](https://ai.thelinkfx.com/) · [全部商品](https://ai.thelinkfx.com/#catalog) · [订单](https://ai.thelinkfx.com/?orders=1) · [咨询](https://ai.thelinkfx.com/#contact) · [客服工作台](https://ai.thelinkfx.com/admin)

## 买家

首页展示三款推荐商品。公开商品链接形如 `/?service=chatgpt-plus#catalog`，打开即显示套餐介绍、规格、条件、办理时间和售后说明。可以直接分享。网站购买需要 FrameAI 用户名、独立密码和联系邮箱。用户可在付款前单独预约回访。微信与客服邮箱由商家统一设置。

网站订单绑定到创建人的账号。登录后点“我的订单”查进度。桌面公测 5 及旧订单仍用原订单号与邮箱从“旧订单 / 桌面查单”查询。两种订单不会按邮箱自动关联。价格以服务器为准，改价保留已提交订单的金额。

仅支持人工办理。确认资格后，工作人员发送该订单专用的支付宝商户收款链接。用户打开支付宝后核对商户和金额。付款上报只代表申请查账。用户无需提交第三方登录信息，订单号不能兑换。没有自动发信、支付回调或第三方自动充值。

## 工作台

管理员首次使用服务器签发的限时邀请开通。登录后设置公开联系方式、管理商品价格，按需邀请客服。保持页面开启，工作台约每 15 秒检查新订单、付款上报、售后请求和售前回访。可在支持的浏览器开启系统通知。关页、休眠、浏览器节流或网络中断会影响提醒。客服在商户端核对到账后录入实收金额，依次核销、开始办理并确认实际交付。

## 部署与验证

只发布九项静态资源，分别为 `index.html`、`styles.css`、`store.js`、`app.js`、`order-qr.js`、`logo.svg`、`admin.html`、`admin.css`、`admin.js`。保留二维码库许可。下载目录继续提供经过校验的 Windows 公测 5 及其对应源码，商城更新不更换客户端制品。

先升级[订单服务 v4](https://github.com/helloasv/FrameAI/tree/main/booking)与 Nginx，再切换静态目录。HTTPS 同源 POST，保留浏览器 Cookie。历史 `booking.js` 只供兼容测试。不要发布数据库、测试、邀请码或运维脚本。

```sh
node website/website.test.cjs
node --test website/admin.test.cjs website/booking.test.cjs
node website/portal.integration.cjs
node website/checkout.integration.cjs
```

均采用临时库或模拟环境。支付跳转在本地截获，测试不会产生实际消费。
