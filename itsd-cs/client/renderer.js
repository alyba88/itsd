/* IT服务台 · C/S 版桌面客户端
 * 架构：Electron 客户端 → 本地 REST 服务 → SQLite 数据库
 * 依据《IT桌面支持服务质量管理方案》与《IT桌面支持KPI方案》
 */
'use strict';

/* 支持独立域名根路径、/ui 本地预览与 nginx 子路径（如 /itsd/）三种部署方式 */
const APP_BASE = (function () {
  if (window.desktop) return '';
  const s = document.currentScript && document.currentScript.src;
  if (!s) return '';
  const p = new URL(s, location.href).pathname.replace(/\/[^/]*$/, '');
  return p === '/ui' ? '' : p;
})();
const API_BASE = (window.desktop && window.desktop.apiBase) || (location.origin + APP_BASE + '/api');
const TOKEN_KEY = 'itsd_cs_token';

async function api(path, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = localStorage.getItem(TOKEN_KEY);
  if (auth && token) headers.Authorization = 'Bearer ' + token;
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (e) {
    throw { kind: 'network', message: '无法连接服务，请确认服务已启动且地址可访问' };
  }
  let data = {};
  try { data = await res.json(); } catch (e) { /* 空响应 */ }
  if (!res.ok) {
    if (res.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      throw { kind: 'unauthenticated', message: data.error || '登录已失效' };
    }
    throw { message: data.error || ('请求失败（' + res.status + '）') };
  }
  return data;
}

let xlsxPromise = null;
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxPromise) {
    xlsxPromise = new Promise((resolve, reject) => {
      const src = API_BASE.replace(/\/api\/?$/, '') + '/vendor/xlsx.full.min.js';
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error('Excel 组件加载失败'));
      s.onerror = () => reject(new Error('无法加载 Excel 组件，请确认后端已启动'));
      document.head.appendChild(s);
    });
  }
  return xlsxPromise;
}

/* 服务级别时限基准（方案表 4-1） */
const SLA = {
  P1: { label:'重大', resp:15, resolve:4, desc:'核心系统或大面积用户不可用，严重阻碍业务' },
  P2: { label:'高',   resp:30, resolve:8, desc:'重要功能受损，影响较多用户或关键岗位' },
  P3: { label:'中',   resp:120, resolve:48, desc:'部分功能异常，影响个别用户，有临时替代方案' },
  P4: { label:'低',   resp:240, resolve:72, desc:'咨询、简单请求、无业务影响' }
};

/* 服务目录（六类服务） */
const CATALOG = [
  { name:'终端硬件', icon:'▣', desc:'电脑、打印机、投影等终端设备的故障报修与维护' },
  { name:'软件系统', icon:'▤', desc:'业务系统、办公软件的安装、配置与故障处理' },
  { name:'账号与权限', icon:'◇', desc:'账号开通、权限申请、密码重置与权限回收' },
  { name:'网络接入', icon:'◈', desc:'有线/无线网络、VPN 接入与网络故障排查' },
  { name:'会议与协作', icon:'◷', desc:'会议室设备、视频会议与协作工具支持' },
  { name:'信息安全', icon:'⬡', desc:'安全事件上报、病毒查杀与合规咨询' }
];

/* 九项 KPI 定义（方案表 2-1） */
const KPI_DEFS = [
  { key:'sla',      name:'SLA 达成率',      dim:'效率', target:0.95, dir:'>=', unit:'%',    desc:'SLA 内解决工单数 / 总工单数（红线指标）' },
  { key:'response', name:'首次响应及时率',  dim:'效率', target:0.95, dir:'>=', unit:'%',    desc:'时限内首次响应数 / 总工单数' },
  { key:'mttr',     name:'平均解决时长',    dim:'效率', target:null,  dir:'down',unit:'小时', desc:'解决时长之和 / 已解决工单数（持续下降）' },
  { key:'fcr',      name:'首次解决率',      dim:'效果', target:0.80, dir:'>=', unit:'%',    desc:'首次接触即解决的工单 / 总工单' },
  { key:'front',    name:'一线解决率',      dim:'效果', target:0.70, dir:'>=', unit:'%',    desc:'一线解决工单 / 总工单' },
  { key:'reopen',   name:'重开率',          dim:'效果', target:0.05, dir:'<=', unit:'%',    desc:'关闭后重新打开的工单 / 总工单' },
  { key:'csat',     name:'用户满意度',      dim:'体验', target:4.2,  dir:'>=', unit:'分',    desc:'满意度调查平均分（1–5 分）' },
  { key:'rate',     name:'工单评价参与率',  dim:'体验', target:0.60, dir:'>=', unit:'%',    desc:'参与评价工单 / 已关闭工单' },
  { key:'complaint',name:'投诉率',          dim:'体验', target:0.02, dir:'<=', unit:'%',    desc:'有效投诉数 / 总工单' }
];

const ROLES = ['员工','服务台专员','二线工程师','服务经理'];
const STATUSES = ['待受理','处理中','已解决','已关闭','已取消'];
const PROBLEM_STATUSES = ['分析中','改进中','已解决'];
const VIEW_TITLES = {
  dashboard:'服务概览', catalog:'服务目录', tickets:'工单中心', sla:'SLA 监控',
  problems:'问题管理', changes:'变更管理', kb:'知识库',
  feedback:'满意度与投诉', kpi:'KPI 看板', oplog:'操作日志',
  users:'用户管理', permissions:'权限管理', data:'数据管理', settings:'个人设置'
};

const state = { session:null, profile:null, tickets:[], logs:[], kb:[], problems:[], changes:[], operationLogs:[], users:[], permissions:null, assignees:[], serviceDeskNames:[], allowedViews:[], view:'dashboard', kpiScope:'personal', kpiAgent:'', feedbackAgent:'' };
let pendingTicketImages = [];

