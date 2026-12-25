# PowerLessToy Message Center

跨浏览器（Chrome & Firefox MV3）的 WebSocket 日志告警中转扩展：通过常驻后台接收后端日志监控消息，按浏览器焦点状态智能路由到页面内 Toast 或操作系统原生通知中心（自动兼容 Linux / Windows / macOS）。

## 核心特性

- **焦点感知路由**
  - **浏览器聚焦时**：仅向当前聚焦窗口的**单个激活标签页**注入 Shadow DOM 隔离的 Toast（不打扰其他标签页），支持 `path` 日志路径一键复制、鼠标悬停暂停倒计时。
  - **浏览器失焦或受限页面时**：自动回退为浏览器原生系统通知（`notifications.create`），副屏或切到终端时也不会漏掉告警。
- **防刷屏与突发聚合**
  - 3 秒窗口内同源同标题（或同 `id`）告警自动原地合并并显示 `×N` 计数。
  - 页面 Toast 最多同时叠放 5 条，超出部分自动折叠提示。
  - OS 系统通知带 1.5 秒节流聚合，防止高频日志轰炸系统通知中心。
- **常驻保活与自动重连**
  - 每 20 秒双向 `ping`/`pong` 心跳 + 65 秒超时检测 + 指数退避重连 + 1 分钟 `alarms` 看门狗兜底。
- **轻量 Popup 面板**
  - 查看实时连接状态、暂停/重连、配置 WebSocket 地址（默认 `ws://localhost:8080`）、开关防刷屏/失焦回退、按级别筛选历史记录并一键复制日志路径。

## 消息协议（JSON）

```json
{
  "type": "notify",
  "id": "optional-dedup-key",
  "level": "info | warning | error | critical",
  "source": "nginx-gateway",
  "title": "Nginx 502 Bad Gateway",
  "message": "connect() failed while connecting to upstream fastcgi://php-fpm:9000",
  "path": "/mnt/wsl/docker/nginx/logs/error.log:214",
  "timestamp": 1766667984000
}
```

## 构建与加载

```bash
cd apps/message-center
npm run build
```

- **Chrome**：打开 `chrome://extensions` → 开发者模式 →「加载已解压的扩展程序」→ 选择 `apps/message-center/dist/chrome`（或 `apps/message-center` 根目录）。
- **Firefox**：打开 `about:debugging#/runtime/this-firefox` →「临时载入附加组件」→ 选择 `apps/message-center/dist/firefox/manifest.json`。

## 临时测试服务与控制台（零依赖）

```bash
cd apps/message-center
npm run test-server
```

启动后访问 `http://localhost:8080` 即可测试持续随机推送、同源/随机高频风暴以及延迟 4 秒切去终端后的系统通知；也支持直接通过 HTTP 推送：

```bash
curl -X POST http://localhost:8080/notify \
  -H 'Content-Type: application/json' \
  -d '{"level":"error","source":"php-fpm","title":"PHP Fatal Error","message":"Connection refused","path":"/mnt/wsl/docker/php-app/storage/logs/laravel.log:88"}'
```
