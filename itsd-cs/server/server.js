/* IT 服务台 C/S 版 · 独立后端服务（Node 内置 HTTP + SQLite） */
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const pathm = require('node:path');
const XLSX = require('xlsx');
const { db, init, hashPassword, verifyPassword, VIEWS, ALL_VIEWS, DEFAULT_PERMISSIONS, ROLES,
        UPLOAD_DIR, resetToSeed, clearBusinessData, createBackup, listBackups, importDatabase } = require('./db');

const PORT = Number(process.env.ITSD_PORT || 8787);
const HOST = process.env.ITSD_HOST || '127.0.0.1';
const SECRET = process.env.ITSD_SECRET || 'itsd-cs-local-secret';
init();

/* ---------- 工具 ---------- */
function send(res, status, data) {
  const body = JSON.stringify(data == null ? {} : data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD'
  });
  res.end(body);
}
function sendXlsx(res, wb, filename) {
  const buf = XLSX.write(wb, { type:'buffer', bookType:'xlsx' });
  res.writeHead(200, {
    'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Expose-Headers':'Content-Disposition',
    'Content-Length': buf.length
  });
  res.end(buf);
}
function sendDbFile(res, file, filename) {
  const buf = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'X-File-Name': encodeURIComponent(filename),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Disposition, X-File-Name',
    'Content-Length': buf.length
  });
  res.end(buf);
}
function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; if (Buffer.byteLength(raw) > maxBytes) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const IMAGE_MIME = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp' };
function parseImages(v) {
  if (Array.isArray(v)) return v.filter(x => typeof x === 'string' && x);
  if (typeof v !== 'string' || !v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a.filter(x => typeof x === 'string' && x) : []; }
  catch { return []; }
}
function formatTicket(t) { return t ? { ...t, images: parseImages(t.images) } : t; }
function sign(payload) {
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
  return p + '.' + s;
}
function verify(token) {
  try {
    const [p, s] = String(token || '').split('.');
    if (!p || !s) return null;
    const expect = crypto.createHmac('sha256', SECRET).update(p).digest('base64url');
    if (s.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expect))) return null;
    const obj = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (!obj.exp || obj.exp < Date.now()) return null;
    return obj;
  } catch { return null; }
}
function auth(req) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const payload = verify(token);
  if (!payload) return null;
  const user = db.prepare('SELECT id, username, display_name, department, role, status, phone, email FROM users WHERE id = ?').get(payload.uid);
  if (!user || user.status === '停用') return null;
  return user;
}
function publicUser(u) {
  return {
    id: u.id, username: u.username, name: u.display_name, display_name: u.display_name,
    department: u.department, role: u.role, status: u.status || '启用',
    phone: u.phone || '', email: u.email || '', allowedViews: allowedViews(u.role)
  };
}
function all(sql, ...args) { return db.prepare(sql).all(...args); }
function run(sql, ...args) { return db.prepare(sql).run(...args); }
function one(sql, ...args) { return db.prepare(sql).get(...args); }

/* ---------- 菜单权限 ---------- */
function allowedViews(role) {
  const rows = all('SELECT view_key FROM role_permissions WHERE role = ? AND allowed = 1', role);
  const set = new Set(rows.map(r => r.view_key));
  set.add('settings'); // 个人设置任何角色都可用
  return [...set];
}
function serviceDeskNames() {
  return all("SELECT display_name FROM users WHERE role='服务台专员' AND status='启用' AND display_name IS NOT NULL AND display_name<>'' ORDER BY id").map(x => x.display_name);
}
function randomServiceDesk() {
  const names = serviceDeskNames();
  return names.length ? names[Math.floor(Math.random() * names.length)] : '';
}
/* 员工仅能看到/操作自己提出的工单：诉求人优先，创建人兜底 */
function ownsTicket(user, t) {
  if (!user || !t) return false;
  if (user.id != null && t.created_by === user.id) return true;
  return !!user.display_name && t.requester_name === user.display_name;
}
function permissionMatrix() {
  const rows = all('SELECT role, view_key, allowed FROM role_permissions');
  const matrix = {};
  for (const role of ROLES) matrix[role] = {};
  for (const r of rows) {
    if (!matrix[r.role]) matrix[r.role] = {};
    matrix[r.role][r.view_key] = !!r.allowed;
  }
  return { views: VIEWS, roles: ROLES, matrix };
}
function viewForPath(path) {
  if (path.startsWith('/api/users')) return 'users';
  if (path.startsWith('/api/permissions')) return 'permissions';
  if (path.startsWith('/api/data')) return 'data';
  if (path === '/api/kpi/global') return 'kpi-global';
  if (path === '/api/kpi') return 'kpi';
  if (path === '/api/operation-logs') return 'oplog';
  if (path.startsWith('/api/problems')) return 'problems';
  if (path.startsWith('/api/changes')) return 'changes';
  if (path.startsWith('/api/kb')) return 'kb';
  if (/^\/api\/tickets\/\d+\/dispatch$/.test(path)) return 'dispatch';
  if (path.startsWith('/api/tickets')) return 'tickets';
  return null;
}
const userView = u => ({ id:u.id, username:u.username, display_name:u.display_name, department:u.department, role:u.role, phone:u.phone||'', email:u.email||'', status:u.status||'启用', created_at:u.created_at||null });