/* ---------------- 工具 ---------------- */
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = (v) => v ? new Date(v).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '—';
const hours = (a,b) => (new Date(b)-new Date(a))/3600000;
const pct = (n,d) => d ? (n/d) : null;
const fmtPct = (v) => v == null ? '—' : (v*100).toFixed(1)+'%';
const uid = () => Math.random().toString(36).slice(2,8).toUpperCase();
const MAX_TICKET_IMAGES = 5;
function ticketImages(t) {
  let v = t && t.images;
  if (Array.isArray(v)) return v.filter(x => typeof x === 'string' && x);
  if (typeof v !== 'string' || !v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a.filter(x => typeof x === 'string' && x) : []; }
  catch { return []; }
}
function imageSrc(u) { return /^https?:\/\//i.test(u) ? u : API_BASE.replace(/\/api$/, '') + u; }
function imageGallery(t) {
  const urls = ticketImages(t);
  if (!urls.length) return '';
  return `<div class="full"><div class="small muted" style="margin:10px 0 6px">问题图片（${urls.length} 张）</div><div class="img-gallery">
    ${urls.map(u => `<a href="${esc(imageSrc(u))}" target="_blank" rel="noopener"><img src="${esc(imageSrc(u))}" alt="问题图片" loading="lazy"></a>`).join('')}
  </div></div>`;
}

function toast(msg, kind='info') {
  const el = document.createElement('div');
  el.className = 'toast ' + (kind==='ok'?'ok':kind==='err'?'err':'');
  el.textContent = msg;
  $('#toastRoot').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}
function openModal(title, body, foot='', wide=false) {
  $('#modalRoot').innerHTML = `<div class="modal-mask"><div class="modal ${wide?'wide':''}">
    <div class="modal-head"><h3>${esc(title)}</h3><button class="modal-close" data-close>×</button></div>
    <div class="modal-body">${body}</div>${foot?`<div class="modal-foot">${foot}</div>`:''}</div></div>`;
  document.querySelectorAll('#modalRoot [data-close]').forEach(el => { el.onclick = closeModal; });
  $('.modal-mask').onclick = (e) => { if (e.target.classList.contains('modal-mask')) closeModal(); };
}
function closeModal() { $('#modalRoot').innerHTML = ''; }
function confirmDialog(text, onOk) {
  openModal('请确认', `<p>${esc(text)}</p>`, `<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" id="confirmOk">确定</button>`);
  $('#confirmOk').onclick = () => { closeModal(); onOk(); };
}
function errText(e) {
  if (e && e.kind === 'unauthenticated') return '登录已失效，请重新登录';
  if (e && e.kind === 'network') return '网络连接异常，请稍后重试';
  if (e && e.code === '42501') return '没有权限执行该操作';
  if (e && e.code === '23505') return '编号重复，请重试';
  return (e && e.message) || '操作失败，请稍后重试';
}
async function guard(fn) {
  try { return await fn(); } catch (e) { toast(errText(e), 'err'); return null; }
}
function slaState(t) {
  if (t.status === '已关闭' || t.status === '已解决' || t.status === '已取消') {
    if (t.sla_met === true || t.sla_met === 1) return { label:'达成', cls:'tag-green' };
    if (t.sla_met === false || t.sla_met === 0) return { label:'未达成', cls:'tag-red' };
    return { label:'已结束', cls:'tag-gray' };
  }
  if (!t.resolve_due_at) return { label:'待计时', cls:'tag-gray' };
  const remain = new Date(t.resolve_due_at) - Date.now();
  if (remain < 0) return { label:'已超时', cls:'tag-red' };
  if (remain < 3600000) return { label:'即将超时', cls:'tag-orange' };
  return { label:'时限内', cls:'tag-blue' };
}
function priorityTag(p) {
  const cls = {P1:'tag-red',P2:'tag-orange',P3:'tag-blue',P4:'tag-gray'}[p] || 'tag-gray';
  return `<span class="tag ${cls}">${esc(p)} ${SLA[p]?SLA[p].label:''}</span>`;
}
function statusTag(s) {
  const cls = {'待受理':'tag-orange','处理中':'tag-blue','已解决':'tag-green','已关闭':'tag-gray','已取消':'tag-gray'}[s] || 'tag-gray';
  return `<span class="tag ${cls}">${esc(s)}</span>`;
}
function statusEditor(t) {
  if (!canOperate()) return statusTag(t.status);
  const cls = {'待受理':'tag-orange','处理中':'tag-blue','已解决':'tag-green','已关闭':'tag-gray','已取消':'tag-gray'}[t.status] || 'tag-gray';
  return `<select class="tag status-select ${cls}" data-status-id="${t.id}" aria-label="修改工单状态" title="点击修改状态">
    ${STATUSES.map(s=>`<option value="${esc(s)}"${s===t.status?' selected':''}>${esc(s)}</option>`).join('')}
  </select>`;
}
function canOperate() { return state.profile && state.profile.role !== '员工'; }
function canDispatch() { return !!state.profile && state.allowedViews.includes('dispatch'); }
function isEmployee() { return !!state.profile && state.profile.role === '员工'; }
function isOwnTicket(t) {
  if (!t || !state.profile) return false;
  if (state.profile.id != null && t.created_by === state.profile.id) return true;
  return !!state.profile.display_name && t.requester_name === state.profile.display_name;
}
function visibleTickets() { return isEmployee() ? state.tickets.filter(isOwnTicket) : state.tickets; }
function canRateTicket(t) { return !!t && ['已解决','已关闭'].includes(t.status); }
function canComplainTicket(t) { return !!t && t.status !== '已取消'; }
function isComplained(t) { return !!t && (t.has_complaint === true || t.has_complaint === 1); }
function feedbackCell(t) {
  if (!isEmployee()) return '<span class="small muted">—</span>';
  if (t.satisfaction_score != null) return `<span class="tag tag-green">${Number(t.satisfaction_score)}★</span>`;
  if (canRateTicket(t)) return `<button class="btn btn-outline btn-sm" data-action="rate" data-id="${t.id}">提交满意度</button>`;
  return '<span class="small muted">解决后可提交</span>';
}
function feedbackModal(t, mode) {
  const rating = mode === 'rate';
  openModal(`${t.ticket_no} · ${rating ? '满意度提交' : '投诉登记'}`, `
    <div class="notice">${esc(t.title)} ｜ 当前状态 ${statusTag(t.status)}</div>
    <div class="form-grid">
      <div class="full"><div class="form-label">${rating ? '服务满意度（1–5 分）' : '投诉说明 <span class="req">*</span>'}</div>
        ${rating ? `<div class="stars" id="fbStars">${[1,2,3,4,5].map(n=>`<span class="star" data-star="${n}">★</span>`).join('')}</div>`
                 : '<textarea class="input" id="fbNote" placeholder="请说明投诉原因，便于 24 小时内响应"></textarea>'}
      </div>
      ${rating ? '<div class="full"><div class="form-label">补充意见（可选）</div><textarea class="input" id="fbNote" placeholder="对处理过程的建议"></textarea></div>' : ''}
    </div>`, `<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" id="fbSubmit">${rating ? '提交满意度' : '提交投诉'}</button>`);
  let star = 0;
  document.querySelectorAll('#fbStars .star').forEach(el => {
    el.onclick = () => { star = +el.dataset.star; document.querySelectorAll('#fbStars .star').forEach(x => x.classList.toggle('on', +x.dataset.star <= star)); };
  });
  $('#fbSubmit').onclick = async () => {
    const note = $('#fbNote') ? $('#fbNote').value.trim() : '';
    if (rating && !star) { toast('请先选择评分', 'err'); return; }
    if (!rating && !note) { toast('请填写投诉说明', 'err'); return; }
    const ok = rating
      ? await updateTicket(t.id, { satisfaction_score:star, evaluated_at:new Date().toISOString() }, '用户评价', `${star} 分${note ? ' · ' + note : ''}`)
      : await updateTicket(t.id, { has_complaint:true }, '投诉登记', note || '用户标记为有效投诉，24 小时内响应');
    if (ok) { closeModal(); toast(rating ? '满意度已提交' : '投诉已登记，我们将在 24 小时内响应', 'ok'); }
  };
}
function bindFeedbackActions(root) {
  (root || document).querySelectorAll('[data-action="rate"]').forEach(el => el.onclick = () => {
    const t = state.tickets.find(x => x.id === +el.dataset.id);
    if (t && canRateTicket(t)) feedbackModal(t, 'rate'); else toast('工单解决后才能评价', 'err');
  });
  (root || document).querySelectorAll('[data-action="complain"]').forEach(el => el.onclick = () => {
    const t = state.tickets.find(x => x.id === +el.dataset.id);
    if (t && canComplainTicket(t)) feedbackModal(t, 'complain'); else toast('该工单已取消，无法投诉', 'err');
  });
}

/* ---------------- 认证 ---------------- */
async function doLogin() {
  const username = $('#loginUser').value.trim();
  const password = $('#loginPass').value;
  if (!username || !password) { $('#loginError').textContent = '请输入账号和密码'; return; }
  $('#loginError').textContent = '';
  $('#loginBtn').disabled = true;
  try {
    const data = await api('/auth/login', { method:'POST', body:{username,password}, auth:false });
    localStorage.setItem(TOKEN_KEY, data.token);
    await enterApp(data.user);
  } catch (e) {
    $('#loginError').textContent = errText(e);
  } finally {
    $('#loginBtn').disabled = false;
  }
}

async function doLogout() {
  localStorage.removeItem(TOKEN_KEY);
  state.session = null; state.profile = null;
  $('#appView').classList.add('hidden');
  $('#loginView').classList.remove('hidden');
  $('#loginPass').value = '';
}

async function enterApp(user) {
  try {
    let profile = user;
    if (!profile) profile = (await api('/auth/me')).user;
    state.profile = profile;
    state.session = profile;
    $('#loginView').classList.add('hidden');
    $('#appView').classList.remove('hidden');
    $('#userName').textContent = profile.display_name || profile.name || '用户';
    $('#roleChip').textContent = (profile.role || '员工') + '视角';
    await refreshData();
    applyMenuPermissions();
    renderPage();
  } catch (e) {
    $('#loginError').textContent = errText(e);
  }
}

async function restoreAuth() {
  if (!localStorage.getItem(TOKEN_KEY)) return;
  const me = await guard(() => api('/auth/me'));
  if (me && me.user) await enterApp(me.user);
}

/* ---------------- 数据层 ---------------- */
async function refreshData() {
  await guard(async () => {
    const b = await api('/bootstrap');
    state.tickets = b.tickets || [];
    state.logs = b.logs || [];
    state.kb = b.kb || [];
    state.problems = b.problems || [];
    state.changes = b.changes || [];
    state.operationLogs = b.operationLogs || [];
    state.users = b.users || [];
    state.permissions = b.permissions || null;
    state.assignees = b.assignees || [];
    state.serviceDeskNames = b.serviceDeskNames || [];
    state.allowedViews = b.allowedViews || [];
    if (b.user) state.profile = b.user;
  });
}
/* 按角色权限过滤侧边栏菜单；无权限时回退到服务概览 */
function applyMenuPermissions() {
  const allowed = new Set(state.allowedViews.length ? state.allowedViews : ['dashboard','settings']);
  document.querySelectorAll('.nav-item').forEach(b => {
    const ok = allowed.has(b.dataset.view);
    b.style.display = ok ? '' : 'none';
  });
  if (!allowed.has(state.view)) navigate('dashboard');
}
async function insertLog(ticketId, action, note) {
  const name = (state.profile && state.profile.display_name) || '用户';
  await api('/tickets/' + ticketId + '/logs', { method:'POST', body:{ action, operator:name, note } });
}
async function updateTicket(id, patch, logAction, logNote) {
  const res = await guard(() => api('/tickets/' + id, { method:'PATCH', body:patch }));
  if (!res || !res.ticket) { toast('工单不存在或无权修改', 'err'); return false; }
  if (logAction) await guard(() => insertLog(id, logAction, logNote));
  await refreshData(); renderPage();
  return true;
}

/* ---------------- KPI 计算 ---------------- */
function computeKPI(input, personal) {
  const t = input || state.tickets, total = t.length;
  const closed = t.filter(x => x.status === '已关闭');
  const ended = t.filter(x => x.status === '已关闭' || x.status === '已解决');
  const resolved = t.filter(x => x.resolved_at);
  const rated = t.filter(x => x.satisfaction_score != null);
  // 个人视角沿用满意度专员表的「已结束」口径，全局仍用「已关闭」口径
  const rateBase = personal ? ended : closed;
  const rateRated = personal ? rated.filter(x => x.status === '已关闭' || x.status === '已解决') : rated;
  return {
    sla: pct(t.filter(x => x.sla_met === true || x.sla_met === 1).length, total),
    response: pct(t.filter(x => x.response_met === true || x.response_met === 1).length, total),
    mttr: resolved.length ? resolved.reduce((s,x) => s + hours(x.created_at,x.resolved_at), 0)/resolved.length : null,
    fcr: pct(t.filter(x => x.first_contact_resolved).length, total),
    front: pct(t.filter(x => x.handler_level === '一线').length, total),
    reopen: pct(t.filter(x => x.reopened).length, total),
    csat: rated.length ? rated.reduce((s,x) => s + x.satisfaction_score, 0)/rated.length : null,
    rate: pct(rateRated.length, rateBase.length),
    complaint: pct(t.filter(x => x.has_complaint).length, total),
    total, closed:closed.length, pending:t.filter(x => x.status === '待受理').length,
    doing:t.filter(x => x.status === '处理中').length,
    overdue:t.filter(x => slaState(x).label === '已超时').length
  };
}
/* 个人 KPI 仅统计当前用户作为处理人的工单 */
function personalTickets() {
  const name = state.profile && state.profile.display_name;
  if (!name) return [];
  return state.tickets.filter(t => t.assignee === name);
}
/* 指定服务专员作为处理人的工单（管理员按专员查看个人 KPI 用） */
function agentTickets(name) {
  if (!name) return [];
  return state.tickets.filter(t => t.assignee === name);
}
/* 服务台专员姓名清单：优先用户档案，缺省时从工单处理人兜底 */
function kpiAgentNames() {
  const fromUsers = (state.serviceDeskNames && state.serviceDeskNames.length)
    ? state.serviceDeskNames.slice()
    : [];
  const fromTickets = [...new Set(state.tickets.map(t=>t.assignee).filter(Boolean))];
  return [...new Set([...fromUsers, ...fromTickets])];
}
function canViewGlobalKPI() { return !!state.profile && state.allowedViews.includes('kpi-global'); }
function kpiHit(def, val) {
  if (val == null || def.target == null) return null;
  return def.dir === '>=' ? val >= def.target : val <= def.target;
}
function kpiText(def, val) {
  if (val == null) return '—';
  return def.unit === '%' ? fmtPct(val) : val.toFixed(2) + ' ' + def.unit;
}

/* ---------------- 路由 ---------------- */
function navigate(view) {
  state.view = view;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $('#pageTitle').textContent = VIEW_TITLES[view] || '服务概览';
  $('#menuToggle') && document.querySelector('.sidebar').classList.remove('open');
  renderPage();
}
function renderPage() {
  const c = $('#content');
  const map = {
    dashboard:renderDashboard, catalog:renderCatalog, tickets:renderTickets, sla:renderSLA,
    problems:renderProblems, changes:renderChanges, kb:renderKB,
    feedback:renderFeedback, kpi:renderKPI, oplog:renderOperationLogs,
    users:renderUsers, permissions:renderPermissions, data:renderData, settings:renderSettings
  };
  c.innerHTML = (map[state.view] || renderDashboard)();
  bindPage();
}

/* ---------------- 页面：工作台 ---------------- */
function dispatchEditor(t) {
  if (!canDispatch()) return esc(t.assignee || '待分派');
  const names = [...new Set([...(state.assignees || []), ...(t.assignee ? [t.assignee] : [])])];
  return `<select class="tag status-select ${t.assignee ? 'tag-blue' : 'tag-gray'}" data-dispatch-id="${t.id}" aria-label="手动分派工单" title="点击变更处理人">
    <option value=""${!t.assignee ? ' selected' : ''}>待分派</option>
    ${names.map(n => `<option value="${esc(n)}"${n === (t.assignee || '') ? ' selected' : ''}>${esc(n)}</option>`).join('')}
  </select>`;
}
function renderDashboard() {
  const k = computeKPI();
  const overdue = state.tickets.filter(t => slaState(t).label === '已超时' || slaState(t).label === '即将超时');
  const recent = state.tickets.slice(0,6);
  return `
  <div class="page-head"><div><h2>服务概览</h2><p>欢迎回来，${esc(state.profile?.display_name||'用户')} · 当前为 ${esc(state.profile?.role||'员工')} 视角</p></div>
    <button class="btn btn-primary" data-action="new-ticket">＋ 发起服务请求</button></div>
  ${!canOperate()?`<div class="notice">您当前为员工视角，可发起服务请求、查看进度与评价服务。切换为服务台/经理视角请前往「个人设置」。</div>`:''}
  <div class="grid grid-4">
    <div class="stat-card"><div class="stat-label">本月工单总数</div><div class="stat-value">${k.total}</div><div class="stat-sub">待受理 ${k.pending} · 处理中 ${k.doing}</div></div>
    <div class="stat-card ${kpiHit(KPI_DEFS[0],k.sla)===false?'stat-danger':'stat-ok'}"><div class="stat-label">SLA 达成率（红线）</div><div class="stat-value">${fmtPct(k.sla)}</div><div class="stat-sub">目标 ≥ 95%</div></div>
    <div class="stat-card ${k.overdue?'stat-warn':''}"><div class="stat-label">超时 / 预警工单</div><div class="stat-value">${k.overdue}</div><div class="stat-sub">需在 SLA 时限内处理</div></div>
    <div class="stat-card"><div class="stat-label">用户满意度</div><div class="stat-value">${k.csat==null?'—':k.csat.toFixed(2)}</div><div class="stat-sub">目标 ≥ 4.2 / 5</div></div>
  </div>
  <div class="grid grid-2" style="margin-top:16px">
    <div class="card"><div class="card-title">SLA 超时预警 <small>优先处理 P1 / P2</small></div>
      ${overdue.length?`<div class="table-wrap"><table><thead><tr><th>工单</th><th>级别</th><th>状态</th><th>SLA</th></tr></thead><tbody>
        ${overdue.slice(0,5).map(t=>`<tr><td class="row-link" data-action="detail" data-id="${t.id}">${esc(t.ticket_no)} ${esc(t.title)}</td><td>${priorityTag(t.priority)}</td><td>${statusTag(t.status)}</td><td><span class="tag ${slaState(t).cls}">${slaState(t).label}</span></td></tr>`).join('')}
      </tbody></table></div>`:`<div class="empty">当前无超时或预警工单</div>`}
    </div>
    <div class="card"><div class="card-title">最近工单 <small>点击标题看详情；经理可点处理人分派</small></div>
      <div class="table-wrap"><table><thead><tr><th>编号</th><th>标题</th><th>级别</th><th>状态</th><th>处理人</th></tr></thead><tbody>
      ${recent.map(t=>`<tr><td class="small">${esc(t.ticket_no)}</td><td class="row-link" data-action="detail" data-id="${t.id}">${esc(t.title)}</td><td>${priorityTag(t.priority)}</td><td>${statusTag(t.status)}</td><td>${dispatchEditor(t)}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">暂无工单</td></tr>'}
      </tbody></table></div>
    </div>
  </div>
  <div class="card"><div class="card-title">常用服务入口 <small>六类服务统一受理</small></div>
    <div class="grid grid-3">${CATALOG.map(c=>`<div class="catalog-card" data-action="new-ticket" data-type="${esc(c.name)}">
      <div class="catalog-icon">${c.icon}</div><h4>${esc(c.name)}</h4><p>${esc(c.desc)}</p></div>`).join('')}</div>
  </div>`;
}

/* ---------------- 页面：服务目录 ---------------- */
function renderCatalog() {
  return `<div class="page-head"><div><h2>服务目录</h2><p>所有服务请求通过统一入口受理，确保 100% 可追踪</p></div></div>
  <div class="notice">服务时间：P1 重大事件 7×24；P2–P4 为 5×8。首次响应与解决时限按事件分级执行。</div>
  <div class="grid grid-3">${CATALOG.map(c=>`<div class="catalog-card" data-action="new-ticket" data-type="${esc(c.name)}">
    <div class="catalog-icon">${c.icon}</div><h4>${esc(c.name)}</h4><p>${esc(c.desc)}</p>
    <div style="margin-top:14px"><span class="tag tag-blue">点击发起请求 →</span></div></div>`).join('')}</div>
  <div class="card" style="margin-top:16px"><div class="card-title">事件分级与服务级别时限</div>
    <div class="table-wrap"><table><thead><tr><th>级别</th><th>定义</th><th>首次响应</th><th>解决时限</th><th>服务时间</th></tr></thead><tbody>
    ${Object.entries(SLA).map(([p,v])=>`<tr><td>${priorityTag(p)}</td><td>${esc(v.desc)}</td><td>${v.resp} 分钟内</td><td>${v.resolve} 小时</td><td>${p==='P1'?'7×24':'5×8'}</td></tr>`).join('')}
    </tbody></table></div></div>`;
}

/* ---------------- 页面：工单中心 ---------------- */
function renderTickets() {
  const t = visibleTickets();
  return `<div class="page-head"><div><h2>工单中心</h2><p>共 ${t.length} 张工单 · 待受理 ${t.filter(x=>x.status==='待受理').length} · 处理中 ${t.filter(x=>x.status==='处理中').length}${isEmployee()?' · 仅显示我提交的工单':''}</p></div>
    <button class="btn btn-primary" data-action="new-ticket">＋ 新建工单</button></div>
  <div class="card"><div class="filters">
    <input class="input search" id="fSearch" placeholder="搜索编号 / 标题 / 诉求人">
    <select class="input" id="fStatus"><option value="">全部状态</option>${STATUSES.map(s=>`<option>${s}</option>`).join('')}</select>
    <select class="input" id="fPriority"><option value="">全部级别</option>${Object.keys(SLA).map(p=>`<option>${p}</option>`).join('')}</select>
    <select class="input" id="fType"><option value="">全部服务</option>${CATALOG.map(c=>`<option>${c.name}</option>`).join('')}</select>
  </div><div class="table-wrap"><table><thead><tr><th>工单编号</th><th>标题</th><th>服务类型</th><th>级别</th><th>状态</th><th>处理人</th><th>创建时间</th><th>SLA</th><th>操作</th><th>满意度提交</th></tr></thead>
  <tbody id="ticketRows"></tbody></table></div></div>`;
}
function filterTickets() {
  const q = ($('#fSearch')?.value||'').trim().toLowerCase();
  const st = $('#fStatus')?.value||'', pr = $('#fPriority')?.value||'', tp = $('#fType')?.value||'';
  return visibleTickets().filter(t => (!q || [t.ticket_no,t.title,t.requester_name].join(' ').toLowerCase().includes(q))
    && (!st||t.status===st) && (!pr||t.priority===pr) && (!tp||t.service_type===tp));
}
function renderTicketRows() {
  const body = $('#ticketRows'); if (!body) return;
  const rows = filterTickets();
  body.innerHTML = rows.map(t=>`<tr>
    <td class="small">${esc(t.ticket_no)}</td>
    <td class="row-link" data-action="detail" data-id="${t.id}">${esc(t.title)}</td>
    <td>${esc(t.service_type)}</td><td>${priorityTag(t.priority)}</td><td>${statusEditor(t)}</td>
    <td>${esc(t.assignee||'待分派')}</td><td class="small">${fmt(t.created_at)}</td>
    <td><span class="tag ${slaState(t).cls}">${slaState(t).label}</span></td>
    <td><button class="btn btn-ghost btn-sm" data-action="detail" data-id="${t.id}">详情</button></td>
    <td>${feedbackCell(t)}</td></tr>`).join('')
    || `<tr><td colspan="10" class="empty">没有符合条件的工单</td></tr>`;
  bindDetailLinks(body);
  bindStatusEditors(body);
  bindFeedbackActions(body);
}

/* ---------------- 页面：SLA 监控 ---------------- */
function renderSLA() {
  const warn = state.tickets.filter(t => ['已超时','即将超时'].includes(slaState(t).label));
  return `<div class="page-head"><div><h2>SLA 监控</h2><p>实时监控工单时限状态，临近超时自动提醒，超时自动升级</p></div></div>
  <div class="grid grid-4">${Object.entries(SLA).map(([p,v])=>{
    const list = state.tickets.filter(t=>t.priority===p);
    const met = list.filter(t=>t.sla_met===true || t.sla_met===1).length;
    return `<div class="stat-card"><div class="stat-label">${p} ${v.label}</div><div class="stat-value">${list.length}</div>
      <div class="stat-sub">响应 ${v.resp}分 · 解决 ${v.resolve}小时</div>
      <div style="margin-top:10px" class="bar ${list.length&&met/list.length>=.95?'ok':'warn'}"><i style="width:${list.length?met/list.length*100:0}%"></i></div>
      <div class="small muted" style="margin-top:4px">达成 ${met}/${list.length}</div></div>`;}).join('')}</div>
  <div class="card" style="margin-top:16px"><div class="card-title">超时与预警工单 <small>${warn.length} 张需关注</small></div>
    ${warn.length?`<div class="table-wrap"><table><thead><tr><th>工单</th><th>级别</th><th>状态</th><th>剩余时限</th><th>处理人</th><th>操作</th></tr></thead><tbody>
    ${warn.map(t=>{const m=Math.round((new Date(t.resolve_due_at)-Date.now())/60000);return `<tr>
      <td class="row-link" data-action="detail" data-id="${t.id}">${esc(t.ticket_no)} ${esc(t.title)}</td>
      <td>${priorityTag(t.priority)}</td><td>${statusTag(t.status)}</td>
      <td><span class="tag ${m<0?'tag-red':'tag-orange'}">${m<0?'超时 '+Math.abs(m)+' 分钟':'剩余 '+m+' 分钟'}</span></td>
      <td>${esc(t.assignee||'待分派')}</td>
      <td><button class="btn btn-outline btn-sm" data-action="detail" data-id="${t.id}">处理</button></td></tr>`;}).join('')}
    </tbody></table></div>`:`<div class="empty">当前无超时或预警工单</div>`}
  </div>
  <div class="card"><div class="card-title">时限计算规则</div>
    <div class="small muted">响应时限指服务台确认受理并首次联系用户的时间；解决时限指提供可用解决方案或临时规避方案的时间。P3 的 2 个工作日按 48 小时、P4 的 3 个工作日按 72 小时折算。时限调整须同步更新工单计时配置。</div></div>`;
}

/* ---------------- 页面：问题 / 变更 ---------------- */
function problemStatusEditor(p) {
  if (!canOperate()) return `<span class="tag ${p.status==='已解决'?'tag-green':'tag-orange'}">${esc(p.status)}</span>`;
  const cls = p.status==='已解决'?'tag-green':'tag-orange';
  return `<select class="tag status-select ${cls}" data-problem-status-id="${p.id}" aria-label="修改问题状态" title="点击修改状态">
    ${PROBLEM_STATUSES.map(s=>`<option value="${esc(s)}"${s===p.status?' selected':''}>${esc(s)}</option>`).join('')}
  </select>`;
}
function handlerOptions() {
  const set = new Set(['李婷','陈工','王经理','张敏']);
  state.tickets.forEach(t=>{ if (t.assignee && t.assignee!=='待分派') set.add(t.assignee); });
  state.problems.forEach(p=>{ if (p.assignee) set.add(p.assignee); });
  if (state.profile && state.profile.display_name) set.add(state.profile.display_name);
  return [...set];
}
function handlerEditor(p) {
  if (!canOperate()) return esc(p.assignee || '待分派');
  return `<select class="tag status-select ${p.assignee?'tag-blue':'tag-gray'}" data-problem-assignee-id="${p.id}" aria-label="修改处理人" title="点击指定处理人">
    <option value=""${!p.assignee?' selected':''}>待分派</option>
    ${handlerOptions().map(n=>`<option value="${esc(n)}"${n===(p.assignee||'')?' selected':''}>${esc(n)}</option>`).join('')}
  </select>`;
}
function renderProblems() {
  return `<div class="page-head"><div><h2>问题管理</h2><p>从"救火"转向"防火"：分析事件根因，形成永久解决方案。状态与处理人可直接点击修改。</p></div>
    <button class="btn btn-primary" data-action="new-problem">＋ 登记问题</button></div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>问题</th><th>状态</th><th>处理人</th><th>根因</th><th>解决方案</th><th>关联工单</th><th>登记时间</th></tr></thead><tbody>
  ${state.problems.map(p=>`<tr><td class="row-title">${esc(p.title)}</td>
    <td>${problemStatusEditor(p)}</td><td>${handlerEditor(p)}</td>
    <td class="small">${esc(p.root_cause||'待分析')}</td><td class="small">${esc(p.solution||'待制定')}</td>
    <td>${p.related_ticket_count||0}</td><td class="small">${fmt(p.created_at)}</td></tr>`).join('')
    ||`<tr><td colspan="7" class="empty">暂无问题记录</td></tr>`}
  </tbody></table></div></div>`;
}
function renderChanges() {
  return `<div class="page-head"><div><h2>变更管理</h2><p>所有变更须记录原因、影响与回退方案，经审批后在窗口期实施</p></div>
    <button class="btn btn-primary" data-action="new-change">＋ 发起变更</button></div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>变更</th><th>状态</th><th>原因</th><th>影响</th><th>实施计划</th><th>发起时间</th></tr></thead><tbody>
  ${state.changes.map(c=>`<tr><td class="row-title">${esc(c.title)}</td>
    <td><span class="tag ${c.status==='已实施'?'tag-green':'tag-orange'}">${esc(c.status)}</span></td>
    <td class="small">${esc(c.reason||'—')}</td><td class="small">${esc(c.impact||'—')}</td>
    <td class="small">${esc(c.plan||'—')}</td><td class="small">${fmt(c.created_at)}</td></tr>`).join('')
    ||`<tr><td colspan="6" class="empty">暂无变更记录</td></tr>`}
  </tbody></table></div></div>`;
}

/* ---------------- 页面：知识库 ---------------- */
function renderKB() {
  return `<div class="page-head"><div><h2>知识库</h2><p>沉淀常见问题解决方法和操作指引，提升首次解决率</p></div>
    <button class="btn btn-primary" data-action="new-kb">＋ 新增文章</button></div>
  <div class="card"><input class="input" id="kbSearch" placeholder="搜索标题、分类或标签"></div>
  <div class="grid grid-2" id="kbList">${kbCards(state.kb)}</div>`;
}
function kbCards(list) {
  return list.map(a=>`<div class="card" style="margin-bottom:0">
    <div class="card-title">${esc(a.title)}<span class="tag tag-blue">${esc(a.category)}</span></div>
    <div class="small muted" style="min-height:42px">${esc(a.content).slice(0,110)}${a.content.length>110?'…':''}</div>
    <div style="margin-top:12px;display:flex;gap:12px;align-items:center" class="small muted">
      <span>浏览 ${a.views||0}</span><span>有帮助 ${a.helpful_count||0}</span>
      <button class="btn btn-ghost btn-sm" data-action="kb-view" data-id="${a.id}" style="margin-left:auto">查看全文 →</button>
    </div></div>`).join('') || `<div class="card empty">暂无匹配文章</div>`;
}

/* ---------------- 页面：满意度与投诉 ---------------- */
function agentFeedbackStats() {
  const names = (state.serviceDeskNames && state.serviceDeskNames.length)
    ? state.serviceDeskNames
    : [...new Set(state.tickets.map(t=>t.assignee).filter(Boolean))];
  return names.map(name => {
    const mine = state.tickets.filter(t => t.assignee === name);
    const ended = mine.filter(t => t.status === '已关闭' || t.status === '已解决');
    const rated = mine.filter(t => t.satisfaction_score != null);
    const ratedEnded = rated.filter(t => t.status === '已关闭' || t.status === '已解决');
    const complaints = mine.filter(t => t.has_complaint === true || t.has_complaint === 1);
    const avg = rated.length ? rated.reduce((s,t)=>s+Number(t.satisfaction_score),0)/rated.length : null;
    const rate = ended.length ? ratedEnded.length/ended.length : null;
    return { name, total: mine.length, avg, rate, rated: rated.length, complaints: complaints.length };
  });
}
function renderFeedback() {
  const k = computeKPI();
  const rated = state.tickets.filter(t=>t.satisfaction_score!=null);
  const complaints = state.tickets.filter(t=>t.has_complaint);
  const agentNames = agentFeedbackStats().map(s=>s.name);
  const me = (state.profile && state.profile.display_name) || '';
  const canExportAll = canViewGlobalKPI();
  const canExportSelf = agentNames.includes(me);
  if (!canExportAll && !canExportSelf) state.feedbackAgent = '';
  else if (state.feedbackAgent && !agentNames.includes(state.feedbackAgent)) state.feedbackAgent = '';
  const exportBtn = (canExportAll || canExportSelf)
    ? `<button class="btn btn-outline btn-sm" data-action="feedback-export" title="导出服务专员个人服务质量数据表（Excel）">↓ 导出服务质量表</button>`
    : '';
  const exportCtrls = exportBtn ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
    ${canExportAll?`<select class="input" id="feedbackAgentSel" style="width:auto;min-width:168px" title="选择要导出的服务专员"><option value="">全部服务专员</option>${agentNames.map(nm=>`<option value="${esc(nm)}" ${state.feedbackAgent===nm?'selected':''}>${esc(nm)}</option>`).join('')}</select>`:''}
    ${exportBtn}
  </div>` : '';
  return `<div class="page-head"><div><h2>满意度与投诉</h2><p>满意度须结合评价参与率解读；投诉 24 小时内响应、5 个工作日内闭环</p></div>${exportCtrls}</div>
  <div class="grid grid-4">
    <div class="stat-card"><div class="stat-label">平均满意度</div><div class="stat-value">${k.csat==null?'—':k.csat.toFixed(2)}</div><div class="stat-sub">目标 ≥ 4.2 / 5</div></div>
    <div class="stat-card"><div class="stat-label">评价参与率</div><div class="stat-value">${fmtPct(k.rate)}</div><div class="stat-sub">目标 ≥ 60%</div></div>
    <div class="stat-card"><div class="stat-label">有效投诉</div><div class="stat-value">${complaints.length}</div><div class="stat-sub">投诉率 ${fmtPct(k.complaint)}</div></div>
    <div class="stat-card"><div class="stat-label">已评价工单</div><div class="stat-value">${rated.length}</div><div class="stat-sub">共 ${state.tickets.length} 张工单</div></div>
  </div>
  ${k.rate!=null && k.rate<0.6?`<div class="notice warn" style="margin-top:16px">评价参与率低于 60%，样本代表性不足，满意度数值需谨慎解读。</div>`:''}
  <div class="card" style="margin-top:16px"><div class="card-title"><span>服务台专员个人服务质量 <small>按当前处理人归属统计</small></span>${exportBtn}</div>
    <div class="table-wrap"><table><thead><tr><th>服务台专员</th><th>平均满意度</th><th>评价参与率</th><th>有效投诉</th><th>已评价工单</th><th>负责工单</th></tr></thead><tbody>
    ${agentFeedbackStats().map(s=>`<tr>
      <td><strong>${esc(s.name)}</strong></td>
      <td><span class="tag ${s.avg==null?'tag-gray':s.avg>=4.2?'tag-green':'tag-orange'}">${s.avg==null?'—':s.avg.toFixed(2)}</span></td>
      <td><span class="tag ${s.rate==null?'tag-gray':s.rate>=0.6?'tag-green':'tag-orange'}">${fmtPct(s.rate)}</span></td>
      <td><span class="tag ${s.complaints?'tag-red':'tag-gray'}">${s.complaints}</span></td>
      <td>${s.rated}</td><td>${s.total}</td></tr>`).join('')
      ||`<tr><td colspan="6" class="empty">暂无服务台专员数据</td></tr>`}
    </tbody></table></div>
    <div class="small muted" style="margin-top:10px">口径：平均满意度与已评价工单仅统计有评分的工单；评价参与率 = 该专员已结束工单中已评价的比例（已结束含已解决、已关闭，与全局 KPI 的已关闭口径不同）；有效投诉按投诉标记统计。工单改派后归属随之调整。</div>
  </div>
  <div class="card"><div class="card-title">工单评价记录</div>
    <div class="table-wrap"><table><thead><tr><th>工单</th><th>服务类型</th><th>处理人</th><th>评分</th><th>评价时间</th><th>操作</th></tr></thead><tbody>
    ${rated.map(t=>`<tr><td class="row-link" data-action="detail" data-id="${t.id}">${esc(t.ticket_no)} ${esc(t.title)}</td>
      <td>${esc(t.service_type)}</td><td>${esc(t.assignee||'—')}</td><td>${'★'.repeat(t.satisfaction_score)}${'☆'.repeat(5-t.satisfaction_score)}</td>
      <td class="small">${fmt(t.evaluated_at)}</td><td><button class="btn btn-ghost btn-sm" data-action="detail" data-id="${t.id}">详情</button></td></tr>`).join('')
      ||`<tr><td colspan="6" class="empty">暂无评价记录</td></tr>`}
    </tbody></table></div></div>
  <div class="card"><div class="card-title">投诉记录</div>
    <div class="table-wrap"><table><thead><tr><th>工单</th><th>级别</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>
    ${complaints.map(t=>`<tr><td class="row-link" data-action="detail" data-id="${t.id}">${esc(t.ticket_no)} ${esc(t.title)}</td>
      <td>${priorityTag(t.priority)}</td><td>${statusTag(t.status)}</td><td class="small">${fmt(t.created_at)}</td>
      <td><button class="btn btn-ghost btn-sm" data-action="detail" data-id="${t.id}">跟进</button></td></tr>`).join('')
      ||`<tr><td colspan="5" class="empty">暂无有效投诉</td></tr>`}
    </tbody></table></div></div>`;
}

/* 导出服务专员个人服务质量数据表：管理员可选专员/全部，专员仅可导出本人 */
async function exportFeedbackQuality() {
  try {
    const stats = agentFeedbackStats();
    const sel = $('#feedbackAgentSel');
    const me = (state.profile && state.profile.display_name) || '';
    const chosen = canViewGlobalKPI() ? (sel ? sel.value : state.feedbackAgent) : me;
    const targets = chosen ? stats.filter(s => s.name === chosen) : stats;
    if (!targets.length) { toast('暂无可导出的服务质量数据', 'err'); return; }
    const XLSX = await loadXlsx();
    const sumHeaders = ['服务专员','负责工单数','已评价工单','平均满意度','评价参与率','有效投诉','投诉率'];
    const sumRows = targets.map(s => ({
      '服务专员': s.name,
      '负责工单数': s.total,
      '已评价工单': s.rated,
      '平均满意度': s.avg == null ? '—' : s.avg.toFixed(2),
      '评价参与率': fmtPct(s.rate),
      '有效投诉': s.complaints,
      '投诉率': fmtPct(s.total ? s.complaints / s.total : null)
    }));
    const ratingHeaders = ['工单编号','标题','服务类型','级别','状态','请求人','请求部门','处理人','评分','评价时间','创建时间','关闭时间'];
    const complaintHeaders = ['工单编号','标题','服务类型','级别','状态','请求人','请求部门','处理人','创建时间','关闭时间'];
    const ratingRows = [], complaintRows = [];
    targets.forEach(s => {
      const mine = state.tickets.filter(t => t.assignee === s.name);
      mine.filter(t => t.satisfaction_score != null).forEach(t => ratingRows.push({
        '工单编号': t.ticket_no, '标题': t.title, '服务类型': t.service_type, '级别': t.priority,
        '状态': t.status, '请求人': t.requester_name, '请求部门': t.requester_dept, '处理人': t.assignee,
        '评分': Number(t.satisfaction_score), '评价时间': fmt(t.evaluated_at),
        '创建时间': fmt(t.created_at), '关闭时间': fmt(t.closed_at)
      }));
      mine.filter(t => t.has_complaint === true || t.has_complaint === 1).forEach(t => complaintRows.push({
        '工单编号': t.ticket_no, '标题': t.title, '服务类型': t.service_type, '级别': t.priority,
        '状态': t.status, '请求人': t.requester_name, '请求部门': t.requester_dept, '处理人': t.assignee,
        '创建时间': fmt(t.created_at), '关闭时间': fmt(t.closed_at)
      }));
    });
    const wb = XLSX.utils.book_new();
    const addSheet = (rows, headers, name) => {
      const ws = XLSX.utils.json_to_sheet(rows, { header: headers });
      ws['!cols'] = headers.map(h => ({ wch: Math.max(12, h.length * 2 + 2) }));
      XLSX.utils.book_append_sheet(wb, ws, name);
    };
    addSheet(sumRows, sumHeaders, '服务质量汇总');
    addSheet(ratingRows, ratingHeaders, '评价明细');
    addSheet(complaintRows, complaintHeaders, '投诉明细');
    const note = XLSX.utils.aoa_to_sheet([
      ['服务专员个人服务质量数据导出说明'],
      ['统计范围', chosen ? `服务专员：${chosen}` : `全部服务专员（${targets.length} 人）`],
      ['归属口径', '按服务专员作为当前处理人的工单统计，工单改派后归属随之调整'],
      ['平均满意度', '有评分工单的满意度平均分（1–5 分），无评分显示「—」'],
      ['评价参与率', '该专员已结束工单（已解决+已关闭）中已评价的比例'],
      ['有效投诉', '按工单投诉标记统计；投诉率 = 有效投诉 / 负责工单数'],
      ['目标参考', '平均满意度 ≥ 4.2 分、评价参与率 ≥ 60%、投诉率 ≤ 2%'],
      ['导出时间', new Date().toLocaleString('zh-CN')]
    ]);
    note['!cols'] = [{ wch: 16 }, { wch: 88 }];
    XLSX.utils.book_append_sheet(wb, note, '统计口径');
    const d = new Date(), stamp = d.getFullYear()+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0');
    const scope = (chosen || '全部专员').replace(/[\\/:*?"<>|]/g, '_');
    XLSX.writeFile(wb, `服务质量数据_${scope}_${stamp}.xlsx`);
    toast(`已导出 ${targets.length} 名服务专员的服务质量数据表`, 'ok');
  } catch (e) { toast(errText(e), 'err'); }
}

/* ---------------- 页面：KPI 看板 ---------------- */
function renderKPI() {
  const canGlobal = canViewGlobalKPI();
  if (!canGlobal && state.kpiScope !== 'personal') { state.kpiScope = 'personal'; state.kpiAgent = ''; }
  const scope = (state.kpiScope === 'global' || state.kpiScope === 'agent') && canGlobal ? state.kpiScope : 'personal';
  const global = scope === 'global';
  const agentMode = scope === 'agent';
  const mine = !global; // 个人视角与专员视角均使用个人口径
  const names = kpiAgentNames();
  if (agentMode && !names.includes(state.kpiAgent)) state.kpiAgent = names[0] || '';
  const pool = global ? state.tickets : (agentMode ? agentTickets(state.kpiAgent) : personalTickets());
  const k = computeKPI(pool, mine);
  const person = agentMode ? state.kpiAgent : ((state.profile && state.profile.display_name) || '—');
  const viewLabel = global ? '全局视角' : (agentMode ? '专员视角' : '个人视角');
  const scopeNote = global
    ? `<div class="notice">当前为全局 KPI，按全部 ${pool.length} 张工单计算；点击「个人 KPI」可查看本人负责工单的指标。</div>`
    : `<div class="notice">当前为 <strong>${esc(person)}</strong> 的个人 KPI，按${agentMode?'该专员':'本人'}作为处理人的 ${pool.length} 张工单计算${canGlobal ? '；可在右上角选择服务专员查看其个人 KPI，或切换「全局 KPI」查看全团队指标。' : '；全局 KPI 看板由权限管理控制开放。'}</div>`;
  const rateNote = mine
    ? '3. 个人评价参与率 = 本人已结束工单中已评价的比例（已结束 = 已解决 + 已关闭），与「满意度与投诉」专员表口径一致；全局 KPI 沿用已关闭口径。'
    : '3. 用户满意度须结合评价参与率解读，参与率低于 60% 时样本代表性不足。';
  return `<div class="page-head"><div><h2>KPI 看板 <small>${viewLabel}</small></h2><p>效率 · 效果 · 体验 —— 三维九项指标体系，月度统计、季度对比</p></div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <button class="btn ${!global&&!agentMode?'btn-primary':'btn-outline'} btn-sm" data-action="kpi-scope" data-scope="personal">个人 KPI</button>
      ${canGlobal?`<button class="btn ${global?'btn-primary':'btn-outline'} btn-sm" data-action="kpi-scope" data-scope="global">全局 KPI</button>`:''}
      ${canGlobal?`<select class="input" id="kpiAgentSel" data-action="kpi-agent" style="width:auto;min-width:168px"><option value="" ${!agentMode?'selected':''}>按服务专员查看</option>${names.map(nm=>`<option value="${esc(nm)}" ${agentMode&&nm===state.kpiAgent?'selected':''}>${esc(nm)}</option>`).join('')}</select>`:''}
      ${canGlobal?`<button class="btn btn-outline btn-sm" data-action="kpi-export" title="导出所有服务专员的九项 KPI 指标">↓ 导出专员KPI</button>`:''}
      <button class="btn btn-outline" data-action="refresh">↻ 刷新数据</button>
    </div></div>
  ${scopeNote}
  ${k.total===0?`<div class="notice warn">当前${global?'系统内':(agentMode?'该专员名下':'名下')}无工单数据，指标暂无法计算。</div>`:''}
  <div class="grid grid-3">${['效率','效果','体验'].map(dim=>{
    const defs = KPI_DEFS.filter(x=>x.dim===dim);
    return `<div class="card"><div class="card-title">${dim}维度 <small>${defs.length} 项指标</small></div>
      ${defs.map(d=>{const v=k[d.key],hit=kpiHit(d,v);const cls=hit===null?'observe':hit?'hit':'miss';
        return `<div class="kpi-item ${cls}" style="margin-bottom:10px">
          <div class="k-name"><span>${esc(d.name)}</span><span class="tag ${hit===null?'tag-gray':hit?'tag-green':'tag-red'}">${hit===null?(d.dir==='down'?'观察':'—'):hit?'达标':'未达标'}</span></div>
          <div class="k-val">${kpiText(d,v)}</div>
          <div class="k-target">目标 ${d.target==null?'持续下降':(d.dir+' '+kpiText(d,d.target))} · ${esc(d.desc)}</div></div>`;}).join('')}
      </div>`;}).join('')}</div>
  <div class="card"><div class="card-title">统计口径与红线提示</div>
    <div class="small muted" style="line-height:1.9">
    1. SLA 达成率为红线指标，目标 ≥ 95%，低于目标须启动专项分析；分母为${global?'本月全部工单':(agentMode?'该专员负责的全部工单':'本人负责的全部工单')}（含未解决工单）。<br>
    2. MTTR 无预设目标值，按"持续下降"原则做趋势观察；P3/P4 工作日时限按 8 小时/日折算。<br>
    ${rateNote}<br>
    4. 重开率过高通常意味着"假关闭"，须核查解决质量；首次解决率与一线解决率结合观察一线能力与知识库质量。<br>
    5. 目标值严格沿用《IT桌面支持KPI方案》；考核权重、基线值与奖惩规则由管理层另行确定，本系统不预设。${canGlobal?'<br>6. 「全局 KPI」为操作权限，由服务经理在权限管理中按角色开放；未开放时该角色仅能查看个人 KPI。<br>7. 「按服务专员查看」与「导出专员 KPI」仅供管理员使用，按当前处理人归属统计各专员个人 KPI（个人口径），导出内容不含其他敏感数据。':''}
    </div></div>`;
}

/* 导出所有服务专员的个人 KPI 为 Excel（仅管理员使用） */
async function exportAgentsKPI() {
  try {
    const names = kpiAgentNames();
    if (!names.length) { toast('暂无可导出的服务专员','err'); return; }
    const XLSX = await loadXlsx();
    const headers = ['服务专员','负责工单数','已关闭工单数','SLA达成率','首次响应及时率','平均解决时长(小时)','首次解决率','一线解决率','重开率','用户满意度','工单评价参与率','投诉率'];
    const rows = names.map(name => {
      const k = computeKPI(agentTickets(name), true);
      return {
        '服务专员': name,
        '负责工单数': k.total,
        '已关闭工单数': k.closed,
        'SLA达成率': fmtPct(k.sla),
        '首次响应及时率': fmtPct(k.response),
        '平均解决时长(小时)': k.mttr == null ? '—' : k.mttr.toFixed(2),
        '首次解决率': fmtPct(k.fcr),
        '一线解决率': fmtPct(k.front),
        '重开率': fmtPct(k.reopen),
        '用户满意度': k.csat == null ? '—' : k.csat.toFixed(2),
        '工单评价参与率': fmtPct(k.rate),
        '投诉率': fmtPct(k.complaint)
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows, { header: headers });
    ws['!cols'] = headers.map(h => ({ wch: Math.max(12, h.length * 2 + 2) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '专员KPI');
    const note = XLSX.utils.aoa_to_sheet([
      ['服务专员 KPI 导出说明'],
      ['统计口径', '按服务专员作为当前处理人的工单统计，采用个人 KPI 口径'],
      ['评价参与率', '已结束工单（已解决+已关闭）中已评价的比例，与满意度专员表口径一致；全局 KPI 沿用已关闭口径'],
      ['达标目标', 'SLA≥95%、首次响应≥95%、首次解决≥80%、一线解决≥70%、重开率≤5%、满意度≥4.2、评价参与率≥60%、投诉率≤2%；MTTR 持续下降'],
      ['导出时间', new Date().toLocaleString('zh-CN')]
    ]);
    note['!cols'] = [{ wch: 16 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(wb, note, '统计口径');
    const d = new Date(), stamp = d.getFullYear()+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0');
    XLSX.writeFile(wb, `服务专员KPI_${stamp}.xlsx`);
    toast(`已导出 ${names.length} 名服务专员的 KPI 数据`,'ok');
  } catch (e) { toast(errText(e), 'err'); }
}

/* ---------------- 页面：操作日志 ---------------- */
function renderOperationLogs() {
  const list = state.operationLogs;
  const uniq = k => [...new Set(list.map(x=>x[k]).filter(Boolean))].sort();
  return `<div class="page-head"><div><h2>操作日志</h2><p>记录用户关键操作，支持按操作人、模块、动作与关键字追溯，共 ${list.length} 条</p></div>
    <button class="btn btn-outline" data-action="refresh">↻ 刷新日志</button></div>
  <div class="card"><div class="filters">
    <input class="input search" id="olSearch" placeholder="搜索操作人 / 动作 / 目标 / 详情">
    <select class="input" id="olUser"><option value="">全部操作人</option>${uniq('display_name').map(x=>`<option>${esc(x)}</option>`).join('')}</select>
    <select class="input" id="olModule"><option value="">全部模块</option>${uniq('module').map(x=>`<option>${esc(x)}</option>`).join('')}</select>
    <select class="input" id="olAction"><option value="">全部动作</option>${uniq('action').map(x=>`<option>${esc(x)}</option>`).join('')}</select>
  </div><div class="table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>角色</th><th>模块</th><th>动作</th><th>目标对象</th><th>变更详情</th></tr></thead>
  <tbody id="opLogRows"></tbody></table></div></div>
  <div class="card" style="margin-top:16px"><div class="small muted">日志覆盖登录、角色切换、工单创建与状态变更、服务评价与投诉、知识库与问题/变更登记等关键操作，保存于本地 SQLite 数据库。日志不可在系统内删除，确保操作可追溯。</div></div>`;
}
function opActionClass(action) {
  if (/登录/.test(action)) return 'tag-blue';
  if (/删除|取消|投诉|失败/.test(action)) return 'tag-red';
  if (/新建|新增|登记|发起/.test(action)) return 'tag-green';
  if (/修改|切换|更新|分派|浏览/.test(action)) return 'tag-orange';
  return 'tag-gray';
}
function renderOpLogRows() {
  const body = $('#opLogRows'); if (!body) return;
  const q = ($('#olSearch')?.value||'').trim().toLowerCase();
  const u = $('#olUser')?.value||'', mod = $('#olModule')?.value||'', act = $('#olAction')?.value||'';
  const rows = state.operationLogs.filter(x =>
    (!q || [x.display_name,x.username,x.module,x.action,x.target_label,x.detail].join(' ').toLowerCase().includes(q)) &&
    (!u || x.display_name===u) && (!mod || x.module===mod) && (!act || x.action===act));
  body.innerHTML = rows.map(x=>`<tr>
    <td class="small">${fmt(x.created_at)}</td>
    <td>${esc(x.display_name||x.username||'系统')}</td>
    <td class="small">${esc(x.role||'—')}</td>
    <td>${esc(x.module)}</td>
    <td><span class="tag ${opActionClass(x.action)}">${esc(x.action)}</span></td>
    <td class="small">${x.target_label?esc(x.target_type+' · '+x.target_label):'—'}</td>
    <td class="small">${esc(x.detail||'—')}</td></tr>`).join('')
    || `<tr><td colspan="7" class="empty">没有符合条件的操作日志</td></tr>`;
}

/* ---------------- 页面：用户管理 / 权限管理 ---------------- */
function renderUsers() {
  return `<div class="page-head"><div><h2>用户管理</h2><p>维护登录账号、岗位角色与密码，支持 Excel 批量导入导出</p></div>
    <div class="filters">
      <button class="btn btn-outline btn-sm" data-action="user-template">下载模板</button>
      <button class="btn btn-outline btn-sm" data-action="user-import">导入 Excel</button>
      <button class="btn btn-outline btn-sm" data-action="user-export">导出 Excel</button>
      <button class="btn btn-primary" data-action="new-user">＋ 新建用户</button>
    </div></div>
  <div class="card"><div class="table-wrap"><table><thead><tr>
    <th>登录账号</th><th>姓名</th><th>部门</th><th>角色</th><th>手机</th><th>状态</th><th>创建时间</th><th>操作</th>
  </tr></thead><tbody>
  ${state.users.map(u=>`<tr>
    <td><strong>${esc(u.username)}</strong></td><td>${esc(u.display_name)}</td><td>${esc(u.department||'—')}</td>
    <td><span class="tag tag-blue">${esc(u.role)}</span></td><td class="small">${esc(u.phone||'—')}</td>
    <td><span class="tag ${u.status==='启用'?'tag-green':'tag-gray'}">${esc(u.status||'启用')}</span></td>
    <td class="small">${fmt(u.created_at)}</td>
    <td><button class="btn btn-ghost btn-sm" data-action="edit-user" data-id="${u.id}">编辑</button>
        <button class="btn btn-ghost btn-sm" data-action="reset-user" data-id="${u.id}">重置密码</button>
        <button class="btn btn-ghost btn-sm" data-action="delete-user" data-id="${u.id}">删除</button></td>
  </tr>`).join('') || `<tr><td colspan="8" class="empty">暂无用户</td></tr>`}
  </tbody></table></div></div>
  <div class="card"><div class="small muted">安全说明：导出的 Excel 不含密码或密码哈希；批量导入时新用户默认初始密码为 Welcome@123，请提醒本人首次登录后修改。停用账号将无法登录，已有操作日志保留。</div></div>
  <input type="file" id="userExcelFile" accept=".xlsx,.xls" style="display:none">`;
}
function renderPermissions() {
  const p = state.permissions || { views:[], roles:[], matrix:{} };
  return `<div class="page-head"><div><h2>权限管理</h2><p>按角色配置侧边栏菜单与功能入口的访问权限</p></div></div>
  <div class="card"><div class="notice">勾选表示允许该角色使用对应功能：「工单分派」为操作权限，允许在服务概览手动指定工单处理人（处理人仅限启用的服务台专员）；「全局KPI看板」为操作权限，允许在 KPI 看板切换查看全团队指标，未开放时该角色仅能查看个人 KPI；其余为菜单访问权限。个人设置始终可用；保存后该角色用户刷新页面即生效，服务端接口同步拦截无权限访问。</div></div>
  ${p.roles.map(role=>`<div class="card"><div class="card-title">
    <span>${esc(role)}</span>
    <button class="btn btn-primary btn-sm" data-action="save-permission" data-role="${esc(role)}">保存权限</button>
  </div><div class="perm-grid">
    ${p.views.map(v=>`<label class="perm-item"><input type="checkbox" data-perm-role="${esc(role)}" value="${esc(v.key)}"${(p.matrix[role]||{})[v.key]?' checked':''}> <span>${esc(v.label)}</span><small>${esc(v.group)}</small></label>`).join('')}
  </div></div>`).join('') || `<div class="card empty">暂无权限配置</div>`}`;
}

/* ---------------- 页面：数据管理（备份 / 导出 / 导入 / 初始化 / 清零） ---------------- */
function renderData() {
  const n = (v) => Array.isArray(v) ? v.length : 0;
  return `<div class="page-head"><div><h2>数据管理</h2><p>管理员维护工具：数据库备份、导出与导入，恢复初始演示数据或清空业务数据，执行需验证登录密码</p></div></div>
  <div class="notice danger">危险操作：初始化、清零与数据导入会覆盖现有数据，执行前请务必先备份数据库。仅服务经理可执行，且需输入本人登录密码二次验证。</div>
  <div class="card"><div class="card-title">数据库备份与恢复 <small>SQLite 快照 · 仅服务经理</small></div>
    <div class="small" style="line-height:1.9;color:#374151">
      · 备份数据库：在当前服务器生成一致性快照，保存至数据库同目录的 backups/<br>
      · 导出数据库：生成快照并直接下载到本机（.db 文件）<br>
      · 导入数据：从本机 .db 备份恢复全部数据表，导入前自动备份当前数据库<br>
      · 注意：工单图片以独立文件保存，不包含在数据库备份中，导入不会回滚图片
    </div>
    <div class="filters" style="margin-top:12px">
      <button class="btn btn-outline" data-action="data-backup">备份数据库…</button>
      <button class="btn btn-outline" data-action="data-export">导出数据库…</button>
      <button class="btn btn-primary" data-action="data-import">导入数据…</button>
    </div>
  </div>
  <div class="grid grid-2">
    <div class="card"><div class="card-title">数据初始化 <small>恢复出厂状态</small></div>
      <div class="small" style="line-height:1.9;color:#374151">
        清空当前全部数据并重建系统初始演示数据：<br>
        · 用户：恢复 admin / agent / engineer / staff 四个默认账号及初始密码<br>
        · 权限：恢复各角色默认菜单权限<br>
        · 业务：恢复 6 条示例工单、4 篇知识库、2 条问题、1 条变更及配套日志<br>
        · 图片：清除全部已上传工单图片
      </div>
      <div class="notice warn" style="margin-top:12px">自定义账号、工单、评价与日志将全部丢失；执行后需用默认账号重新登录。</div>
      <div class="filters" style="margin-top:12px"><button class="btn btn-outline" data-action="data-init">执行数据初始化…</button></div>
    </div>
    <div class="card"><div class="card-title">数据清零 <small>保留账号与权限</small></div>
      <div class="small" style="line-height:1.9;color:#374151">
        清空全部业务数据，保留用户账号与角色权限配置：<br>
        · 清空工单、工单处理日志、满意度与投诉记录<br>
        · 清空知识库、问题管理、变更管理<br>
        · 清空操作日志（仅保留本次清零记录）<br>
        · 清除全部已上传工单图片
      </div>
      <div class="notice warn" style="margin-top:12px">清零后 KPI、满意度与看板数据将显示为空；当前账号可继续登录使用。</div>
      <div class="filters" style="margin-top:12px"><button class="btn btn-danger" data-action="data-clear">执行数据清零…</button></div>
    </div>
  </div>
  <div class="card"><div class="card-title">当前数据概览</div>
    <div class="small muted" style="line-height:1.9">工单 ${n(state.tickets)} 条 ｜ 知识库 ${n(state.kb)} 篇 ｜ 问题 ${n(state.problems)} 条 ｜ 变更 ${n(state.changes)} 条 ｜ 用户 ${n(state.users)} 个 ｜ 操作日志（最近）${n(state.operationLogs)} 条</div>
  </div>`;
}
function dataActionModal(mode) {
  const cfg = {
    initialize:{ title:'数据初始化 · 管理员验证', desc:'将清空全部数据并恢复出厂演示数据（默认账号、示例工单与权限），所有自定义账号和业务数据将丢失。', ok:'确认初始化', cls:'btn-primary', danger:true },
    clear:{ title:'数据清零 · 管理员验证', desc:'将清空工单、知识库、问题、变更、操作日志及上传图片，保留用户账号与权限配置。', ok:'确认清零', cls:'btn-danger', danger:true },
    backup:{ title:'备份数据库 · 管理员验证', desc:'将当前 SQLite 数据库生成一致性快照并保存到服务器 backups 目录，不会改动现有数据。', ok:'确认备份', cls:'btn-primary', danger:false },
    export:{ title:'导出数据库 · 管理员验证', desc:'生成数据库一致性快照并直接下载到本机，不会改动服务器上的现有数据。', ok:'确认导出', cls:'btn-primary', danger:false },
    import:{ title:'导入数据 · 管理员验证', desc:'从本机 .db 备份恢复全部数据表，覆盖当前业务数据；导入前系统会自动备份当前数据库。上传图片不包含在数据库备份中，不会被回滚。', ok:'确认导入', cls:'btn-danger', danger:true }
  }[mode];
  if (!cfg) return;
  openModal(cfg.title, `
    <div class="notice ${cfg.danger?'danger':'warn'}">${esc(cfg.desc)}<br>此操作需验证当前账号登录密码。</div>
    ${mode === 'import' ? `<div class="form-grid"><div class="full">
      <label class="form-label">数据库备份文件 (.db) <span class="req">*</span></label>
      <input class="input" type="file" id="dataImportFile" accept=".db,application/x-sqlite3">
      <div class="small muted" style="margin-top:6px">仅支持本系统导出的 SQLite 数据库文件，最大 50 MB。</div>
    </div></div>` : ''}
    <div class="form-grid"><div class="full">
      <label class="form-label">管理员登录密码 <span class="req">*</span></label>
      <input class="input" type="password" id="dataAdminPwd" autocomplete="current-password" placeholder="请输入当前账号的登录密码">
      <div class="small muted" style="margin-top:6px">当前操作人：${esc(state.profile?.display_name||'')}（${esc(state.profile?.username||'')} · ${esc(state.profile?.role||'')}）</div>
    </div></div>`,
    `<button class="btn btn-ghost" data-close>取消</button><button class="btn ${cfg.cls}" id="dataActionOk">${cfg.ok}</button>`);
  const btn = $('#dataActionOk');
  btn.onclick = async () => {
    const pwd = $('#dataAdminPwd').value;
    if (!pwd) { toast('请输入管理员登录密码', 'err'); return; }
    let file = null;
    if (mode === 'import') {
      const inp = $('#dataImportFile');
      file = inp && inp.files && inp.files[0];
      if (!file) { toast('请选择要导入的数据库备份文件', 'err'); return; }
      if (file.size > 50 * 1024 * 1024) { toast('备份文件不能超过 50 MB', 'err'); return; }
    }
    btn.disabled = true; btn.textContent = '处理中…';
    try {
      if (mode === 'backup') {
        const r = await api('/data/backup', { method:'POST', body:{ password: pwd } });
        closeModal(); toast(r.message || '备份完成', 'ok'); return;
      }
      if (mode === 'export') {
        const token = localStorage.getItem(TOKEN_KEY);
        const res = await fetch(API_BASE + '/data/export', {
          method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
          body:JSON.stringify({ password: pwd })
        });
        if (!res.ok) { const d = await res.json().catch(()=>({})); throw new Error(d.error || '导出失败'); }
        const blob = await res.blob();
        const d = new Date(), pad = n => String(n).padStart(2,'0');
        const filename = `itsd-db-${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.db`;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(()=>URL.revokeObjectURL(a.href), 3000);
        closeModal(); toast('数据库快照已下载', 'ok'); return;
      }
      if (mode === 'import') {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = ''; const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
        const r = await api('/data/import', { method:'POST', body:{ password: pwd, filename: file.name, base64: btoa(binary) } });
        closeModal(); toast(r.message || '数据导入完成', 'ok');
        await refreshData(); renderPage(); return;
      }
      const r = await api('/data/' + (mode === 'initialize' ? 'initialize' : 'clear'), { method:'POST', body:{ password: pwd } });
      closeModal();
      toast(r.message || '操作完成', 'ok');
      if (mode === 'initialize' || r.forceRelogin) { await doLogout(); $('#loginError').textContent = ''; return; }
      await refreshData();
      renderPage();
    } catch (e) {
      btn.disabled = false; btn.textContent = cfg.ok;
      toast(errText(e), 'err');
    }
  };
}

/* ---------------- 页面：个人设置 ---------------- */
function renderSettings() {
  const s = state.session?.user || {};
  return `<div class="page-head"><div><h2>个人设置</h2><p>账号信息、岗位视角与系统说明</p></div></div>
  <div class="grid grid-2">
    <div class="card"><div class="card-title">当前账号</div>
      <div class="small" style="line-height:2">
        <div>显示名称：<strong>${esc(state.profile?.display_name||s.name||'—')}</strong></div>
        <div>所属部门：<strong>${esc(state.profile?.department||'—')}</strong></div>
        <div>登录手机号：<strong>${esc(String(s.phone||'').replace(/^(\d{3})\d{4}(\d{4})$/,'$1****$2')||'—')}</strong></div>
        <div>当前岗位：<strong>${esc(state.profile?.role||'员工')}</strong></div>
      </div></div>
    <div class="card"><div class="card-title">岗位视角切换 <small>用于体验不同职责界面</small></div>
      <div class="notice">切换岗位仅改变本账号的岗位标识与可用操作，不改变登录身份与工单归属。Data 层面所有登录用户共享同一工单池，符合服务台团队协作场景。</div>
      <div class="filters">${ROLES.map(r=>`<button class="btn ${state.profile?.role===r?'btn-primary':'btn-outline'} btn-sm" data-action="set-role" data-role="${r}">${r}</button>`).join('')}</div>
      <div class="small muted">员工：发起请求、查看进度、评价服务；服务台专员：受理分派、一线解答；二线工程师：复杂故障处理；服务经理：全局监控与 KPI 管理。</div>
    </div>
    <div class="card"><div class="card-title">密码安全</div>
      <div class="small muted" style="line-height:1.9">密码采用 scrypt 加盐哈希存储，系统不保留明文。建议定期修改密码，长度不少于 8 位。管理员可为其他用户重置密码。</div>
      <div class="filters" style="margin-top:12px"><button class="btn btn-primary btn-sm" data-action="change-password">修改我的密码</button></div>
    </div>
  </div>
  <div class="card"><div class="card-title">系统说明</div>
    <div class="small muted" style="line-height:1.9">
      本系统依据《IT桌面支持服务质量管理方案》与配套《IT桌面支持KPI方案》开发，覆盖服务目录、事件管理、服务请求、问题管理、变更管理、知识管理、满意度与投诉、SLA 监控及九项 KPI 度量。<br>
      C/S 版数据存储在本地 SQLite 数据库，由本机 REST 服务提供接口；登录采用本地账号密码，菜单权限按角色控制，关键操作全部写入操作日志。
    </div></div>`;
}

/* ---------------- 表单与操作 ---------------- */
function newTicketForm(presetType='') {
  pendingTicketImages = [];
  openModal('发起服务请求', `<div class="form-grid">
    <div class="full"><label class="form-label">工单标题 <span class="req">*</span></label><input class="input" id="ntTitle" placeholder="简要描述遇到的问题"></div>
    <div><label class="form-label">服务类型 <span class="req">*</span></label><select class="input" id="ntType">${CATALOG.map(c=>`<option ${c.name===presetType?'selected':''}>${c.name}</option>`).join('')}</select></div>
    <div><label class="form-label">事件级别 <span class="req">*</span></label><select class="input" id="ntPriority">${Object.entries(SLA).map(([p,v])=>`<option value="${p}" ${p==='P3'?'selected':''}>${p} ${v.label} · 响应${v.resp}分</option>`).join('')}</select></div>
    <div><label class="form-label">诉求人</label><input class="input" id="ntRequester" value="${esc(state.profile?.display_name||'')}"></div>
    <div><label class="form-label">所属部门</label><input class="input" id="ntDept" value="${esc(state.profile?.department||'')}"></div>
    <div class="full"><label class="form-label">问题描述</label><textarea class="input" id="ntDesc" placeholder="请描述现象、影响范围与已尝试的操作"></textarea></div>
    <div class="full"><label class="form-label">问题图片 <span class="small muted">（可选，最多 ${MAX_TICKET_IMAGES} 张，每张 ≤ 5 MB）</span></label>
      <input class="input" type="file" id="ntImages" accept="image/png,image/jpeg,image/gif,image/webp" multiple>
      <div class="img-thumbs" id="ntImagePreview"></div>
    </div>
    <div class="full"><label class="form-label">首次接触即解决</label><label class="small"><input type="checkbox" id="ntFcr"> 现场一次性解决（用于 FCR 统计）</label></div>
  </div>`, `<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" id="ntSubmit">提交工单</button>`);
  $('#ntSubmit').onclick = submitTicket;
  const pick = $('#ntImages');
  pick.onchange = (e) => {
    for (const f of Array.from(e.target.files || [])) {
      if (pendingTicketImages.length >= MAX_TICKET_IMAGES) { toast('最多上传 '+MAX_TICKET_IMAGES+' 张图片', 'err'); break; }
      if (!/^image\/(png|jpe?g|gif|webp)$/i.test(f.type)) { toast('仅支持 PNG / JPG / GIF / WEBP 图片', 'err'); continue; }
      if (f.size > 5 * 1024 * 1024) { toast('单张图片不能超过 5 MB：'+f.name, 'err'); continue; }
      const reader = new FileReader();
      reader.onload = () => { pendingTicketImages.push({ file:f, preview:String(reader.result) }); renderPickedImages(); };
      reader.readAsDataURL(f);
    }
    e.target.value = '';
  };
}
function renderPickedImages() {
  const box = $('#ntImagePreview');
  if (!box) return;
  box.innerHTML = pendingTicketImages.map((p,i) => `<span class="img-thumb"><img src="${esc(p.preview)}" alt="待上传图片"><button type="button" data-img-remove="${i}" title="移除">×</button></span>`).join('');
  box.querySelectorAll('[data-img-remove]').forEach(btn => btn.onclick = () => {
    pendingTicketImages.splice(Number(btn.dataset.imgRemove), 1);
    renderPickedImages();
  });
}
async function uploadTicketImages() {
  const urls = [];
  for (const item of pendingTicketImages) {
    const r = await guard(() => api('/uploads', { method:'POST', body:{ dataUrl:item.preview } }));
    if (!r || !r.url) { toast('图片上传失败，工单未提交', 'err'); return null; }
    urls.push(r.url);
  }
  return urls;
}
async function submitTicket() {
  const title = $('#ntTitle').value.trim();
  if (!title) { toast('请填写工单标题', 'err'); return; }
  const p = $('#ntPriority').value, now = new Date();
  const responseDue = new Date(now.getTime() + SLA[p].resp*60000);
  const resolveDue = new Date(now.getTime() + SLA[p].resolve*3600000);
  const imageUrls = await uploadTicketImages();
  if (imageUrls === null) return;
  const payload = {
    ticket_no:'TK-'+now.toISOString().slice(0,10).replace(/-/g,'')+'-'+uid(),
    title, description:$('#ntDesc').value.trim(), service_type:$('#ntType').value, priority:p,
    requester_name:$('#ntRequester').value.trim()||state.profile?.display_name,
    requester_dept:$('#ntDept').value.trim()||'—', status:'待受理', source:'服务门户',
    first_contact_resolved:$('#ntFcr').checked, reopened:false, has_complaint:false,
    response_due_at:responseDue.toISOString(), resolve_due_at:resolveDue.toISOString(),
    images:JSON.stringify(imageUrls), owner_name:state.profile?.display_name||null
  };
  const res = await guard(() => api('/tickets', { method:'POST', body:payload }));
  if (!res || !res.ticket) { toast('工单提交失败，请稍后重试', 'err'); return; }
  await guard(() => insertLog(res.ticket.id, '工单创建', '用户通过桌面客户端统一入口提交' + (imageUrls.length ? `，附 ${imageUrls.length} 张图片` : '')));
  closeModal(); toast('工单已提交，编号 '+payload.ticket_no, 'ok');
  await refreshData(); renderPage();
}

function detailModal(t) {
  const logs = state.logs.filter(l => l.ticket_id === t.id).sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
  const s = slaState(t);
  const ops = canOperate() && !['已关闭','已取消'].includes(t.status) ? `
    ${!t.first_response_at?`<button class="btn btn-primary btn-sm" data-op="accept">受理并首次响应</button>`:''}
    ${t.handler_level==='一线'?`<button class="btn btn-outline btn-sm" data-op="escalate">升级二线</button>`:''}
    ${!t.resolved_at?`<button class="btn btn-primary btn-sm" data-op="resolve">标记解决</button>`:''}
    ${t.status==='已解决'?`<button class="btn btn-outline btn-sm" data-op="close">关闭工单</button>`:''}` : '';
  const rateOps = t.satisfaction_score==null && ['已关闭','已解决'].includes(t.status) ? `
    <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line)">
      <div class="form-label">服务评价（1–5 分）</div>
      <div class="stars" id="starBox">${[1,2,3,4,5].map(n=>`<span class="star" data-star="${n}">★</span>`).join('')}</div>
      <button class="btn btn-primary btn-sm" id="rateSubmit" style="margin-top:10px">提交评价</button>
      <button class="btn btn-danger btn-sm" id="complaintBtn" style="margin-top:10px">标记为有效投诉</button>
    </div>` : '';
  openModal(`${t.ticket_no} · ${t.title}`, `
    <div class="notice ${s.label==='已超时'?'danger':''}">SLA 状态：<strong>${s.label}</strong> ｜ 响应时限 ${fmt(t.response_due_at)} ｜ 解决时限 ${fmt(t.resolve_due_at)}</div>
    <div class="form-grid">
      <div><div class="small muted">服务类型</div><div>${esc(t.service_type)}</div></div>
      <div><div class="small muted">事件级别</div><div>${priorityTag(t.priority)}</div></div>
      <div><div class="small muted">当前状态</div><div>${statusTag(t.status)}</div></div>
      <div><div class="small muted">处理层级</div><div>${esc(t.handler_level||'—')}</div></div>
      <div><div class="small muted">诉求人</div><div>${esc(t.requester_name||'—')} / ${esc(t.requester_dept||'—')}</div></div>
      <div><div class="small muted">处理人</div><div>${esc(t.assignee||'待分派')}</div></div>
      <div class="full"><div class="small muted">问题描述</div><div>${esc(t.description||'—')}</div></div>
      ${imageGallery(t)}
      <div><div class="small muted">创建时间</div><div>${fmt(t.created_at)}</div></div>
      <div><div class="small muted">首次响应</div><div>${fmt(t.first_response_at)}</div></div>
      <div><div class="small muted">解决时间</div><div>${fmt(t.resolved_at)}</div></div>
      <div><div class="small muted">满意度</div><div>${t.satisfaction_score?t.satisfaction_score+' / 5':'未评价'}</div></div>
    </div>
    <div style="margin-top:18px"><div class="card-title">流转记录</div>
      <div class="timeline">${logs.map(l=>`<div class="timeline-item"><div class="timeline-time">${fmt(l.created_at)} · ${esc(l.operator||'系统')}</div>
        <div class="timeline-action">${esc(l.action)}</div><div class="timeline-note">${esc(l.note||'')}</div></div>`).join('')||'<div class="small muted">暂无流转记录</div>'}</div></div>
    ${rateOps}`, `<div style="margin-right:auto;display:flex;gap:8px">${ops}</div><button class="btn btn-ghost" data-close>关闭</button>`, true);
  let star = 0;
  document.querySelectorAll('#starBox .star').forEach(el=>{
    el.onclick = () => { star = +el.dataset.star; document.querySelectorAll('#starBox .star').forEach(x=>x.classList.toggle('on', +x.dataset.star<=star)); };
  });
  $('#rateSubmit') && ($('#rateSubmit').onclick = async () => {
    if (!star) { toast('请先选择评分', 'err'); return; }
    if (await updateTicket(t.id, { satisfaction_score:star, evaluated_at:new Date().toISOString() }, '用户评价', `${star} 分`)) { closeModal(); toast('评价已提交', 'ok'); }
  });
  $('#complaintBtn') && ($('#complaintBtn').onclick = async () => {
    if (await updateTicket(t.id, { has_complaint:true }, '投诉登记', '用户标记为有效投诉，24 小时内响应')) { closeModal(); toast('投诉已登记', 'ok'); }
  });
  document.querySelectorAll('[data-op]').forEach(btn=> btn.onclick = async () => {
    const op = btn.dataset.op, now = new Date().toISOString();
    const opsMap = {
      accept:()=>updateTicket(t.id,{ first_response_at:now, response_met:new Date(now)<=new Date(t.response_due_at), assignee:state.profile?.display_name, handler_level:'一线', status:'处理中' },'首次响应','服务台确认受理并联系用户'),
      escalate:()=>updateTicket(t.id,{ handler_level:'二线', assignee:'二线工程师' },'升级二线','复杂故障转二线处理'),
      resolve:()=>updateTicket(t.id,{ resolved_at:now, sla_met:new Date(now)<=new Date(t.resolve_due_at), status:'已解决' },'解决','提供可用解决方案'),
      close:()=>updateTicket(t.id,{ closed_at:now, status:'已关闭' },'关闭','用户确认后关闭工单')
    };
    if (await opsMap[op]()) { closeModal(); toast('操作已保存', 'ok'); }
  });
}

function simpleForm(title, fields, onSubmit) {
  const body = `<div class="form-grid">${fields.map(f=>`<div class="${f.full?'full':''}">
    <label class="form-label">${esc(f.label)}${f.req?' <span class="req">*</span>':''}</label>
    ${f.type==='textarea'?`<textarea class="input" id="sf_${f.key}">${esc(f.value||'')}</textarea>`:f.type==='select'?`<select class="input" id="sf_${f.key}">${f.options.map(o=>`<option${o===f.value?' selected':''}>${esc(o)}</option>`).join('')}</select>`:`<input class="input" id="sf_${f.key}" value="${esc(f.value||'')}">`}
  </div>`).join('')}</div>`;
  openModal(title, body, `<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" id="sfSubmit">保存</button>`);
  $('#sfSubmit').onclick = async () => {
    const vals = {};
    for (const f of fields) { vals[f.key] = $('#sf_'+f.key).value.trim(); if (f.req && !vals[f.key]) { toast('请填写'+f.label, 'err'); return; } }
    if (await onSubmit(vals)) { closeModal(); toast('已保存', 'ok'); }
  };
}
async function newProblem() {
  simpleForm('登记问题', [
    {key:'title',label:'问题标题',req:true,full:true},
    {key:'description',label:'问题描述',type:'textarea',full:true},
    {key:'root_cause',label:'根本原因',type:'textarea',full:true},
    {key:'solution',label:'解决方案',type:'textarea',full:true},
    {key:'status',label:'状态',type:'select',options:PROBLEM_STATUSES},
    {key:'assignee',label:'处理人',type:'select',options:['待分派', ...handlerOptions()]}
  ], async v => {
    if (v.assignee === '待分派') v.assignee = '';
    const r = await guard(()=>api('/problems', { method:'POST', body:v }));
    if (r) { await refreshData(); renderPage(); return true; }
    toast('提交失败，请稍后重试', 'err'); return false;
  });
}
async function newChange() {
  simpleForm('发起变更', [
    {key:'title',label:'变更标题',req:true,full:true},
    {key:'reason',label:'变更原因',type:'textarea',full:true},
    {key:'impact',label:'影响范围',type:'textarea',full:true},
    {key:'plan',label:'实施计划与回退',type:'textarea',full:true},
    {key:'status',label:'状态',type:'select',options:['待审批','已批准','已实施','已回滚']}
  ], async v => {
    const r = await guard(()=>api('/changes', { method:'POST', body:v }));
    if (r) { await refreshData(); renderPage(); return true; }
    toast('提交失败，请稍后重试', 'err'); return false;
  });
}
async function newKB() {
  simpleForm('新增知识库文章', [
    {key:'title',label:'文章标题',req:true,full:true},
    {key:'category',label:'分类',type:'select',options:CATALOG.map(c=>c.name)},
    {key:'tags',label:'标签（逗号分隔）',full:true},
    {key:'content',label:'正文内容',type:'textarea',req:true,full:true}
  ], async v => {
    const r = await guard(()=>api('/kb', { method:'POST', body:v }));
    if (r) { await refreshData(); renderPage(); return true; }
    toast('提交失败，请稍后重试', 'err'); return false;
  });
}
function viewKB(id) {
  const a = state.kb.find(x=>x.id===id); if (!a) return;
  openModal(a.title, `<div class="small muted">分类：${esc(a.category)} ｜ 标签：${esc(a.tags||'—')} ｜ 浏览 ${a.views||0}</div>
    <div style="margin-top:16px;white-space:pre-wrap">${esc(a.content)}</div>`,
    `<button class="btn btn-ghost" data-close>关闭</button>`);
  guard(()=>api('/kb/'+id, { method:'PATCH', body:{ views:(a.views||0)+1 } }));
}
async function setRole(role) {
  const res = await guard(()=>api('/profile/role', { method:'PATCH', body:{role} }));
  if (!res || !res.user) { toast('角色切换失败', 'err'); return; }
  state.profile = res.user;
  state.profile.role = role;
  $('#roleChip').textContent = role+'视角';
  await refreshData();
  toast('已切换为'+role+'视角', 'ok');
  renderPage();
}

/* ---------------- 用户 / 密码 / 权限操作 ---------------- */
const USER_ROLES = ['员工','服务台专员','二线工程师','服务经理'];
function newUser() {
  simpleForm('新建用户', [
    {key:'username',label:'登录账号',req:true},
    {key:'display_name',label:'姓名',req:true},
    {key:'department',label:'部门'},
    {key:'role',label:'角色',type:'select',options:USER_ROLES,value:'员工'},
    {key:'phone',label:'手机'},
    {key:'email',label:'邮箱'},
    {key:'status',label:'状态',type:'select',options:['启用','停用'],value:'启用'},
    {key:'password',label:'初始密码（至少 8 位）',value:'Welcome@123',full:true}
  ], async v => {
    const r = await guard(()=>api('/users',{method:'POST',body:v}));
    if (!r) return false;
    await refreshData(); renderPage(); return true;
  });
}
function editUser(id) {
  const u = state.users.find(x=>x.id===id); if (!u) return;
  simpleForm('编辑用户 · '+u.username, [
    {key:'username',label:'登录账号',value:u.username},
    {key:'display_name',label:'姓名',req:true,value:u.display_name},
    {key:'department',label:'部门',value:u.department},
    {key:'role',label:'角色',type:'select',options:USER_ROLES,value:u.role},
    {key:'phone',label:'手机',value:u.phone},
    {key:'email',label:'邮箱',value:u.email},
    {key:'status',label:'状态',type:'select',options:['启用','停用'],value:u.status}
  ], async v => {
    const r = await guard(()=>api('/users/'+id,{method:'PATCH',body:v}));
    if (!r) return false;
    await refreshData(); applyMenuPermissions(); renderPage(); return true;
  });
}
function resetUserPassword(id) {
  const u = state.users.find(x=>x.id===id); if (!u) return;
  simpleForm('重置密码 · '+u.username, [
    {key:'password',label:'新密码（留空则随机生成）',full:true}
  ], async v => {
    const r = await guard(()=>api('/users/'+id+'/reset-password',{method:'POST',body:v}));
    if (!r) return false;
    toast('新密码：'+r.password+'（请妥善转交本人）', 'ok'); return true;
  });
}
async function deleteUser(id) {
  const u = state.users.find(x=>x.id===id); if (!u) return;
  if (!confirm('确定删除用户「'+u.display_name+'（'+u.username+'）」吗？此操作不可撤销。')) return;
  const r = await guard(()=>api('/users/'+id,{method:'DELETE'}));
  if (!r) return;
  toast('用户已删除','ok'); await refreshData(); renderPage();
}
async function downloadExcel(path, filename) {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const res = await fetch(API_BASE + path, { headers:{ Authorization:'Bearer '+token } });
    if (!res.ok) { const d = await res.json().catch(()=>({})); throw new Error(d.error || '下载失败'); }
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href), 3000);
    toast('文件已下载','ok');
  } catch (e) { toast(errText(e), 'err'); }
}
async function importUsers() {
  const input = $('#userExcelFile');
  const file = input && input.files && input.files[0];
  if (!file) return;
  try {
    const XLSX = await loadXlsx();
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type:'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { defval:'' });
    if (!rows.length) { toast('Excel 中没有数据行','err'); return; }
    const overwrite = confirm('是否覆盖已存在的同名账号？\n确定 = 覆盖更新；取消 = 跳过同名账号。');
    const r = await guard(()=>api('/users/import',{method:'POST',body:{rows,overwrite}}));
    if (!r) return;
    toast(`导入完成：新增 ${r.created}，更新 ${r.updated}，跳过 ${r.skipped}，失败 ${r.errors.length}`, 'ok');
    if (r.errors.length) alert('以下行未导入：\n'+r.errors.join('\n'));
    input.value = '';
    await refreshData(); renderPage();
  } catch (e) { toast(errText(e), 'err'); }
}
async function savePermissions(role) {
  const views = [...document.querySelectorAll(`input[data-perm-role="${role}"]:checked`)].map(el=>el.value);
  const r = await guard(()=>api('/permissions',{method:'PUT',body:{role,views}}));
  if (!r) return;
  toast(role+' 的权限已保存','ok');
  await refreshData(); applyMenuPermissions(); renderPage();
}
function changePassword() {
  simpleForm('修改登录密码', [
    {key:'oldPassword',label:'原密码',req:true,full:true},
    {key:'newPassword',label:'新密码（至少 8 位）',req:true,full:true}
  ], async v => {
    const r = await guard(()=>api('/change-password',{method:'POST',body:v}));
    if (!r) return false;
    toast('密码已修改，请牢记新密码','ok'); return true;
  });
}

/* ---------------- 事件绑定 ---------------- */
function bindDetailLinks(root) {
  (root || document).querySelectorAll('[data-action="detail"]').forEach(el=> el.onclick = ()=>{
    const t = state.tickets.find(x=>x.id===+el.dataset.id); if (t) detailModal(t);
  });
}
function bindDispatchEditors(root) {
  (root || document).querySelectorAll('select[data-dispatch-id]').forEach(el => {
    el.onchange = async () => {
      const t = state.tickets.find(x => x.id === +el.dataset.dispatchId);
      const next = el.value;
      if (!t || next === (t.assignee || '')) return;
      const r = await guard(() => api('/tickets/' + t.id + '/dispatch', { method:'POST', body:{ assignee: next } }));
      if (!r) { el.value = t.assignee || ''; return; }
      toast('已分派给 ' + next, 'ok');
      await refreshData(); renderPage();
    };
  });
}
function bindStatusEditors(root) {
  (root || document).querySelectorAll('select[data-status-id]').forEach(el => {
    el.onchange = async () => {
      const id = +el.dataset.statusId;
      const t = state.tickets.find(x => x.id === id);
      const next = el.value;
      if (!t || t.status === next) return;
      const prev = t.status;
      el.disabled = true;
      const ok = await updateTicket(id, { status: next }, '状态变更', `状态由「${prev}」改为「${next}」`);
      if (!ok) { el.value = prev; el.disabled = false; toast('状态修改失败，已还原', 'err'); }
    };
  });
}
async function updateProblem(id, patch) {
  const r = await guard(()=>api('/problems/'+id, { method:'PATCH', body:patch }));
  if (!r) return false;
  await refreshData(); renderPage();
  return true;
}
function bindProblemEditors(root) {
  (root || document).querySelectorAll('select[data-problem-status-id], select[data-problem-assignee-id]').forEach(el => {
    el.onchange = async () => {
      const isStatus = el.dataset.problemStatusId !== undefined;
      const id = +(isStatus ? el.dataset.problemStatusId : el.dataset.problemAssigneeId);
      const p = state.problems.find(x => x.id === id);
      if (!p) return;
      const prev = isStatus ? p.status : (p.assignee || '');
      const next = el.value;
      if (prev === next) return;
      el.disabled = true;
      const ok = await updateProblem(id, isStatus ? { status:next } : { assignee:next });
      if (!ok) { el.value = prev; el.disabled = false; toast('修改失败，已还原', 'err'); }
    };
  });
}
function bindPage() {
  document.querySelectorAll('[data-action="new-ticket"]').forEach(el=> el.onclick = ()=>newTicketForm(el.dataset.type||''));
  bindDetailLinks(document);
  bindStatusEditors(document);
  bindProblemEditors(document);
  bindDispatchEditors(document);
  document.querySelectorAll('[data-action="new-problem"]').forEach(el=> el.onclick = newProblem);
  document.querySelectorAll('[data-action="new-change"]').forEach(el=> el.onclick = newChange);
  document.querySelectorAll('[data-action="new-kb"]').forEach(el=> el.onclick = newKB);
  document.querySelectorAll('[data-action="new-user"]').forEach(el=> el.onclick = newUser);
  document.querySelectorAll('[data-action="edit-user"]').forEach(el=> el.onclick = ()=>editUser(+el.dataset.id));
  document.querySelectorAll('[data-action="reset-user"]').forEach(el=> el.onclick = ()=>resetUserPassword(+el.dataset.id));
  document.querySelectorAll('[data-action="delete-user"]').forEach(el=> el.onclick = ()=>deleteUser(+el.dataset.id));
  document.querySelectorAll('[data-action="user-template"]').forEach(el=> el.onclick = ()=>downloadExcel('/users/template','用户导入模板.xlsx'));
  document.querySelectorAll('[data-action="user-export"]').forEach(el=> el.onclick = ()=>downloadExcel('/users/export','IT服务台用户清单.xlsx'));
  document.querySelectorAll('[data-action="user-import"]').forEach(el=> el.onclick = ()=>$('#userExcelFile')?.click());
  const fileInput = $('#userExcelFile'); if (fileInput) fileInput.onchange = importUsers;
  document.querySelectorAll('[data-action="save-permission"]').forEach(el=> el.onclick = ()=>savePermissions(el.dataset.role));
  document.querySelectorAll('[data-action="data-backup"]').forEach(el=> el.onclick = ()=>dataActionModal('backup'));
  document.querySelectorAll('[data-action="data-export"]').forEach(el=> el.onclick = ()=>dataActionModal('export'));
  document.querySelectorAll('[data-action="data-import"]').forEach(el=> el.onclick = ()=>dataActionModal('import'));
  document.querySelectorAll('[data-action="data-init"]').forEach(el=> el.onclick = ()=>dataActionModal('initialize'));
  document.querySelectorAll('[data-action="data-clear"]').forEach(el=> el.onclick = ()=>dataActionModal('clear'));
  document.querySelectorAll('[data-action="kpi-scope"]').forEach(el=> el.onclick = ()=>{ state.kpiScope = el.dataset.scope; state.kpiAgent = ''; renderPage(); });
  const kpiAgentSel = $('#kpiAgentSel'); if (kpiAgentSel) kpiAgentSel.onchange = ()=>{ state.kpiScope = kpiAgentSel.value ? 'agent' : 'personal'; state.kpiAgent = kpiAgentSel.value; renderPage(); };
  document.querySelectorAll('[data-action="kpi-export"]').forEach(el=> el.onclick = exportAgentsKPI);
  const feedbackAgentSel = $('#feedbackAgentSel'); if (feedbackAgentSel) feedbackAgentSel.onchange = ()=>{ state.feedbackAgent = feedbackAgentSel.value; };
  document.querySelectorAll('[data-action="feedback-export"]').forEach(el=> el.onclick = exportFeedbackQuality);
  document.querySelectorAll('[data-action="change-password"]').forEach(el=> el.onclick = changePassword);
  document.querySelectorAll('[data-action="kb-view"]').forEach(el=> el.onclick = ()=>viewKB(+el.dataset.id));
  document.querySelectorAll('[data-action="set-role"]').forEach(el=> el.onclick = ()=>setRole(el.dataset.role));
  const refresh = $('[data-action="refresh"]'); if (refresh) refresh.onclick = async ()=>{ await refreshData(); renderPage(); toast('数据已刷新','ok'); };
  ['fSearch','fStatus','fPriority','fType'].forEach(id=>{ const el=$('#'+id); if(el) el.oninput=renderTicketRows; if(el) el.onchange=renderTicketRows; });
  renderTicketRows();
  ['olSearch','olUser','olModule','olAction'].forEach(id=>{ const el=$('#'+id); if(el) el.oninput=renderOpLogRows; if(el) el.onchange=renderOpLogRows; });
  renderOpLogRows();
  const kbSearch = $('#kbSearch'); if (kbSearch) kbSearch.oninput = () => {
    const q = kbSearch.value.trim().toLowerCase();
    $('#kbList').innerHTML = kbCards(state.kb.filter(a=>[a.title,a.category,a.tags,a.content].join(' ').toLowerCase().includes(q)));
    document.querySelectorAll('[data-action="kb-view"]').forEach(el=> el.onclick = ()=>viewKB(+el.dataset.id));
  };
}

/* ---------------- 启动 ---------------- */
$('#loginBtn').onclick = doLogin;
$('#logoutBtn').onclick = doLogout;
document.querySelectorAll('.nav-item').forEach(b=> b.onclick = ()=>navigate(b.dataset.view));
$('#menuToggle').onclick = ()=> document.querySelector('.sidebar').classList.toggle('open');
$('#loginPass').addEventListener('keydown', (e)=>{ if (e.key === 'Enter') doLogin(); });
restoreAuth();
