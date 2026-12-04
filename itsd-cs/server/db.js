/* IT 服务台 C/S 版 · 数据层（Node 内置 SQLite，零第三方依赖） */
'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const VIEWS = [
  { key:'dashboard', label:'服务概览', group:'工作台' },
  { key:'catalog', label:'服务目录', group:'工作台' },
  { key:'tickets', label:'工单中心', group:'工作台' },
  { key:'dispatch', label:'工单分派', group:'工作台' },
  { key:'sla', label:'SLA 监控', group:'服务管理' },
  { key:'problems', label:'问题管理', group:'服务管理' },
  { key:'changes', label:'变更管理', group:'服务管理' },
  { key:'kb', label:'知识库', group:'服务管理' },
  { key:'feedback', label:'满意度与投诉', group:'质量度量' },
  { key:'kpi', label:'KPI 看板', group:'质量度量' },
  { key:'kpi-global', label:'全局KPI看板', group:'质量度量' },
  { key:'oplog', label:'操作日志', group:'质量度量' },
  { key:'settings', label:'个人设置', group:'系统管理' },
  { key:'users', label:'用户管理', group:'系统管理' },
  { key:'permissions', label:'权限管理', group:'系统管理' },
  { key:'data', label:'数据管理', group:'系统管理' }
];
const ALL_VIEWS = VIEWS.map(v => v.key);
const DEFAULT_PERMISSIONS = {
  '员工': ['dashboard','catalog','tickets','kb','feedback','settings'],
  '服务台专员': ['dashboard','catalog','tickets','sla','problems','changes','kb','feedback','kpi','settings'],
  '二线工程师': ['dashboard','catalog','tickets','sla','problems','changes','kb','kpi','kpi-global','settings'],
  '服务经理': ALL_VIEWS
};
const ROLES = Object.keys(DEFAULT_PERMISSIONS);

