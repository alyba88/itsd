# IT 服务台系统

IT 桌面支持服务质量管理配套系统，包含 C/S 版（Electron 客户端 + Node REST + SQLite）与 Web 版（云端 SDK）两套实现。

## 目录结构

| 目录 | 说明 |
|------|------|
| `itsd-cs/` | C/S 版源码，含 Electron 客户端与独立后端 |
| `itservice-desk/` | Web 版源码，基于 WorkBuddy Cloud SDK |
| `deploy/` | nginx 反向代理与 systemd 配置模板 |
| `docs/` | 部署方案说明（Word + Markdown） |
| `security/itsd-ca.crt` | HTTPS 私有 CA 根证书，客户端导入后消除证书警告 |

## 本地运行

```bash
cd itsd-cs
npm install
npm run server
```

开发环境下 Electron 客户端默认连接 `http://127.0.0.1:8787/api`。如需连接远程 HTTPS 后端：

```bash
ITSD_API_BASE=https://8.148.196.140/itsd/api
```

## 服务器部署

完整步骤见 `docs/IT服务台部署方案说明.docx` 或 `docs/DEPLOYMENT.md`。简要流程：

1. 安装 Node.js 22+、nginx、openssl。
2. 将 `itsd-cs/` 部署到 `/opt/itsd`。
3. 复制 `deploy/systemd/itsd.service` 到 `/etc/systemd/system/`，启用服务。
4. 复制 `deploy/nginx/` 下配置，执行 `nginx -t && systemctl reload nginx`。
5.  HTTPS 访问 `https://8.148.196.140/itsd/`，客户端下载并导入 `security/itsd-ca.crt`。

## 演示账号

| 账号 | 角色 | 初始密码 |
|------|------|----------|
| admin | 服务经理 | 首次交付后由管理员修改 |
| agent | 服务台专员 | Agent@123 |
| engineer | 二线工程师 | Eng@123 |
| staff | 员工 | Staff@123 |

## 安全提示

- 本仓库**不包含**服务器密码、GitHub 令牌、数据库文件或任何私钥。
- `security/itsd-ca.crt` 是公钥根证书，可随客户端分发。
- 生产部署后应立即修改演示账号密码，并限制 8787 端口仅本机访问。
