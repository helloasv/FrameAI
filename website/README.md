# FrameAI 官网

[ai.thelinkfx.com](https://ai.thelinkfx.com/) 使用独立的 HTTPS 站点。公开目录仅部署 `index.html`、`styles.css`、`logo.svg`、`app.js`、`booking.css`、`booking.js` 和经过校验的下载文件。主项目的 `website/` 与独立的 `website` 分支同步。

## 预约

`#catalog` 显示安装指导 ¥29、配置指导 ¥59。可以用 `?service=install#catalog` 或 `?service=setup#catalog` 预选。用户提交预约后获得编号，人工邮件确认，页面不扣款。第三方工具目录放在 `#tools`。

静态页面仅在主动提交时调用同源 `POST /api/bookings`。用 [主分支预约服务说明](https://github.com/helloasv/FrameAI/tree/main/booking) 配置 Linux 后端、限流、日志和清理任务。内容安全策略须允许 `connect-src 'self'`。订单、联系邮箱、管理工具及数据库均置于公开网站之外。页面不上传登录信息。后端按服务 ID 决定价格，重试使用相同请求编号。前端、服务端和客户端目录中的价格需要一并核对。

## 发布检查

运行 `node website.test.cjs` 与 `node --test booking.test.cjs` 检查目录、资源和模拟预约。下载目录 `downloads/` 包含 `FrameAI-CC-4.0.62-win-x64.zip`、`FrameAI-CC-4.0.62-source.zip`、`SHA256SUMS.txt`。分别核对官网和 GitHub 上的相同制品。保留 MIT 许可证及上游署名。切换站点前检查两档服务的预约、重复提交和管理员回读，仅清理本次创建的合成记录。
