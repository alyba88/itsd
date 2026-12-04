# IT服务台部署方案说明

## 执行摘要

本方案用于指导 IT 服务台系统从开发环境到公网服务器的标准化部署。系统采用 C/S 架构：Electron 桌面客户端或浏览器通过 HTTPS 访问 nginx，由 nginx 将 `/itsd/` 路径下的静态资源、API 与上传文件反向代理至本地 Node.js 服务，服务层使用 SQLite 持久化业务数据。

当前生产服务器为 Ubuntu 22.04，公网 IP 为 `8.148.196.140`，程序目录 `/opt/itsd`，systemd 服务名 `itsd`，监听 `127.0.0.1:8787`（部署环境通过环境变量调整为 `0.0.0.0:8787`）。HTTPS 入口为 `https://8.148.196.140/itsd/`，采用私有 CA 签发证书，SAN 覆盖服务器 IP 与 `www.alyba.me` 等域名。

方案覆盖环境准备、服务部署、数据库初始化、nginx 与 HTTPS 配置、客户端接入、验证清单、日常运维、备份恢复、故障排查、回滚与安全注意事项，面向运维实施人员，可作为现场部署与交接的操作依据。

## 一、项目概述

### 1.1 建设目标

IT 服务台系统用于承载桌面支持服务的工单受理、分派、处理、评价与投诉、知识库、问题与变更管理、SLA 监控以及 KPI 看板。通过统一的 Web/桌面入口，实现服务请求可追溯、过程可审计、指标可度量。

### 1.2 部署范围

本次部署包含三个层次：

- 接入层：nginx 负责 80/443 端口监听、`/itsd/` 子路径分流、静态资源与图片代理、TLS 终止。
- 应用层：Node.js 自研 REST 服务，提供认证、工单、用户、权限、KPI、上传、操作日志等接口。
- 数据层：SQLite 单文件数据库，存放用户、工单、流转日志、权限矩阵、操作日志与上传图片元数据。

### 1.3 访问入口

| 用途 | 地址 | 说明 |
|------|------|------|
| 浏览器访问 | `https://8.148.196.140/itsd/` | 推荐入口，需信任私有 CA 后显示安全锁 |
| HTTP 兼容访问 | `http://8.148.196.140/itsd/` | 保留入口，便于旧客户端过渡 |
| 健康检查 | `https://8.148.196.140/itsd/api/health` | 返回 JSON，含 `ok:true` |
| CA 证书下载 | `https://8.148.196.140/itsd-ca.crt` | 供客户端导入信任 |

## 二、系统架构与组件

### 2.1 架构说明

客户端发起请求时，nginx 根据路径将流量分发到不同后端：

| 路径 | 代理目标 | 用途 |
|------|----------|------|
| `/itsd/api/` | `http://127.0.0.1:8787/api/` | 所有 REST API |
| `/itsd/uploads/` | `http://127.0.0.1:8787/uploads/` | 工单图片等上传文件 |
| `/itsd/vendor/` | `http://127.0.0.1:8787/vendor/` | 前端第三方静态库 |
| `/itsd/` | `http://127.0.0.1:8787/ui/` | 单页应用 HTML、JS、CSS |

原有站点继续由 `location /` 代理到 `http://127.0.0.1:3000`，本次改造未改动其配置。

### 2.2 技术栈

| 层次 | 技术 | 说明 |
|------|------|------|
| 桌面客户端 | Electron | 可连接本地后端或远程 HTTPS 后端 |
| Web 前端 | 原生 HTML/CSS/JavaScript | 单页应用，无构建步骤 |
| 后端 | Node.js `node:http` | 零第三方 Web 框架，JWT/HMAC 鉴权 |
| 数据库 | Node 内置 `node:sqlite` | 单文件数据库，免额外安装 |
| 反向代理 | nginx 1.18 | 80/443 监听、TLS 终止、子路径分流 |
| 进程管理 | systemd | 开机自启、异常自动重启 |

## 三、服务器与环境准备

### 3.1 基础环境

| 项目 | 要求 |
|------|------|
| 操作系统 | Ubuntu 22.04 LTS |
| CPU / 内存 | 最低 1 核 1 GB，推荐 2 核 4 GB |
| Node.js | v22 及以上（需内置 `node:sqlite`） |
| nginx | 1.18 及以上 |
| 端口 | 80、443 对公网开放；8787 仅本机或内网使用 |
| 时区 | Asia/Shanghai，保证 SLA 与日志时间一致 |

### 3.2 依赖安装

```bash
sudo apt update
sudo apt install -y nginx openssl curl
node -v
```

如 Node.js 版本低于 22，需先升级至 v22+，否则 `node:sqlite` 不可用。

