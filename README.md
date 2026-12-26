# FrameAI 静态网站

独立中文静态网站；直接打开 `index.html` 或使用任意静态服务器。全部样式、图标、脚本为本地文件，无构建依赖、网络请求、统计或登录功能。支持部署到任意子路径。

`app.js` 内的 `config.repositoryUrl` 为已确认的公开仓库 `https://github.com/helloasv/FrameAI`。已确认的官网域名 `https://ai.thelinkfx.com/` 用于 canonical 元数据；下载及本地资源均使用相对链接。生产环境需要单独配置 DNS 和 HTTPS。第三方链接仅在主动点击时打开。

发布组装时，将已验证的公开制品放入 `downloads/`：

- `FrameAI-CC-4.0.62-win-x64.zip`
- `SHA256SUMS.txt`
- `FrameAI-CC-4.0.62-source.zip`

源码包必须保留 CC Switch 的 MIT 许可证和署名。此目录不生成或自带二进制；发布前需核对实际文件、版本与 SHA256。源码包应为公开版本，排除私人配置、账号和内部产品目录。

账号和额度预览仅使用明确标注的合成示例；目录不展示价格、不代购、不收款。实际账号授权与额度能力由桌面端及平台官方提供。

无界面检查：`node website.test.cjs`。检查本地资源与下载契约、目录组合筛选、输出转义、筛选事件、预览点击与键盘切换。该检查不启动浏览器或应用，不验证真实账号、实际下载制品或视觉效果。
