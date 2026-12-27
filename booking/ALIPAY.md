# 支付宝扫码收款与查单

## 当前边界

网站订单服务默认运行在人工模式。未设置 `FRAMEAI_ALIPAY_CONFIG` 时，不导入支付库，不连接支付宝，回调入口不接受通知。客服仍能按原方式处理旧单。收费不等于充值，核销后由客服人工核对资格、办理和确认实际交付。没有 ZovoCard 接口、自动退款或客户登录凭据采集。桌面公测 5 沿用人工结账。

## 可重复的离线验收

从仓库根目录执行，使用已安装前端依赖及独立 Python 虚拟环境。令当前环境的 python 指向该环境，或为 Node 脚本指定 PYTHON。生产机不要运行模拟器。

```sh
python -m pip install -r booking/requirements-payments.txt
python -m unittest discover -s booking -p "test_*.py"
node --test website/admin.test.cjs website/store-payment.test.cjs website/booking.test.cjs
node website/alipay.integration.cjs
node website/portal.integration.cjs
node website/checkout.integration.cjs
```

验收要确认支付适配器测试实际运行。缺少 cryptography 时它们会跳过。Linux 还覆盖文件权限。集成测试在临时 SQLite 库中通过回环 HTTP 连接网站、工作台与订单服务。独立测试进程生成两组一次性测试密钥，验证模拟请求与响应签名，拦截支付网关调用，禁止该进程主动外连。虚拟商户只经进程标准输入输出接收测试指令。生产程序没有模拟成功路由。切勿把测试文件、测试订单、密钥或模拟二维码投入生产。

## 接口与开通条件

适配器实现支付宝公钥模式 RSA2 的 [扫码预创建](https://developer.alibaba.com/docs/api.htm?apiId=862&docType=4)、[查单与通知](https://developer.alibaba.com/docs/doc.htm?articleId=105170&docType=1&source=search&treeId=194)。支付宝将这一产品列为线下交易预创建。商户需确认该应用的已签约产品、商品类目与实际网站收款场景得到支持。普通静态收款码、电脑网站支付、服务商代收与证书模式不能直接代入本配置。其他产品需要匹配其接口。

先在隔离环境核实签约及沙盒联调结果。未得到明确的实付启用授权时，线上保持默认人工模式。商户文件只放在服务端受限目录，例如由 systemd LoadCredential 提供给服务账号的只读文件。不要放在代码仓库、公开网站、客服界面、日志、聊天或命令行参数中。环境变量仅保存配置文件绝对路径，文件权限 0400 或 0600。字段如下。

| 字段 | 内容 |
| --- | --- |
| environment | sandbox 或 production。沙盒须显式指定隔离的 FRAMEAI_DB，严禁混用数据库 |
| enable_production | 生产环境需要额外布尔值 true，测试时禁止设置 |
| app_id | 实际支付宝应用 ID 字符串 |
| seller_id | 该应用对应的收款商户 PID 字符串 |
| merchant_private_key_pem | 应用 RSA 私钥，PEM 格式，至少 2048 位 |
| alipay_public_key_pem | 支付宝平台验签公钥，PEM 格式，至少 2048 位 |

服务端只允许固定网关。适配器只接受预期格式的 HTTPS qr.alipay.com 付款链接。仅接受 UTF-8 表单通知。固定回调地址为 `https://ai.thelinkfx.com/api/alipay/notify`，部署使用 nginx.example.conf 中的专用 POST 路由；无需登录 Cookie 或浏览器 Origin。独立沙盒服务不要向生产站点投递测试回调。离线测试不发送任何请求至该域名。正式接入前应在受控的专用测试回调地址完成提供方联调，若沙盒域名不同，先按支付宝文档另行核准适配。

## 状态与处理

- 已配置后，网站新定价订单或新报价的账号订单用订单金额快照和固定商户单号创建唯一意图。已有定价订单不会补发收款码。超时后按原单查询，不重复创建。金额以整数分核对。
- 商家服务器验证支付宝签名、对应的应用和商户、订单、金额与交易状态，并在写事务中核销。重复回调不会重复生成核销事项。订单状态 paid 作为客服待办，只有客服可继续标记办理和完成。通知不会向系统提醒展示用户联系方式。
- 付款码有效期 15 分钟。网站等待时约每 5 秒更新。后台按分钟分批补查，持续 24 小时。异常、过期、配置不匹配时不展示失效二维码。需核实时按原商户单号对账，客服可在订单详情点“向支付宝查单”，每单至少间隔 30 秒。只查询，绝不重发或用截图人工覆盖支付结果。
- 在保留期内，迟到的有效回调仍可核对，重复通知不会把已完成订单退回待办。每次换商户、环境、应用或停用接口前先核对未结订单。退款、争议、过期未付交易由商户另行处理，系统不发起退款。订单和关联支付意图随 30 天清理，独立保管必要的财务记录。

## 部署

暂停服务与清理计时器。一致备份 SQLite 后安装 booking.py 和 alipay_gateway.py，后者仅在显式配置时启用。v4 → v5 仅新增支付意图及索引，校验旧表内容双向一致、无自动补收、无外键异常。恢复服务后验证健康、默认模式、反向代理和原桌面订单协议。恢复静态页面时保留 v5 服务与库，不能用旧数据库覆盖新订单。