### 3.3 目录规划

| 路径 | 用途 |
|------|------|
| `/opt/itsd` | 程序主目录 |
| `/opt/itsd/server` | 后端代码 |
| `/opt/itsd/server/data` | 数据库与上传文件 |
| `/opt/itsd/client` | 前端静态资源 |
| `/etc/nginx/sites-available/alyba` | nginx 站点配置 |
| `/etc/nginx/snippets/itsd-locations.conf` | `/itsd/` 反代公共配置 |
| `/etc/ssl/itsd` | CA 与服务器证书 |
| `/var/www/letsencrypt` | ACME 验证文件目录（保留） |

## 四、后端服务部署

### 4.1 代码上传

将项目目录上传至 `/opt/itsd`，确保 `server/server.js`、`server/db.js`、`client/index.html`、`client/renderer.js`、`client/styles.css` 与 `client/vendor/xlsx.full.min.js` 存在。

### 4.2 systemd 服务

创建 `/etc/systemd/system/itsd.service`：

```ini
[Unit]
Description=IT Service Desk Backend
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/itsd
Environment=ITSD_HOST=0.0.0.0
Environment=ITSD_PORT=8787
ExecStart=/usr/bin/node /opt/itsd/server/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

执行：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now itsd
sudo systemctl status itsd
```

### 4.3 数据库初始化

首次启动时后端会自动建表并写入演示数据，包括用户、工单、知识库、问题、变更、流转日志与权限矩阵。数据库文件为 `/opt/itsd/server/data/itsd.db`。

初始化完成后应立即修改管理员密码，并核对角色权限矩阵；已有数据库升级时，程序通过 `PRAGMA table_info` 平滑新增列，不会覆盖既有业务数据。

## 五、nginx 与 HTTPS 配置

### 5.1 反向代理

80 与 443 两个 server 块共同引用 `/etc/nginx/snippets/itsd-locations.conf`，避免配置漂移。配置修改后必须执行：

```bash
sudo nginx -t
sudo systemctl reload nginx
```

### 5.2 HTTPS 证书

由于 Let's Encrypt 海外验证节点无法稳定解析服务器域名且 HTTP 验证连接被重置，当前采用私有 CA 自签证书。证书存放于 `/etc/ssl/itsd`：

| 文件 | 用途 |
|------|------|
| `ca.crt` | 根证书，需下发客户端导入 |
| `ca.key` | 根私钥，严禁外发 |
| `server.crt` | 服务器证书 |
| `server.key` | 服务器私钥，严禁外发 |

证书 SAN 包含：`www.alyba.me`、`alyba.me`、`8-148-196-140.nip.io`、`IP:8.148.196.140`，有效期 10 年。CA 根证书 SHA256 指纹为 `0cea13b00250c5c953088ed79d9b36bcfc17212a97efb45a3210812cb4e6b0fc`。

80 端口保留 `/.well-known/acme-challenge/` 验证入口，待 DNS 与网络条件恢复后，可直接重新申请公网可信证书。

### 5.3 客户端信任 CA

未导入 CA 的设备访问 HTTPS 会提示证书不受信任，但连接仍然加密。导入方式：

1. 下载 `https://8.148.196.140/itsd-ca.crt`。
2. Windows 双击证书，选择“安装证书”→“本地计算机”→“受信任的根证书颁发机构”。
3. macOS 执行 `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain itsd-ca.crt`。
4. Linux 执行 `sudo cp itsd-ca.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates`。
5. Firefox 需在“设置 → 隐私与安全 → 证书 → 查看证书 → 证书颁发机构”中单独导入。

## 六、客户端接入

### 6.1 浏览器

用户直接访问 `https://8.148.196.140/itsd/`。前端通过 `location.origin + APP_BASE + '/api'` 自动拼接 API 地址，HTTPS 与子路径部署无需额外配置。

### 6.2 Electron 客户端

客户端默认连接本机 `http://127.0.0.1:8787/api`。如需连接远程服务器，启动时设置环境变量：

```bash
ITSD_API_BASE=https://8.148.196.140/itsd/api
```

该变量由 `preload.js` 读取并注入 `window.desktop.apiBase`，渲染进程据此请求远程 API。注意客户端所在机器同样需要导入 CA 根证书。

## 七、部署验证清单