const DB_PATH = process.env.ITSD_DB || path.join(__dirname, 'data', 'itsd.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(plain, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(plain, stored) {
  try {
    const [salt, hash] = String(stored).split(':');
    const calc = crypto.scryptSync(plain, salt, 64);
    const want = Buffer.from(hash, 'hex');
    return calc.length === want.length && crypto.timingSafeEqual(calc, want);
  } catch { return false; }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT '—',
  role TEXT NOT NULL DEFAULT '员工',
  phone TEXT,
  email TEXT,
  status TEXT NOT NULL DEFAULT '启用',
  created_at TEXT,
  password_changed_at TEXT
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL,
  view_key TEXT NOT NULL,
  allowed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (role, view_key)
);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_no TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT,
  service_type TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'P3',
  requester_name TEXT,
  requester_dept TEXT,
  assignee TEXT,
  handler_level TEXT DEFAULT '一线',
  status TEXT NOT NULL DEFAULT '待受理',
  source TEXT DEFAULT '服务门户',
  created_at TEXT NOT NULL,
  first_response_at TEXT,
  resolved_at TEXT,
  closed_at TEXT,
  response_due_at TEXT,
  resolve_due_at TEXT,
  response_met INTEGER,
  sla_met INTEGER,
  first_contact_resolved INTEGER DEFAULT 0,
  reopened INTEGER DEFAULT 0,
  satisfaction_score INTEGER,
  evaluated_at TEXT,
  has_complaint INTEGER DEFAULT 0,
  images TEXT,
  created_by INTEGER,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ticket_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  operator TEXT,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kb_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  tags TEXT,
  views INTEGER DEFAULT 0,
  helpful_count INTEGER DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS problems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  root_cause TEXT,
  solution TEXT,
  status TEXT DEFAULT '分析中',
  assignee TEXT,
  related_ticket_count INTEGER DEFAULT 0,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  reason TEXT,
  impact TEXT,
  plan TEXT,
  status TEXT DEFAULT '待审批',
  created_by INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS operation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  username TEXT,
  display_name TEXT,
  role TEXT,
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  target_label TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_created ON tickets(created_at);
CREATE INDEX IF NOT EXISTS idx_logs_ticket ON ticket_logs(ticket_id);
CREATE INDEX IF NOT EXISTS idx_oplog_created ON operation_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_oplog_user ON operation_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_oplog_module ON operation_logs(module);
`;

function seed() {
  const now = new Date().toISOString();
  const users = [
    ['admin', 'Admin@123', '王经理', '服务管理部', '服务经理'],
    ['agent', 'Agent@123', '李婷', 'IT服务台', '服务台专员'],
    ['engineer', 'Eng@123', '陈工', 'IT运维部', '二线工程师'],
    ['staff', 'Staff@123', '张敏', '财务部', '员工']
  ];
  const u = db.prepare('INSERT INTO users (username,password_hash,display_name,department,role) VALUES (?,?,?,?,?)');
  for (const row of users) u.run(row[0], hashPassword(row[1]), row[2], row[3], row[4]);

  const tickets = [
    ['TK-20261203-001','核心业务系统无法登录','财务部多名员工反馈业务系统登录页报错 500，影响报销流程。','软件系统','P1','张敏','财务部','李婷','一线','已关闭','服务门户','2026-12-03T09:05:00+08:00','2026-12-03T09:12:00+08:00','2026-12-03T10:30:00+08:00','2026-12-03T11:00:00+08:00','2026-12-03T09:20:00+08:00','2026-12-03T13:05:00+08:00',1,1,1,0,5,'2026-12-03T11:05:00+08:00',0],
    ['TK-20261203-002','会议室投影仪无信号','3 楼会议室投影仪连接笔记本后无画面，已更换 HDMI 线仍无效。','会议与协作','P2','王强','市场部','李婷','一线','处理中','服务门户','2026-12-03T10:20:00+08:00','2026-12-03T10:45:00+08:00',null,null,'2026-12-03T10:50:00+08:00','2026-12-03T18:20:00+08:00',1,null,0,0,null,null,0],
    ['TK-20261203-003','邮箱收不到外部邮件','研发部反馈部分外部邮件被网关拦截，需检查反垃圾策略。','软件系统','P3','刘洋','研发部','陈工','二线','已解决','服务门户','2026-12-03T11:30:00+08:00','2026-12-03T12:10:00+08:00','2026-12-03T15:40:00+08:00',null,'2026-12-03T13:30:00+08:00','2026-12-04T11:30:00+08:00',1,1,0,0,4,'2026-12-03T16:00:00+08:00',0],
    ['TK-20261203-004','申请开通设计软件账号权限','新员工需开通设计软件授权，用于产品海报制作。','账号与权限','P4','赵敏','人事部','李婷','一线','待受理','服务门户','2026-12-03T14:00:00+08:00',null,null,null,'2026-12-03T18:00:00+08:00','2026-12-06T14:00:00+08:00',null,null,0,0,null,null,0],
    ['TK-20261203-005','笔记本频繁蓝屏','设计部笔记本近两日出现 3 次蓝屏，已收集 dump 文件待分析。','终端硬件','P3','孙浩','设计部','陈工','二线','已关闭','服务门户','2026-12-02T09:00:00+08:00','2026-12-02T09:40:00+08:00','2026-12-03T10:00:00+08:00','2026-12-03T10:30:00+08:00','2026-12-02T11:00:00+08:00','2026-12-04T09:00:00+08:00',1,1,0,0,5,'2026-12-03T10:35:00+08:00',0],
    ['TK-20261203-006','打印机卡纸无法恢复','行政部打印机反复卡纸，现场清理后恢复。','终端硬件','P4','周琳','行政部','李婷','一线','已关闭','服务门户','2026-12-03T08:30:00+08:00','2026-12-03T09:00:00+08:00','2026-12-03T09:25:00+08:00','2026-12-03T09:40:00+08:00','2026-12-03T12:30:00+08:00','2026-12-06T08:30:00+08:00',1,1,1,0,5,'2026-12-03T09:45:00+08:00',0]
  ];
  const ti = db.prepare(`INSERT INTO tickets (ticket_no,title,description,service_type,priority,requester_name,requester_dept,assignee,handler_level,status,source,created_at,first_response_at,resolved_at,closed_at,response_due_at,resolve_due_at,response_met,sla_met,first_contact_resolved,reopened,satisfaction_score,evaluated_at,has_complaint,created_by,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const t of tickets) ti.run(...t, 1, now);

  const kb = [
    ['VPN 连接失败排查指引','网络接入','1. 确认账号未过期且已开通 VPN 权限；2. 检查客户端版本是否为最新；3. 尝试切换网络后重连；4. 若仍失败，提交工单并附错误截图与客户端日志。','VPN,网络,远程办公',128,24],
    ['邮箱客户端配置与常见故障','软件系统','收不到邮件先查垃圾箱与规则设置；发信失败检查 SMTP 端口 587 与账号授权码。统一建议使用网页版邮箱，客户端仅作备用。','邮箱,SMTP,客户端',96,18],
    ['会议室音视频设备使用指南','会议与协作','进入会议室后使用无线投屏或 HDMI 有线连接；投屏码显示在屏幕右上角。会议结束后请关闭设备电源并将遥控器放回原位。','会议室,投屏,设备',75,12],
    ['账号权限申请流程说明','账号与权限','通过服务门户提交权限申请，注明系统名称、权限范围与业务理由。服务台受理后 1 个工作日内开通，涉及审批流的按审批时限执行。','账号,权限,流程',143,31]
  ];
  const ki = db.prepare('INSERT INTO kb_articles (title,category,content,tags,views,helpful_count,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
  for (const a of kb) ki.run(...a, 1, now, now);

  const pr = [
    ['业务系统登录页间歇性 500 错误','12 月 3 日上午财务部多人反馈登录报错，集中发生在 09:00-09:30。','应用服务器连接池配置过小，早高峰并发请求耗尽连接。','连接池上限由 50 调整至 120，并增加连接数监控告警。','已解决','陈工',1],
    ['邮件网关误拦截外部邮件','部分带附件的外部邮件被判定为垃圾邮件，影响商务沟通。','反垃圾规则阈值设置过严，附件类型白名单未覆盖常用格式。','调整评分阈值并补充附件白名单，纳入变更流程实施。','改进中','李婷',1]
  ];
  const pi = db.prepare('INSERT INTO problems (title,description,root_cause,solution,status,assignee,related_ticket_count,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (const p of pr) pi.run(...p, 1, now, now);

  db.prepare('INSERT INTO changes (title,reason,impact,plan,status,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(
    '邮件网关反垃圾规则阈值调整','解决外部邮件被误拦截问题（关联问题记录 PRB-002）。','影响全公司收信，调整后需观察 3 天误判率。','12 月 4 日 20:00 窗口期执行，先备份配置，调整后进行内外网发信测试，异常则回滚。','待审批',1,now,now);

  const logs = [
    [1,'工单创建','张敏','用户通过服务门户提交','2026-12-03T09:05:00+08:00'],
    [1,'首次响应','李婷','已确认受理并联系用户','2026-12-03T09:12:00+08:00'],
    [1,'解决并关闭','李婷','重启应用服务后恢复，用户确认','2026-12-03T10:30:00+08:00'],
    [2,'首次响应','李婷','已确认受理，安排现场排查','2026-12-03T10:45:00+08:00'],
    [3,'升级二线','李婷','需检查邮件网关策略，转二线处理','2026-12-03T12:15:00+08:00'],
    [5,'重开','陈工','用户反馈蓝屏再现，继续分析 dump 文件','2026-12-02T16:20:00+08:00']
  ];
  const li = db.prepare('INSERT INTO ticket_logs (ticket_id,action,operator,note,created_by,created_at) VALUES (?,?,?,?,?,?)');
  for (const l of logs) li.run(l[0],l[1],l[2],l[3],1,l[4]);

}

function seedOperationLogs() {
  const oplogs = [
    [1,'admin','王经理','服务经理','认证','登录',null,null,null,'账号 admin 登录成功','2026-12-03T09:00:00+08:00'],
    [1,'admin','王经理','服务经理','工单中心','新建工单','工单','1','TK-20261203-001','核心业务系统无法登录','2026-12-03T09:05:00+08:00'],
    [2,'agent','李婷','服务台专员','工单中心','修改工单状态','工单','2','TK-20261203-002','状态由「待受理」改为「处理中」','2026-12-03T10:45:00+08:00'],
    [1,'admin','王经理','服务经理','知识库','浏览文章','文章','1','VPN 连接失败排查指引','浏览知识库文章','2026-12-03T11:20:00+08:00'],
    [4,'staff','张敏','员工','工单中心','提交服务评价','工单','3','TK-20261203-003','提交 4 分评价','2026-12-03T16:00:00+08:00'],
    [1,'admin','王经理','服务经理','个人设置','切换角色',null,null,null,'角色由「服务经理」改为「服务台专员」','2026-12-03T17:30:00+08:00']
  ];
  const oi = db.prepare('INSERT INTO operation_logs (user_id,username,display_name,role,module,action,target_type,target_id,target_label,detail,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  for (const l of oplogs) oi.run(...l);
}

function seedPermissions() {
  // 平滑补种：新增权限项写入默认值；已保存的配置（含 allowed=0）保持不变
  const ins = db.prepare('INSERT OR IGNORE INTO role_permissions (role,view_key,allowed) VALUES (?,?,?)');
  for (const role of ROLES) {
    for (const key of ALL_VIEWS) ins.run(role, key, DEFAULT_PERMISSIONS[role].includes(key) ? 1 : 0);
  }
}

function init() {
  db.exec(SCHEMA);
  // 平滑升级：已有数据库补建工单图片列
  const tcols = db.prepare('PRAGMA table_info(tickets)').all().map(c => c.name);
  if (!tcols.includes('images')) db.exec('ALTER TABLE tickets ADD COLUMN images TEXT');
  // 平滑升级：已有数据库补建 assignee 列并回填样例处理人
  const cols = db.prepare('PRAGMA table_info(problems)').all().map(c => c.name);
  if (!cols.includes('assignee')) {
    db.exec('ALTER TABLE problems ADD COLUMN assignee TEXT');
    db.exec("UPDATE problems SET assignee = CASE WHEN status = '已解决' THEN '陈工' ELSE '李婷' END");
  }
  // 平滑升级：用户表补充联系方式、状态与密码变更时间
  const ucols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  const addCol = (name, def) => { if (!ucols.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`); };
  addCol('phone', 'TEXT');
  addCol('email', 'TEXT');
  addCol('status', "TEXT NOT NULL DEFAULT '启用'");
  addCol('created_at', 'TEXT');
  addCol('password_changed_at', 'TEXT');
  db.exec("UPDATE users SET status = '启用' WHERE status IS NULL OR status = ''");
  db.exec('UPDATE users SET created_at = ? WHERE created_at IS NULL', new Date().toISOString());
  const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (n === 0) seed();
  if (!db.prepare('SELECT COUNT(*) AS n FROM operation_logs').get().n) seedOperationLogs();
  seedPermissions();
  return db;
}

/* ---------- 数据管理：初始化 / 清零 ----------
 * 初始化：清空全部表后重建出厂演示数据（用户、权限、工单、知识库、问题、变更、日志）
 * 清零：仅清空业务数据与上传图片，保留用户账号与权限配置
 */
const UPLOAD_DIR = path.join(__dirname, 'data', 'uploads');
function clearUploads() {
  let n = 0;
  try {
    if (!fs.existsSync(UPLOAD_DIR)) return 0;
    for (const name of fs.readdirSync(UPLOAD_DIR)) {
      const p = path.join(UPLOAD_DIR, name);
      if (fs.statSync(p).isFile()) { fs.unlinkSync(p); n++; }
    }
  } catch (e) { console.error('[数据管理] 清理上传图片失败:', e.message); }
  return n;
}
function resetSequences(tables) {
  for (const t of tables) {
    try { db.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(t); } catch { /* 无自列表时忽略 */ }
  }
}
function resetToSeed() {
  const tables = ['ticket_logs','tickets','kb_articles','problems','changes','operation_logs','role_permissions','users'];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of tables) db.exec(`DELETE FROM ${t}`);
    resetSequences(tables);
    seed();
    seedOperationLogs();
    seedPermissions();
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { images: clearUploads() };
}
function clearBusinessData() {
  const tables = ['ticket_logs','tickets','kb_articles','problems','changes','operation_logs'];
  const counts = {};
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of tables) {
      counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
      db.exec(`DELETE FROM ${t}`);
    }
    resetSequences(tables);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { counts, images: clearUploads() };
}

/* ---------- 数据管理：备份 / 导出 / 导入 ---------- */
const BACKUP_DIR = path.join(path.dirname(DB_PATH), 'backups');
const BACKUP_TABLES = ['ticket_logs','tickets','kb_articles','problems','changes','operation_logs','role_permissions','users'];
const IMPORT_TABLES = ['users','role_permissions','tickets','ticket_logs','kb_articles','problems','changes','operation_logs'];

function stamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
/* VACUUM INTO 生成一致性快照，包含 WAL 中未落盘的最新数据 */
function createBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const filename = `itsd-${stamp()}-${crypto.randomBytes(3).toString('hex')}.db`;
  const file = path.join(BACKUP_DIR, filename);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return { file, filename, size: fs.statSync(file).size, created_at: new Date().toISOString() };
}
function listBackups() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) return [];
    return fs.readdirSync(BACKUP_DIR)
      .filter(n => /^itsd-.*\.db$/.test(n))
      .map(n => {
        const st = fs.statSync(path.join(BACKUP_DIR, n));
        return { filename: n, size: st.size, created_at: st.mtime.toISOString() };
      })
      .sort((a, b) => b.filename.localeCompare(a.filename));
  } catch { return []; }
}
/* 从备份文件恢复表数据：不替换正在使用的数据库文件，避免服务中断；图片文件不在数据库内，不做回滚 */
function importDatabase(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  if (buf.length < 512 || buf.subarray(0, 16).toString('binary') !== 'SQLite format 3\0')
    throw new Error('文件不是有效的 SQLite 数据库备份');
  if (buf.length > 100 * 1024 * 1024) throw new Error('备份文件超过 100 MB 限制');
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const tmp = path.join(BACKUP_DIR, `.import-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.db`);
  fs.writeFileSync(tmp, buf);
  let attached = false;
  try {
    db.prepare('ATTACH DATABASE ? AS incoming').run(tmp);
    attached = true;
    const check = db.prepare('PRAGMA incoming.integrity_check').all();
    if (!check.length || check[0].integrity_check !== 'ok') throw new Error('备份文件完整性校验失败');
    const names = db.prepare("SELECT name FROM incoming.sqlite_master WHERE type='table'").all().map(x => x.name);
    if (!BACKUP_TABLES.every(t => names.includes(t))) throw new Error('备份文件缺少必要的系统数据表，无法导入');
    const safetyBackup = createBackup();
    const counts = {};
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const t of BACKUP_TABLES) {
        const mainCols = db.prepare(`PRAGMA main.table_info(${t})`).all().map(c => c.name);
        const inCols = db.prepare(`PRAGMA incoming.table_info(${t})`).all().map(c => c.name);
        const cols = mainCols.filter(c => inCols.includes(c));
        if (!cols.length) continue;
        const q = cols.map(c => `"${c.replace(/"/g, '""')}"`).join(',');
        db.exec(`DELETE FROM main.${t}`);
        db.exec(`INSERT INTO main.${t} (${q}) SELECT ${q} FROM incoming.${t}`);
      }
      if (names.includes('sqlite_sequence')) {
        db.exec('DELETE FROM main.sqlite_sequence');
        const seqRows = db.prepare('SELECT name, seq FROM incoming.sqlite_sequence').all();
        const insSeq = db.prepare('INSERT INTO main.sqlite_sequence (name, seq) VALUES (?,?)');
        for (const r of seqRows) insSeq.run(r.name, r.seq);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    for (const t of IMPORT_TABLES) {
      try { counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; } catch { counts[t] = 0; }
    }
    return { safetyBackup, counts };
  } finally {
    if (attached) { try { db.exec('DETACH DATABASE incoming'); } catch { /* 忽略 */ } }
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
  }
}

module.exports = { db, init, hashPassword, verifyPassword, DB_PATH, UPLOAD_DIR, BACKUP_DIR,
  resetToSeed, clearBusinessData, createBackup, listBackups, importDatabase,
  VIEWS, ALL_VIEWS, DEFAULT_PERMISSIONS, ROLES };