/* 统一记录用户操作日志（谁 / 何时 / 哪个模块 / 做了什么 / 目标对象 / 变更详情） */
function logOp(user, module, action, opts = {}) {
  try {
    run(`INSERT INTO operation_logs (user_id,username,display_name,role,module,action,target_type,target_id,target_label,detail,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      user ? user.id : null,
      user ? user.username : 'system',
      user ? user.display_name : '系统',
      user ? user.role : '',
      module, action,
      opts.targetType || null,
      opts.targetId != null ? String(opts.targetId) : null,
      opts.targetLabel || null,
      opts.detail || null,
      new Date().toISOString());
  } catch (e) { console.error('[操作日志] 写入失败:', e.message); }
}

function computeKPI() {
  const t = all('SELECT * FROM tickets');
  const total = t.length;
  const closed = t.filter(x => x.status === '已关闭');
  const resolved = t.filter(x => x.resolved_at);
  const rated = t.filter(x => x.satisfaction_score != null);
  const pct = (n, d) => d ? n / d : null;
  const hours = (a, b) => b && a ? (new Date(b) - new Date(a)) / 3600000 : 0;
  return {
    sla: pct(t.filter(x => x.sla_met === 1).length, total),
    response: pct(t.filter(x => x.response_met === 1).length, total),
    mttr: resolved.length ? resolved.reduce((s, x) => s + hours(x.created_at, x.resolved_at), 0) / resolved.length : null,
    fcr: pct(t.filter(x => x.first_contact_resolved).length, total),
    front: pct(t.filter(x => x.handler_level === '一线').length, total),
    reopen: pct(t.filter(x => x.reopened).length, total),
    csat: rated.length ? rated.reduce((s, x) => s + x.satisfaction_score, 0) / rated.length : null,
    rate: pct(rated.length, closed.length),
    complaint: pct(t.filter(x => x.has_complaint).length, total),
    total, closed: closed.length, pending: t.filter(x => x.status === '待受理').length,
    doing: t.filter(x => x.status === '处理中').length
  };
}

/* ---------- 路由 ---------- */
async function route(req, res, url) {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;
  let m;

  if (method === 'GET' && path === '/api/health') return send(res, 200, { ok: true, service: 'IT服务台后端', time: new Date().toISOString() });

  /* 工单图片文件（本地 C/S 存储） */
  if (method === 'GET' && path.startsWith('/uploads/')) {
    const name = path.slice('/uploads/'.length);
    if (!/^[A-Za-z0-9_-]+\.(png|jpe?g|gif|webp)$/i.test(name)) return send(res, 404, { error: '图片不存在' });
    const file = pathm.join(UPLOAD_DIR, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: '图片不存在' });
    const ext = pathm.extname(file).slice(1).toLowerCase();
    const buf = fs.readFileSync(file);
    res.writeHead(200, {
      'Content-Type': IMAGE_MIME[ext] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(buf);
  }

  /* Excel 解析库（供浏览器端导入使用） */
  if (method === 'GET' && path === '/vendor/xlsx.full.min.js') {
    const file = pathm.join(__dirname, '..', 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js');
    if (!fs.existsSync(file)) return send(res, 404, { error: 'Excel 组件未安装，请执行 npm install' });
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*' });
    return res.end(buf);
  }

  /* 客户端静态资源预览入口（便于浏览器端联调，正式桌面端由 Electron 加载本地文件） */
  if (method === 'GET' && (path === '/' || path.startsWith('/ui'))) {
    const rel = path === '/' ? 'index.html' : (path === '/ui' || path === '/ui/' ? 'index.html' : path.slice(4));
    const safe = rel.replace(/[^a-zA-Z0-9._/-]/g, '');
    const file = pathm.join(__dirname, '..', 'client', safe);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: '资源不存在' });
    const ext = pathm.extname(file);
    const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }[ext] || 'application/octet-stream';
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*' });
    return res.end(buf);
  }

  if (method === 'POST' && path === '/api/auth/login') {
    const body = await readBody(req);
    const u = one('SELECT * FROM users WHERE username = ?', String(body.username || '').trim());
    if (!u || !verifyPassword(String(body.password || ''), u.password_hash)) return send(res, 401, { error: '账号或密码错误' });
    if ((u.status || '启用') === '停用') return send(res, 403, { error: '账号已停用，请联系管理员' });
    const token = sign({ uid: u.id, role: u.role, exp: Date.now() + 12 * 3600 * 1000 });
    logOp(publicUser(u), '认证', '登录', { detail: `账号 ${u.username} 登录成功` });
    return send(res, 200, { token, user: publicUser(u) });
  }

  const user = auth(req);
  if (!user) return send(res, 401, { error: '登录已失效，请重新登录' });

  /* 图片上传：接收 data URL，落盘后返回可访问地址 */
  if (method === 'POST' && path === '/api/uploads') {
    const b = await readBody(req, 8 * 1024 * 1024);
    const m = String(b.dataUrl || '').match(/^data:image\/(png|jpe?g|gif|webp);base64,([\s\S]+)$/i);
    if (!m) return send(res, 400, { error: '仅支持 PNG、JPG、GIF、WEBP 图片' });
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 5 * 1024 * 1024) return send(res, 400, { error: '图片不能超过 5 MB' });
    const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
    const name = crypto.randomUUID() + '.' + ext;
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(pathm.join(UPLOAD_DIR, name), buf);
    return send(res, 201, { url: '/uploads/' + name, size: buf.length });
  }

  const needView = viewForPath(path);
  if (needView && !allowedViews(user.role).includes(needView))
    return send(res, 403, { error: '当前角色没有访问「' + (VIEWS.find(v => v.key === needView) || {}).label + '」的权限' });

  if (method === 'GET' && path === '/api/auth/me') return send(res, 200, { user: publicUser(user) });

  if (method === 'PATCH' && path === '/api/profile/role') {
    const body = await readBody(req);
    const role = ['员工', '服务台专员', '二线工程师', '服务经理'].includes(body.role) ? body.role : '员工';
    const oldRole = user.role;
    run('UPDATE users SET role = ? WHERE id = ?', role, user.id);
    if (oldRole !== role) logOp(user, '个人设置', '切换角色', { detail: `角色由「${oldRole}」改为「${role}」` });
    return send(res, 200, { user: { ...publicUser(user), role } });
  }

  /* ---------- 用户与密码管理 ---------- */
  const EXCEL_HEADERS = ['登录账号','姓名','部门','角色','手机','邮箱','状态','初始密码'];
  function workbookFromUsers(rows, withPassword) {
    const data = rows.map(u => ({
      '登录账号':u.username, '姓名':u.display_name, '部门':u.department, '角色':u.role,
      '手机':u.phone || '', '邮箱':u.email || '', '状态':u.status || '启用',
      '初始密码':withPassword ? '' : ''
    }));
    const ws = XLSX.utils.json_to_sheet(data, { header:EXCEL_HEADERS });
    ws['!cols'] = [{wch:16},{wch:12},{wch:16},{wch:14},{wch:16},{wch:24},{wch:10},{wch:16}];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '用户清单');
    const note = XLSX.utils.aoa_to_sheet([
      ['填写说明'],
      ['1. 登录账号必填，4-32 位字母/数字/下划线/点/横线，且不可重复。'],
      ['2. 姓名、部门、角色必填；角色只能是：员工 / 服务台专员 / 二线工程师 / 服务经理。'],
      ['3. 状态填「启用」或「停用」，留空默认启用。'],
      ['4. 初始密码可留空，留空时统一为 Welcome@123；密码至少 8 位。'],
      ['5. 导入时勾选「覆盖同名账号」才会更新已存在用户，否则跳过。'],
      ['6. 导出的文件不含任何密码或密码哈希。']
    ]);
    note['!cols'] = [{wch:90}];
    XLSX.utils.book_append_sheet(wb, note, '填写说明');
    return wb;
  }

  if (method === 'GET' && path === '/api/users/template') {
    return sendXlsx(res, workbookFromUsers([], true), '用户导入模板.xlsx');
  }
  if (method === 'GET' && path === '/api/users/export') {
    logOp(user, '用户管理', '导出用户', { detail:'导出用户清单 Excel' });
    return sendXlsx(res, workbookFromUsers(all('SELECT * FROM users ORDER BY id'), false), 'IT服务台用户清单.xlsx');
  }
  if (method === 'GET' && path === '/api/users') {
    return send(res, 200, { users: all('SELECT * FROM users ORDER BY id').map(userView), views: VIEWS, roles: ROLES });
  }
  if (method === 'POST' && path === '/api/users/import') {
    const b = await readBody(req);
    const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) return send(res, 400, { error:'没有可导入的数据' });
    const overwrite = !!b.overwrite;
    let created = 0, updated = 0, skipped = 0;
    const errors = [];
    const now = new Date().toISOString();
    const ins = db.prepare('INSERT INTO users (username,password_hash,display_name,department,role,phone,email,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)');
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      const username = String(r['登录账号'] || r.username || '').trim();
      const name = String(r['姓名'] || r.display_name || '').trim();
      const dept = String(r['部门'] || r.department || '').trim() || '—';
      const role = ROLES.includes(r['角色'] || r.role) ? (r['角色'] || r.role) : '员工';
      const phone = String(r['手机'] || r.phone || '').trim();
      const email = String(r['邮箱'] || r.email || '').trim();
      const status = String(r['状态'] || r.status || '启用').trim() === '停用' ? '停用' : '启用';
      const pwd = String(r['初始密码'] || r.password || 'Welcome@123').trim() || 'Welcome@123';
      if (!/^[A-Za-z0-9_.-]{4,32}$/.test(username)) { errors.push(`第 ${i+2} 行：登录账号不合法`); continue; }
      if (!name) { errors.push(`第 ${i+2} 行：姓名必填`); continue; }
      if (pwd.length < 8) { errors.push(`第 ${i+2} 行：初始密码至少 8 位`); continue; }
      const exists = one('SELECT id FROM users WHERE username = ?', username);
      if (exists && !overwrite) { skipped++; continue; }
      if (exists) {
        run('UPDATE users SET display_name=?, department=?, role=?, phone=?, email=?, status=? WHERE id=?', name, dept, role, phone, email, status, exists.id);
        if (r['初始密码'] || r.password) run('UPDATE users SET password_hash=?, password_changed_at=? WHERE id=?', hashPassword(pwd), now, exists.id);
        updated++;
      } else {
        ins.run(username, hashPassword(pwd), name, dept, role, phone, email, status, now);
        created++;
      }
    }
    logOp(user, '用户管理', '导入用户', { detail:`Excel 导入：新增 ${created}、更新 ${updated}、跳过 ${skipped}、失败 ${errors.length}` });
    return send(res, 200, { created, updated, skipped, errors });
  }
  if (method === 'POST' && path === '/api/users') {
    const b = await readBody(req);
    const username = String(b.username || '').trim();
    const name = String(b.display_name || '').trim();
    const pwd = String(b.password || 'Welcome@123');
    if (!/^[A-Za-z0-9_.-]{4,32}$/.test(username)) return send(res, 400, { error:'登录账号需 4-32 位字母、数字、下划线、点或横线' });
    if (!name) return send(res, 400, { error:'姓名必填' });
    if (pwd.length < 8) return send(res, 400, { error:'初始密码至少 8 位' });
    if (one('SELECT id FROM users WHERE username = ?', username)) return send(res, 400, { error:'登录账号已存在' });
    const role = ROLES.includes(b.role) ? b.role : '员工';
    const now = new Date().toISOString();
    const info = run('INSERT INTO users (username,password_hash,display_name,department,role,phone,email,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      username, hashPassword(pwd), name, String(b.department || '—'), role, String(b.phone||''), String(b.email||''), b.status==='停用'?'停用':'启用', now);
    logOp(user, '用户管理', '新建用户', { targetType:'用户', targetId:info.lastInsertRowid, targetLabel:name, detail:`账号 ${username}，角色 ${role}` });
    return send(res, 201, { user: userView(one('SELECT * FROM users WHERE id = ?', info.lastInsertRowid)) });
  }
  if (method === 'POST' && path === '/api/change-password') {
    const b = await readBody(req);
    const cur = one('SELECT * FROM users WHERE id = ?', user.id);
    const np = String(b.newPassword || '');
    if (!verifyPassword(String(b.oldPassword || ''), cur.password_hash)) return send(res, 400, { error:'原密码不正确' });
    if (np.length < 8) return send(res, 400, { error:'新密码至少 8 位' });
    run('UPDATE users SET password_hash=?, password_changed_at=? WHERE id=?', hashPassword(np), new Date().toISOString(), user.id);
    logOp(user, '个人设置', '修改密码', { detail:'本人修改登录密码' });
    return send(res, 200, { ok:true });
  }
  m = path.match(/^\/api\/users\/(\d+)\/reset-password$/);
  if (method === 'POST' && m) {
    const target = one('SELECT * FROM users WHERE id = ?', Number(m[1]));
    if (!target) return send(res, 404, { error:'用户不存在' });
    const pwd = String((await readBody(req)).password || (Math.random().toString(36).slice(2,10) + 'Aa1!'));
    if (pwd.length < 8) return send(res, 400, { error:'新密码至少 8 位' });
    run('UPDATE users SET password_hash=?, password_changed_at=? WHERE id=?', hashPassword(pwd), new Date().toISOString(), target.id);
    logOp(user, '用户管理', '重置密码', { targetType:'用户', targetId:target.id, targetLabel:target.display_name, detail:`账号 ${target.username} 的密码已重置` });
    return send(res, 200, { password: pwd });
  }
  m = path.match(/^\/api\/users\/(\d+)$/);
  if (method === 'PATCH' && m) {
    const id = Number(m[1]);
    const target = one('SELECT * FROM users WHERE id = ?', id);
    if (!target) return send(res, 404, { error:'用户不存在' });
    const b = await readBody(req);
    const role = ROLES.includes(b.role) ? b.role : target.role;
    const status = b.status === '停用' || b.status === '启用' ? b.status : target.status;
    if (target.id === user.id && status === '停用') return send(res, 400, { error:'不能停用当前登录账号' });
    if (target.role === '服务经理' && (status === '停用' || role !== '服务经理')) {
      const n = one("SELECT COUNT(*) AS n FROM users WHERE role='服务经理' AND status='启用'").n;
      if (n <= 1) return send(res, 400, { error:'至少保留一名启用的服务经理' });
    }
    run('UPDATE users SET display_name=?, department=?, role=?, phone=?, email=?, status=? WHERE id=?',
      String(b.display_name || target.display_name), String(b.department || target.department), role,
      String(b.phone || ''), String(b.email || ''), status, id);
    const changes = [];
    if (target.role !== role) changes.push(`角色由「${target.role}」改为「${role}」`);
    if (target.status !== status) changes.push(`状态由「${target.status}」改为「${status}」`);
    logOp(user, '用户管理', '编辑用户', { targetType:'用户', targetId:id, targetLabel:target.display_name, detail:changes.join('；') || '更新用户资料' });
    return send(res, 200, { user: userView(one('SELECT * FROM users WHERE id = ?', id)) });
  }
  if (method === 'DELETE' && m) {
    const id = Number(m[1]);
    const target = one('SELECT * FROM users WHERE id = ?', id);
    if (!target) return send(res, 404, { error:'用户不存在' });
    if (id === user.id) return send(res, 400, { error:'不能删除当前登录账号' });
    if (target.role === '服务经理') {
      const n = one("SELECT COUNT(*) AS n FROM users WHERE role='服务经理' AND status='启用'").n;
      if (n <= 1) return send(res, 400, { error:'至少保留一名启用的服务经理' });
    }
    run('DELETE FROM users WHERE id = ?', id);
    logOp(user, '用户管理', '删除用户', { targetType:'用户', targetId:id, targetLabel:target.display_name });
    return send(res, 200, { ok:true });
  }

  /* ---------- 菜单权限管理 ---------- */
  if (method === 'GET' && path === '/api/permissions') return send(res, 200, permissionMatrix());
  if (method === 'PUT' && path === '/api/permissions') {
    const b = await readBody(req);
    const role = b.role;
    if (!ROLES.includes(role)) return send(res, 400, { error:'角色不存在' });
    const views = Array.isArray(b.views) ? b.views.filter(v => ALL_VIEWS.includes(v)) : [];
    if (!views.includes('settings')) views.push('settings');
    const before = all('SELECT view_key, allowed FROM role_permissions WHERE role=?', role).filter(x=>x.allowed).map(x=>x.view_key).sort();
    run('DELETE FROM role_permissions WHERE role = ?', role);
    const ins = db.prepare('INSERT INTO role_permissions (role, view_key, allowed) VALUES (?,?,?)');
    for (const key of ALL_VIEWS) ins.run(role, key, views.includes(key) ? 1 : 0);
    const after = [...views].sort();
    logOp(user, '权限管理', '保存权限', { targetType:'角色', targetLabel:role, detail:`菜单权限由 ${before.length} 项调整为 ${after.length} 项` });
    return send(res, 200, { permissions: permissionMatrix(), allowedViews: allowedViews(role) });
  }

  /* ---------- 数据管理：备份 / 导出 / 导入（须管理员角色 + 本人登录密码） ---------- */
  if (method === 'GET' && path === '/api/data/backups') {
    if (user.role !== '服务经理') return send(res, 403, { error: '仅服务经理（管理员）可查看数据库备份' });
    return send(res, 200, { backups: listBackups() });
  }
  if (method === 'POST' && (path === '/api/data/backup' || path === '/api/data/export' || path === '/api/data/import')) {
    if (user.role !== '服务经理') return send(res, 403, { error: '仅服务经理（管理员）可执行数据库备份与恢复' });
    const importing = path === '/api/data/import';
    const b = await readBody(req, importing ? 150 * 1024 * 1024 : 1024 * 1024);
    const cur = one('SELECT * FROM users WHERE id = ?', user.id);
    if (!cur || !verifyPassword(String(b.password || ''), cur.password_hash))
      return send(res, 403, { error: '管理员密码不正确，操作已取消' });
    try {
      if (path === '/api/data/backup') {
        const r = createBackup();
        logOp(user, '数据管理', '备份数据库', { targetType:'数据库', targetLabel:r.filename, detail:`生成备份 ${r.filename}（${r.size} 字节），保存于数据库同目录的 backups` });
        return send(res, 200, { ok:true, ...r, message:`备份完成：${r.filename}` });
      }
      if (path === '/api/data/export') {
        const r = createBackup();
        logOp(user, '数据管理', '导出数据库', { targetType:'数据库', targetLabel:r.filename, detail:`导出一致性快照 ${r.filename}（${r.size} 字节）` });
        return sendDbFile(res, r.file, r.filename);
      }
      if (typeof b.base64 !== 'string' || !b.base64) return send(res, 400, { error: '缺少数据库文件内容' });
      const buf = Buffer.from(b.base64, 'base64');
      const r = importDatabase(buf);
      logOp(user, '数据管理', '数据导入', {
        targetType:'数据库', targetLabel: b.filename || '数据库备份',
        detail:`导入前已自动备份 ${r.safetyBackup.filename}；导入后工单 ${r.counts.tickets}、用户 ${r.counts.users}、操作日志 ${r.counts.operation_logs}；上传图片不在数据库内，未回滚`
      });
      return send(res, 200, { ok:true, ...r, message:`数据导入完成，导入前数据已自动备份：${r.safetyBackup.filename}` });
    } catch (e) {
      return send(res, 500, { error: '数据操作失败：' + (e && e.message || '未知错误') });
    }
  }

  /* ---------- 数据管理：初始化 / 清零（须管理员角色 + 本人登录密码） ---------- */
  if (method === 'POST' && (path === '/api/data/initialize' || path === '/api/data/clear')) {
    const initializing = path === '/api/data/initialize';
    if (user.role !== '服务经理') return send(res, 403, { error:'仅服务经理（管理员）可执行数据管理操作' });
    const b = await readBody(req);
    const cur = one('SELECT * FROM users WHERE id = ?', user.id);
    if (!cur || !verifyPassword(String(b.password || ''), cur.password_hash))
      return send(res, 403, { error:'管理员密码不正确，操作已取消' });
    try {
      if (initializing) {
        resetToSeed();
        logOp(user, '数据管理', '数据初始化', {
          targetType:'系统数据', targetLabel:'全部数据',
          detail:'恢复出厂演示数据：用户、权限、工单、问题、变更、知识库、日志与上传图片已重置'
        });
        return send(res, 200, { ok:true, mode:'initialize', forceRelogin:true, message:'已恢复初始演示数据，请用 admin / Admin@123 重新登录' });
      }
      const r = clearBusinessData();
      logOp(user, '数据管理', '数据清零', {
        targetType:'系统数据', targetLabel:'业务数据',
        detail:`已清空工单 ${r.counts.tickets}、工单日志 ${r.counts.ticket_logs}、知识库 ${r.counts.kb_articles}、问题 ${r.counts.problems}、变更 ${r.counts.changes}、操作日志 ${r.counts.operation_logs}，清除图片 ${r.images} 张；用户与权限保留`
      });
      return send(res, 200, { ok:true, mode:'clear', ...r, message:'业务数据已清零，用户与权限已保留' });
    } catch (e) {
      return send(res, 500, { error:'数据操作失败：' + (e && e.message || '未知错误') });
    }
  }

  if (method === 'GET' && path === '/api/bootstrap') {
    const av = allowedViews(user.role);
    const b = { user: publicUser(user), allowedViews: av };
    if (av.includes('tickets')) {
      const rows = all('SELECT * FROM tickets ORDER BY created_at DESC');
      const visible = user.role === '员工' ? rows.filter(t => ownsTicket(user, t)) : rows;
      const ids = new Set(visible.map(t => t.id));
      b.tickets = visible.map(formatTicket);
      b.logs = all('SELECT * FROM ticket_logs ORDER BY created_at DESC').filter(l => ids.has(l.ticket_id));
    }
    if (av.includes('kb')) b.kb = all('SELECT * FROM kb_articles ORDER BY created_at DESC');
    if (av.includes('problems')) b.problems = all('SELECT * FROM problems ORDER BY created_at DESC');
    if (av.includes('changes')) b.changes = all('SELECT * FROM changes ORDER BY created_at DESC');
    if (av.includes('oplog')) b.operationLogs = all('SELECT * FROM operation_logs ORDER BY created_at DESC, id DESC LIMIT 500');
    if (av.includes('users')) b.users = all('SELECT * FROM users ORDER BY id');
    if (av.includes('permissions')) b.permissions = permissionMatrix();
    if (av.includes('dispatch')) b.assignees = serviceDeskNames();
    b.serviceDeskNames = serviceDeskNames();
    return send(res, 200, b);
  }

  if (method === 'GET' && path === '/api/operation-logs') {
    const u = (url.searchParams.get('user') || '').toLowerCase();
    const mod = url.searchParams.get('module') || '';
    const act = url.searchParams.get('action') || '';
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const limit = Math.min(Number(url.searchParams.get('limit') || 500) || 500, 2000);
    let rows = all('SELECT * FROM operation_logs ORDER BY created_at DESC, id DESC');
    if (u) rows = rows.filter(x => [x.username, x.display_name].join(' ').toLowerCase().includes(u));
    if (mod) rows = rows.filter(x => x.module === mod);
    if (act) rows = rows.filter(x => x.action === act);
    if (q) rows = rows.filter(x => [x.display_name, x.username, x.module, x.action, x.target_label, x.detail].join(' ').toLowerCase().includes(q));
    return send(res, 200, { logs: rows.slice(0, limit), total: rows.length });
  }

  if (method === 'GET' && path === '/api/kpi') return send(res, 200, computeKPI());
  if (method === 'GET' && path === '/api/kpi/global') return send(res, 200, computeKPI());

  if (method === 'POST' && path === '/api/tickets') {
    const b = await readBody(req);
    if (!b.title || !b.service_type || !b.priority) return send(res, 400, { error: '缺少必填字段' });
    const now = new Date().toISOString();
    const status = b.status || '待受理';
    let assignee = b.assignee || null;
    let autoAssigned = '';
    // 分配规则：非「处理中」状态且未指定处理人时，随机分配给一名启用的服务台专员
    if (!assignee && status !== '处理中') {
      autoAssigned = randomServiceDesk();
      assignee = autoAssigned || null;
    }
    const images = parseImages(b.images).filter(u => /^\/uploads\/[A-Za-z0-9_-]+\.(png|jpe?g|gif|webp)$/i.test(u)).slice(0, 5);
    const info = run(`INSERT INTO tickets (ticket_no,title,description,service_type,priority,requester_name,requester_dept,assignee,handler_level,status,source,created_at,response_due_at,resolve_due_at,response_met,sla_met,first_contact_resolved,reopened,has_complaint,images,created_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      b.ticket_no || ('SD' + Date.now().toString().slice(-8)), b.title, b.description || '', b.service_type, b.priority,
      b.requester_name || user.display_name, b.requester_dept || user.department, assignee,
      b.handler_level || '一线', status, b.source || '服务门户', now,
      b.response_due_at || null, b.resolve_due_at || null, null, null, b.first_contact_resolved ? 1 : 0, 0, 0,
      images.length ? JSON.stringify(images) : null, user.id, now);
    const created = formatTicket(one('SELECT * FROM tickets WHERE id = ?', Number(info.lastInsertRowid)));
    run('INSERT INTO ticket_logs (ticket_id,action,operator,note,created_by,created_at) VALUES (?,?,?,?,?,?)',
      created.id, '工单创建', user.display_name, '用户通过桌面客户端统一入口提交', user.id, now);
    if (autoAssigned) {
      run('INSERT INTO ticket_logs (ticket_id,action,operator,note,created_by,created_at) VALUES (?,?,?,?,?,?)',
        created.id, '自动分派', '系统', `非处理中状态工单按规则随机分配至服务台专员「${autoAssigned}」`, user.id, now);
      logOp(user, '工单中心', '自动分派工单', { targetType: '工单', targetId: created.id, targetLabel: created.ticket_no, detail: `随机分配至「${autoAssigned}」` });
    }
    logOp(user, '工单中心', '新建工单', { targetType: '工单', targetId: created.id, targetLabel: created.ticket_no, detail: created.title });
    return send(res, 201, { ticket: created });
  }

  m = path.match(/^\/api\/tickets\/(\d+)$/);
  if (method === 'PATCH' && m) {
    const id = Number(m[1]);
    const b = await readBody(req);
    if (user.role === '员工') {
      const target = one('SELECT * FROM tickets WHERE id = ?', id);
      if (!target || !ownsTicket(user, target)) return send(res, 403, { error: '只能操作自己提出的工单' });
      const empAllowed = ['satisfaction_score','evaluated_at','has_complaint'];
      if (Object.keys(b).some(k => !empAllowed.includes(k))) return send(res, 403, { error: '员工只能提交评价或登记投诉' });
      if (Object.prototype.hasOwnProperty.call(b, 'satisfaction_score') && !['已解决','已关闭'].includes(target.status))
        return send(res, 400, { error: '工单解决后才能提交评价' });
    }
    const allowed = ['title','description','assignee','handler_level','status','first_response_at','resolved_at','closed_at','response_met','sla_met','first_contact_resolved','reopened','satisfaction_score','evaluated_at','has_complaint','response_due_at','resolve_due_at'];
    const sets = [], vals = [];
    for (const k of allowed) if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(k + ' = ?'); vals.push(b[k] === null ? null : (typeof b[k] === 'boolean' ? (b[k] ? 1 : 0) : b[k])); }
    if (!sets.length) return send(res, 400, { error: '没有可更新字段' });
    const before = one('SELECT * FROM tickets WHERE id = ?', id);
    if (!before) return send(res, 404, { error: '工单不存在' });
    sets.push('updated_at = ?'); vals.push(new Date().toISOString(), id);
    const info = run('UPDATE tickets SET ' + sets.join(',') + ' WHERE id = ?', ...vals);
    if (!info.changes) return send(res, 404, { error: '工单不存在' });

    let opAction = '更新工单', opDetail = '更新字段：' + Object.keys(b).join('、');
    if (Object.prototype.hasOwnProperty.call(b, 'status')) {
      opAction = '修改工单状态';
      opDetail = `状态由「${before.status}」改为「${b.status}」`;
    } else if (Object.prototype.hasOwnProperty.call(b, 'satisfaction_score')) {
      opAction = '提交服务评价'; opDetail = `提交 ${b.satisfaction_score} 分评价`;
    } else if (Object.prototype.hasOwnProperty.call(b, 'has_complaint')) {
      opAction = '登记投诉'; opDetail = '标记为有效投诉，24 小时内响应';
    } else if (Object.prototype.hasOwnProperty.call(b, 'first_response_at')) {
      opAction = '首次响应'; opDetail = '服务台确认受理并首次联系用户';
    } else if (Object.prototype.hasOwnProperty.call(b, 'resolved_at')) {
      opAction = '标记解决'; opDetail = '提供可用解决方案';
    } else if (Object.prototype.hasOwnProperty.call(b, 'closed_at')) {
      opAction = '关闭工单'; opDetail = '工单已关闭';
    } else if (Object.prototype.hasOwnProperty.call(b, 'assignee')) {
      opAction = '分派工单'; opDetail = `处理人变更为「${b.assignee || '待分派'}」`;
    }
    logOp(user, '工单中心', opAction, { targetType: '工单', targetId: id, targetLabel: before.ticket_no, detail: opDetail });
    return send(res, 200, { ticket: formatTicket(one('SELECT * FROM tickets WHERE id = ?', id)) });
  }

  /* 服务经理手动分派工单（独立操作权限，不依赖工单编辑权限） */
  m = path.match(/^\/api\/tickets\/(\d+)\/dispatch$/);
  if (method === 'POST' && m) {
    if (!allowedViews(user.role).includes('dispatch'))
      return send(res, 403, { error: '当前角色没有手动分派工单的权限' });
    const id = Number(m[1]);
    const b = await readBody(req);
    const assignee = String(b.assignee || '').trim();
    if (!assignee) return send(res, 400, { error: '请选择处理人' });
    if (!serviceDeskNames().includes(assignee)) return send(res, 400, { error: '处理人必须是启用的服务台专员' });
    const before = one('SELECT * FROM tickets WHERE id = ?', id);
    if (!before) return send(res, 404, { error: '工单不存在' });
    const now = new Date().toISOString();
    run('UPDATE tickets SET assignee = ?, updated_at = ? WHERE id = ?', assignee, now, id);
    const detail = `处理人由「${before.assignee || '待分派'}」改为「${assignee}」`;
    run('INSERT INTO ticket_logs (ticket_id,action,operator,note,created_by,created_at) VALUES (?,?,?,?,?,?)',
      id, '手动分派', user.display_name, detail, user.id, now);
    logOp(user, '工单中心', '手动分派工单', { targetType: '工单', targetId: id, targetLabel: before.ticket_no, detail });
    return send(res, 200, { ticket: formatTicket(one('SELECT * FROM tickets WHERE id = ?', id)) });
  }

  m = path.match(/^\/api\/tickets\/(\d+)\/logs$/);
  if (method === 'POST' && m) {
    if (user.role === '员工') {
      const target = one('SELECT * FROM tickets WHERE id = ?', Number(m[1]));
      if (!target || !ownsTicket(user, target)) return send(res, 403, { error: '只能操作自己提出的工单' });
    }
    const b = await readBody(req);
    const info = run('INSERT INTO ticket_logs (ticket_id,action,operator,note,created_by,created_at) VALUES (?,?,?,?,?,?)',
      Number(m[1]), b.action || '操作', b.operator || user.display_name, b.note || '', user.id, new Date().toISOString());
    return send(res, 201, { id: Number(info.lastInsertRowid) });
  }

  if (method === 'POST' && path === '/api/kb') {
    const b = await readBody(req);
    if (!b.title || !b.content) return send(res, 400, { error: '标题与正文必填' });
    const now = new Date().toISOString();
    const info = run('INSERT INTO kb_articles (title,category,content,tags,views,helpful_count,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      b.title, b.category || '终端硬件', b.content, b.tags || '', 0, 0, user.id, now, now);
    logOp(user, '知识库', '新增文章', { targetType: '文章', targetId: info.lastInsertRowid, targetLabel: b.title, detail: `分类：${b.category || '终端硬件'}` });
    return send(res, 201, { id: Number(info.lastInsertRowid) });
  }
  m = path.match(/^\/api\/kb\/(\d+)$/);
  if (method === 'PATCH' && m) {
    const b = await readBody(req);
    if (typeof b.views === 'number') {
      run('UPDATE kb_articles SET views = ? WHERE id = ?', b.views, Number(m[1]));
      const art = one('SELECT title FROM kb_articles WHERE id = ?', Number(m[1]));
      logOp(user, '知识库', '浏览文章', { targetType: '文章', targetId: m[1], targetLabel: art ? art.title : '', detail: '浏览知识库文章' });
    }
    return send(res, 200, { ok: true });
  }

  if (method === 'POST' && path === '/api/problems') {
    const b = await readBody(req);
    if (!b.title) return send(res, 400, { error: '标题必填' });
    const now = new Date().toISOString();
    const info = run('INSERT INTO problems (title,description,root_cause,solution,status,assignee,related_ticket_count,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      b.title, b.description || '', b.root_cause || '', b.solution || '', b.status || '分析中', b.assignee || '', 0, user.id, now, now);
    logOp(user, '问题管理', '登记问题', { targetType: '问题', targetId: info.lastInsertRowid, targetLabel: b.title, detail: b.assignee ? `登记问题，指定处理人「${b.assignee}」` : undefined });
    return send(res, 201, { id: Number(info.lastInsertRowid) });
  }

  m = path.match(/^\/api\/problems\/(\d+)$/);
  if (method === 'PATCH' && m) {
    const id = Number(m[1]);
    const cur = one('SELECT * FROM problems WHERE id = ?', id);
    if (!cur) return send(res, 404, { error: '问题不存在' });
    const b = await readBody(req);
    const sets = [], vals = [];
    const changes = [];
    if (b.status !== undefined && b.status !== cur.status) {
      sets.push('status = ?'); vals.push(b.status);
      changes.push(`状态由「${cur.status}」改为「${b.status}」`);
    }
    if (b.assignee !== undefined && b.assignee !== (cur.assignee || '')) {
      sets.push('assignee = ?'); vals.push(b.assignee);
      changes.push(`处理人由「${cur.assignee || '待分派'}」改为「${b.assignee || '待分派'}」`);
    }
    if (sets.length) {
      sets.push('updated_at = ?'); vals.push(new Date().toISOString(), id);
      run('UPDATE problems SET ' + sets.join(',') + ' WHERE id = ?', ...vals);
      logOp(user, '问题管理', changes.length > 1 ? '更新问题' : (sets[0].startsWith('status') ? '修改问题状态' : '变更处理人'), {
        targetType: '问题', targetId: id, targetLabel: cur.title, detail: changes.join('；')
      });
    }
    return send(res, 200, { problem: one('SELECT * FROM problems WHERE id = ?', id) });
  }

  if (method === 'POST' && path === '/api/changes') {
    const b = await readBody(req);
    if (!b.title) return send(res, 400, { error: '标题必填' });
    const now = new Date().toISOString();
    const info = run('INSERT INTO changes (title,reason,impact,plan,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      b.title, b.reason || '', b.impact || '', b.plan || '', b.status || '待审批', user.id, now, now);
    logOp(user, '变更管理', '发起变更', { targetType: '变更', targetId: info.lastInsertRowid, targetLabel: b.title });
    return send(res, 201, { id: Number(info.lastInsertRowid) });
  }

  return send(res, 404, { error: '接口不存在' });
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD',
      'Access-Control-Max-Age': '86400'
    });
    return res.end();
  }
  let url;
  try { url = new URL(req.url, 'http://127.0.0.1:' + PORT); }
  catch { return send(res, 400, { error: '请求地址无效' }); }
  route(req, res, url).catch(err => send(res, 500, { error: err.message || '服务器内部错误' }));
});

server.listen(PORT, HOST, () => {
  console.log(`[IT服务台后端] http://${HOST}:${PORT}/api`);
  console.log('演示账号：admin/Admin@123  agent/Agent@123  engineer/Eng@123  staff/Staff@123');
});

function shutdown() { server.close(() => { try { db.close(); } catch {} process.exit(0); }); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