| 序号 | 检查项 | 预期结果 |
|------|--------|----------|
| 1 | `systemctl status itsd` | active (running) |
| 2 | `curl http://127.0.0.1:8787/api/health` | 返回 `{"ok":true,...}` |
| 3 | `curl -k -I https://8.148.196.140/itsd/` | HTTP 200 |
| 4 | 访问 `/itsd/renderer.js`、`/itsd/styles.css` | HTTP 200 |
| 5 | 访问 `/itsd/vendor/xlsx.full.min.js` | HTTP 200 |
| 6 | HTTPS 下登录并读取 `/api/bootstrap` | HTTP 200 |
| 7 | 上传测试图片并读取 | 上传 201，读取 200 且类型正确 |
| 8 | 导入 CA 后浏览器访问 | 地址栏显示安全锁 |
| 9 | 检查 HTTP 旧入口 | 仍可访问 `/itsd/` |
| 10 | 检查原站点 `/` | 原有 3000 站点不受影响 |

## 八、日常运维与备份

### 8.1 服务管理

```bash
sudo systemctl status itsd
sudo systemctl restart itsd
sudo journalctl -u itsd -n 100 --no-pager
```

### 8.2 数据备份

数据库为单文件，建议在业务低峰期执行一致性备份：

```bash
sqlite3 /opt/itsd/server/data/itsd.db ".backup /opt/itsd/server/data/itsd.db.bak"
tar -czf itsd-backup-$(date +%F).tar.gz /opt/itsd/server/data /etc/ssl/itsd /etc/nginx/sites-available/alyba
```

备份文件应存放到独立磁盘或对象存储，并定期演练恢复。

### 8.3 日志管理

业务日志包括 `ticket_logs`（工单流转）与 `operation_logs`（用户操作审计），均存于 SQLite，可从“操作日志”页面按用户、模块、动作与关键字查询。nginx 访问日志位于 `/var/log/nginx/access.log`，错误日志位于 `/var/log/nginx/error.log`。

## 九、故障排查

| 现象 | 常见原因 | 处理建议 |
|------|----------|----------|
| 页面空白 | 前端 JS 报错或资源 404 | 浏览器 F12 查看控制台，核对 `/itsd/` 静态资源 |
| 登录报网络异常 | CORS 预检未放行方法 | 检查后端 `Access-Control-Allow-Methods` 是否含 `PUT` |
| 权限保存失败 | 预检被拦截 | 确认 OPTIONS 返回 204 且包含允许的方法与头 |
| 建单 500 | 可选日期字段为 `undefined` | 确认后端写入前统一使用 `|| null` |
| HTTPS 证书警告 | 客户端未导入 CA | 下载并导入 `itsd-ca.crt` |
| 上传图片无法访问 | nginx 未代理 `/uploads/` | 核对 `itsd-locations.conf` 与后端静态路由 |
| 403 无权限 | 角色权限矩阵限制 | 在“权限管理”中核对对应菜单与操作权限 |

## 十、回滚与升级

### 10.1 配置回滚

每次修改 nginx 前应备份：

```bash
sudo cp /etc/nginx/sites-available/alyba /etc/nginx/sites-available/alyba.bak-$(date +%Y%m%d-%H%M%S)
```

配置测试失败时恢复备份并执行 `nginx -t && systemctl reload nginx`。

### 10.2 版本升级

建议流程：备份数据库与配置 → 上传新代码 → 重启 `itsd` → 执行验证清单 → 观察 24 小时。若出现异常，恢复上一版本代码与数据库备份并重启服务。

## 十一、安全注意事项

1. 严禁将 `ca.key`、`server.key`、服务器 root 密码或数据库备份上传至公开仓库。
2. 数据库文件包含密码哈希与业务数据，应限制文件权限为 `600`，并定期备份。
3. 公网仅开放 80/443 端口；8787 端口不应直接暴露到公网。
4. 管理员账号首次登录后立即修改密码，停用不必要的演示账号。
5. 私有 CA 仅适用于本系统；如需对外正式服务，应替换为公网可信证书并启用 HSTS。
6. 上传图片仅允许 PNG/JPG/GIF/WEBP，单张不超过 5 MB，避免恶意文件写入。
7. 定期审计 `operation_logs`，发现异常登录、越权操作或批量导出及时处置。

## 附录 A：演示账号

| 账号 | 角色 | 初始密码 |
|------|------|----------|
| admin | 服务经理 | 首次交付密码，登录后立即修改 |
| agent | 服务台专员 | Agent@123 |
| engineer | 二线工程师 | Eng@123 |
| staff | 员工 | Staff@123 |

## 附录 B：常用命令速查

```bash
sudo systemctl restart itsd
sudo nginx -t && sudo systemctl reload nginx
curl -k -sS https://8.148.196.140/itsd/api/health
curl -k -sS -o /dev/null -w "%{http_code}\n" https://8.148.196.140/itsd/
openssl x509 -in /etc/ssl/itsd/server.crt -noout -text | grep -A1 "Subject Alternative Name"
```
