'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const QUADRANTS = ['IU', 'IN', 'NU', 'NN'];
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'quarterly'];
const POMODORO_STATUS = ['running', 'completed', 'interrupted'];
const POMODORO_DEFAULT_MIN = 25;
const SCHEMA_VERSION = 1;
const MAX_BACKUPS = 30;

/** 本地日期 YYYY-MM-DD */
function todayLocalDate(d = new Date()) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 本地当天已过分钟数 0..1439 */
function nowLocalMinutes(d = new Date()) {
  return d.getHours() * 60 + d.getMinutes();
}

/** 计划时间必须是 0..1440 内 30 的倍数 */
function validSlotMinutes(v) {
  return Number.isInteger(v) && v >= 0 && v <= 1440 && v % 30 === 0;
}

function lastDayOfMonth(y, m) {
  return new Date(y, m + 1, 0).getDate();
}

/**
 * 循环任务规则匹配：anchorDate 为基准日（计划块循环使用），dateStr 是否命中
 * （monthly/quarterly 的日按目标月最后一天截断，如每月 31 日 → 2 月 28/29 日）
 *
 * 任务级周期（1.5.4）：传入 spec = { weekday, day, month } 时按显式规则匹配，不再依赖基准日：
 *   weekly    → spec.weekday（0=周日 … 6=周六）
 *   monthly   → spec.day（1..31，按月末截断）
 *   quarterly → spec.month（1..12）落在同季 + spec.day
 */
function matchesRepeatDate(anchorDate, repeat, dateStr, spec) {
  if (repeat === 'none') return false;
  const d = new Date(dateStr + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return false;

  if (spec && typeof spec === 'object') {
    const day = Number.isInteger(spec.day)
      ? spec.day
      : null;
    const clampDay = day == null ? null : Math.min(day, lastDayOfMonth(d.getFullYear(), d.getMonth()));
    switch (repeat) {
      case 'daily':
        return true;
      case 'weekly':
        return Number.isInteger(spec.weekday) && d.getDay() === spec.weekday;
      case 'monthly':
        return clampDay != null && d.getDate() === clampDay;
      case 'quarterly':
        return Number.isInteger(spec.month) &&
          d.getMonth() % 3 === (spec.month - 1) % 3 &&
          clampDay != null && d.getDate() === clampDay;
      default:
        return false;
    }
  }

  if (!anchorDate) return false;
  const a = new Date(anchorDate + 'T00:00:00');
  if (Number.isNaN(a.getTime())) return false;
  if (d.getTime() < a.getTime()) return false;
  const day = Math.min(a.getDate(), lastDayOfMonth(d.getFullYear(), d.getMonth()));
  switch (repeat) {
    case 'daily':
      return true;
    case 'weekly':
      return d.getDay() === a.getDay();
    case 'monthly':
      return d.getDate() === day;
    case 'quarterly':
      return d.getMonth() % 3 === a.getMonth() % 3 && d.getDate() === day;
    default:
      return false;
  }
}

/**
 * JSON 文件持久化存储。
 * 数据量级为个人任务清单，直接内存态 + 原子写盘即可。
 * 数据文件带 schemaVersion，升级版本时在 _load 中对旧数据做归一化迁移，
 * 旧版本数据永不丢失；每次启动还会先自动备份原始数据文件到 data/backups/。
 */
class TaskStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.tasksFile = path.join(dataDir, 'tasks.json');
    this.configFile = path.join(dataDir, 'config.json');
    this.tasks = [];
    this.config = { port: 8788 };
    this._load();
  }

  _backupIfChanged() {
    let raw = null;
    try {
      raw = fs.readFileSync(this.tasksFile, 'utf8');
    } catch (_) {
      return; // 首次运行：无文件可备份
    }
    const backupsDir = path.join(this.dataDir, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    // 与最近一次备份内容一致则跳过，避免每次重启都堆积
    let newest = null;
    try {
      const list = fs.readdirSync(backupsDir).filter((f) => /^tasks\.\d{4}-\d{2}-\d{2}T.*\.json$/.test(f)).sort();
      if (list.length) newest = list[list.length - 1];
    } catch (_) {}
    if (newest) {
      try {
        if (fs.readFileSync(path.join(backupsDir, newest), 'utf8') === raw) return;
      } catch (_) {}
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(backupsDir, `tasks.${stamp}.json`), raw, 'utf8');
    // 只保留最近 MAX_BACKUPS 份
    try {
      const list = fs.readdirSync(backupsDir).filter((f) => /^tasks\.\d{4}-\d{2}-\d{2}T.*\.json$/.test(f)).sort();
      while (list.length > MAX_BACKUPS) {
        const old = list.shift();
        fs.unlinkSync(path.join(backupsDir, old));
      }
    } catch (_) {}
  }

  /** 报告风格 Skill：自定义文本或空（空表示使用默认 Skill） */
  getReportSkill() {
    return typeof this.config.reportSkill === 'string' ? this.config.reportSkill : '';
  }

  setReportSkill(skill) {
    const s = skill == null ? '' : String(skill);
    const trimmed = s.trim().slice(0, 4000);
    if (trimmed) this.config.reportSkill = trimmed;
    else delete this.config.reportSkill;
    this.saveConfig();
    return this.getReportSkill();
  }

  /** 番茄时长配置（工作时间 / 短休息 / 长休息 / 几个番茄后长休息） */
  getPomodoroConfig() {
    const c = this.config.pomodoro || {};
    const norm = (v, min, max, def) =>
      (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : def);
    return {
      workMin: norm(c.workMin, 5, 120, 25),
      breakMin: norm(c.breakMin, 1, 60, 5),
      longBreakMin: norm(c.longBreakMin, 1, 120, 15),
      longBreakEvery: norm(c.longBreakEvery, 1, 12, 4),
    };
  }

  setPomodoroConfig(patch) {
    const cur = this.getPomodoroConfig();
    const num = (v, min, max, name) => {
      if (v == null) return undefined;
      const n = Number(v);
      if (!Number.isFinite(n) || n < min || n > max) {
        throw new Error(name + ' 需在 ' + min + '-' + max + ' 之间');
      }
      return Math.round(n);
    };
    const next = {
      workMin: num(patch.workMin, 5, 120, '工作时间') ?? cur.workMin,
      breakMin: num(patch.breakMin, 1, 60, '休息时间') ?? cur.breakMin,
      longBreakMin: num(patch.longBreakMin, 1, 120, '大休息时间') ?? cur.longBreakMin,
      longBreakEvery: num(patch.longBreakEvery, 1, 12, '几个番茄后大休息') ?? cur.longBreakEvery,
    };
    this.config.pomodoro = next;
    this.saveConfig();
    return next;
  }

  /** 恢复番茄设置为内置默认值（清空自定义） */
  resetPomodoroConfig() {
    delete this.config.pomodoro;
    this.saveConfig();
    return this.getPomodoroConfig();
  }

  _load() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this._backupIfChanged();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.tasksFile, 'utf8'));
      if (Array.isArray(parsed.tasks)) this.tasks = parsed.tasks;
    } catch (_) {
      /* 首次运行或文件损坏：保持空列表 */
    }
    this._normalizeTasks();
    try {
      this.config = Object.assign({ port: 8788 }, JSON.parse(fs.readFileSync(this.configFile, 'utf8')));
    } catch (e) {
      /* 配置文件存在但无法解析：先另存一份损坏副本（绝不静默丢弃用户配置），再回落默认值 */
      if (fs.existsSync(this.configFile)) {
        try {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          fs.copyFileSync(this.configFile, path.join(this.dataDir, `config.corrupt.${stamp}.json`));
          console.error('[store] config.json 解析失败，已另存 config.corrupt.*.json，本次使用默认配置:', e.message);
        } catch (_) {
          /* 备份失败也不阻断启动 */
        }
      }
    }
  }

  /** 旧版本数据迁移：补齐缺失字段，保证旧数据在新版本可用 */
  _normalizeTasks() {
    const now = Date.now();
    for (const t of this.tasks) {
      if (typeof t.order !== 'number' || !Number.isFinite(t.order)) {
        const ts = Date.parse(t.createdAt || '');
        t.order = Number.isFinite(ts) ? ts : now;
      }
      if (typeof t.note !== 'string') t.note = t.note == null ? '' : String(t.note);
      // 任务进展（1.5.5 新增）：自由文本 + 更新时间
      if (typeof t.progressNote !== 'string') t.progressNote = t.progressNote == null ? '' : String(t.progressNote);
      if (t.progressNote.length > 4000) t.progressNote = t.progressNote.slice(0, 4000);
      if (typeof t.progressUpdatedAt !== 'string') t.progressUpdatedAt = null;
      if (typeof t.remindedAt !== 'string') t.remindedAt = null;
      if (t.completed && !t.completedAt) t.completedAt = new Date().toISOString();
      // 每日计划字段（1.2.0 新增）：旧数据补默认值
      if (typeof t.planDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(t.planDate)) t.planDate = null;
      if (!validSlotMinutes(t.planStart)) t.planStart = null;
      if (!validSlotMinutes(t.planEnd)) t.planEnd = null;
      if (typeof t.planStart === 'number' && typeof t.planEnd === 'number' && t.planStart >= t.planEnd) {
        t.planStart = null;
        t.planEnd = null;
      }
      if (t.planDate == null) {
        t.planStart = null;
        t.planEnd = null;
        t.planProgress = null;
        t.planEndNotified = false;
      }
      if (typeof t.planProgress !== 'number' || !Number.isFinite(t.planProgress)) t.planProgress = null;
      else t.planProgress = Math.max(0, Math.min(100, Math.round(t.planProgress)));
      if (typeof t.planEndNotified !== 'boolean') t.planEndNotified = false;
      // 循环任务字段（1.3.0 新增）：旧数据补默认值
      if (!REPEATS.includes(t.repeat)) t.repeat = 'none';
      // 任务级周期规则（1.5.4 新增）：每周几 / 每月几日 / 每季度某月某日
      if (!Number.isInteger(t.repeatWeekday) || t.repeatWeekday < 0 || t.repeatWeekday > 6) {
        t.repeatWeekday = null;
      }
      if (!Number.isInteger(t.repeatDay) || t.repeatDay < 1 || t.repeatDay > 31) t.repeatDay = null;
      if (!Number.isInteger(t.repeatMonth) || t.repeatMonth < 1 || t.repeatMonth > 12) {
        t.repeatMonth = null;
      }
      if (t.repeat === 'none') {
        t.repeatWeekday = null;
        t.repeatDay = null;
        t.repeatMonth = null;
      }
      if (typeof t.occurrences !== 'object' || t.occurrences == null || Array.isArray(t.occurrences)) {
        t.occurrences = {};
      }
      for (const d of Object.keys(t.occurrences)) {
        const occ = t.occurrences[d];
        if (typeof occ !== 'object' || occ == null) {
          delete t.occurrences[d];
          continue;
        }
        if (typeof occ.completed !== 'boolean') delete occ.completed;
        if (typeof occ.progress === 'number' && Number.isFinite(occ.progress)) {
          occ.progress = Math.max(0, Math.min(100, Math.round(occ.progress)));
        } else {
          delete occ.progress;
        }
        if (typeof occ.notified !== 'boolean') delete occ.notified;
      }
      if (!t.id || !t.title || !QUADRANTS.includes(t.quadrant)) {
        // 极端异常记录：补最小可用字段，不丢数据
        t.id = t.id || crypto.randomUUID();
        t.title = t.title || '（未命名任务）';
        t.quadrant = QUADRANTS.includes(t.quadrant) ? t.quadrant : 'NN';
      }
      // 番茄记录字段（1.4.0 新增）：旧数据补空数组，逐条校正
      if (!Array.isArray(t.pomodoros)) t.pomodoros = [];
      t.pomodoros = t.pomodoros.filter((p) => p && typeof p === 'object' && typeof p.startAt === 'string');
      for (const p of t.pomodoros) {
        p.id = p.id || crypto.randomUUID();
        if (!POMODORO_STATUS.includes(p.status)) p.status = 'completed';
        if (typeof p.plannedMin !== 'number' || !Number.isFinite(p.plannedMin)) p.plannedMin = POMODORO_DEFAULT_MIN;
        p.plannedMin = Math.max(5, Math.min(180, Math.round(p.plannedMin)));
        if (p.endAt !== null && typeof p.endAt !== 'string') p.endAt = null;
        if (p.reason !== null && typeof p.reason !== 'string') p.reason = null;
        if (p.status === 'running' && p.endAt) p.status = 'completed';
        if (p.status !== 'running' && !p.endAt) p.endAt = p.startAt;
      }
    }
  }

  _save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.tasksFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: SCHEMA_VERSION, tasks: this.tasks }, null, 2), 'utf8');
    fs.renameSync(tmp, this.tasksFile);
  }

  saveConfig() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.configFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
    fs.renameSync(tmp, this.configFile);
  }

  get(id) {
    return this.tasks.find((t) => t.id === id) || null;
  }

  /**
   * 排序：未完成在前（dueAt 升序，null 最后按 createdAt 降序），已完成在后（completedAt 降序）。
   */
  listSorted() {
    return [...this.tasks].sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      if (!a.completed) {
        if (a.dueAt && b.dueAt) return new Date(a.dueAt) - new Date(b.dueAt);
        if (a.dueAt && !b.dueAt) return -1;
        if (!a.dueAt && b.dueAt) return 1;
        return new Date(b.createdAt) - new Date(a.createdAt);
      }
      return new Date(b.completedAt || 0) - new Date(a.completedAt || 0);
    });
  }

  create({ title, note, quadrant, dueAt, remindAt, progressNote }) {
    const now = new Date().toISOString();
    const task = {
      id: crypto.randomUUID(),
      title: String(title).trim(),
      note: note ? String(note) : '',
      progressNote: progressNote ? String(progressNote).slice(0, 4000) : '',
      progressUpdatedAt: progressNote ? now : null,
      quadrant,
      dueAt: dueAt || null,
      remindAt: remindAt || null,
      completed: false,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      remindedAt: null,
      order: Date.now(),
      planDate: null,
      planStart: null,
      planEnd: null,
      planProgress: null,
      planEndNotified: false,
      repeat: 'none',
      repeatWeekday: null,
      repeatDay: null,
      repeatMonth: null,
      occurrences: {},
      pomodoros: [],
    };
    this.tasks.push(task);
    this._save();
    return task;
  }

  /** 全局是否有进行中的番茄（番茄是专注会话，同时只允许一个） */
  findRunningPomodoro() {
    for (const t of this.tasks) {
      for (const p of t.pomodoros || []) {
        if (p.status === 'running') return { task: t, record: p };
      }
    }
    return null;
  }

  /** 开始一个新的番茄（若已有进行中的番茄则抛 CONFLICT）；默认时长取配置的工作时间 */
  startPomodoro(id, plannedMin) {
    const running = this.findRunningPomodoro();
    if (running) {
      const err = new Error(`已有进行中的番茄：「${running.task.title}」，请先完成或打断`);
      err.code = 'CONFLICT';
      throw err;
    }
    const task = this.get(id);
    if (!task) return null;
    const cfg = this.getPomodoroConfig();
    const n = plannedMin == null ? cfg.workMin : Number(plannedMin);
    if (!Number.isFinite(n) || n < 5 || n > 180) throw new Error('番茄时长需在 5-180 分钟之间');
    if (!Array.isArray(task.pomodoros)) task.pomodoros = [];
    task.pomodoros.push({
      id: crypto.randomUUID(),
      startAt: new Date().toISOString(),
      endAt: null,
      plannedMin: Math.round(n),
      status: 'running',
      reason: null,
    });
    task.updatedAt = new Date().toISOString();
    this._save();
    return task;
  }

  /** 完成当前番茄（记录完整完成） */
  completePomodoro(id) {
    const task = this.get(id);
    if (!task) return null;
    const rec = (task.pomodoros || []).find((p) => p.status === 'running');
    if (!rec) throw new Error('该任务没有进行中的番茄');
    rec.status = 'completed';
    rec.endAt = new Date().toISOString();
    task.updatedAt = new Date().toISOString();
    this._save();
    return task;
  }

  /** 打断当前番茄：必须写清打断原因；之后重新开始会生成新的番茄记录 */
  interruptPomodoro(id, reason) {
    const r = String(reason == null ? '' : reason).trim();
    if (!r) throw new Error('请填写打断原因');
    const task = this.get(id);
    if (!task) return null;
    const rec = (task.pomodoros || []).find((p) => p.status === 'running');
    if (!rec) throw new Error('该任务没有进行中的番茄');
    rec.status = 'interrupted';
    rec.endAt = new Date().toISOString();
    rec.reason = r.slice(0, 200);
    task.updatedAt = new Date().toISOString();
    this._save();
    return task;
  }

  /** 调度器用：到点的番茄自动完结（endAt = startAt + plannedMin） */
  autoCompletePomodoros(nowMs = Date.now()) {
    const done = [];
    let changed = false;
    for (const t of this.tasks) {
      for (const p of t.pomodoros || []) {
        if (p.status !== 'running') continue;
        const startMs = Date.parse(p.startAt);
        if (!Number.isFinite(startMs)) continue;
        if (nowMs >= startMs + p.plannedMin * 60000) {
          p.status = 'completed';
          p.endAt = new Date(startMs + p.plannedMin * 60000).toISOString();
          t.updatedAt = new Date().toISOString();
          changed = true;
          done.push(t);
        }
      }
    }
    if (changed) this._save();
    return done;
  }

  /** 计划字段变更时重置反馈与通知状态 */
  _planChanged(task, oldDate, oldStart, oldEnd) {
    if (task.planDate !== oldDate || task.planStart !== oldStart || task.planEnd !== oldEnd) {
      task.planProgress = null;
      task.planEndNotified = false;
    }
  }

  update(id, patch) {
    const task = this.get(id);
    if (!task) return null;
    const allowed = ['title', 'note', 'progressNote', 'quadrant', 'dueAt', 'remindAt', 'completed', 'order',
      'planDate', 'planStart', 'planEnd', 'planProgress', 'repeat',
      'repeatWeekday', 'repeatDay', 'repeatMonth',
      'occurrenceDate', 'occurrenceCompleted', 'occurrenceProgress', 'occurrenceNotified'];
    const oldDate = task.planDate;
    const oldStart = task.planStart;
    const oldEnd = task.planEnd;

    // 循环字段与当日完成记录预校验
    let propRepeat = 'repeat' in patch ? patch.repeat : task.repeat;
    if (!REPEATS.includes(propRepeat)) throw new Error('无效的循环类型');
    const occDate = 'occurrenceDate' in patch ? patch.occurrenceDate : null;
    if (occDate != null) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(occDate))) throw new Error('无效的完成记录日期');
    }
    let propOccCompleted = 'occurrenceCompleted' in patch ? !!patch.occurrenceCompleted : null;
    let propOccProgress = 'occurrenceProgress' in patch ? patch.occurrenceProgress : undefined;
    if (propOccProgress != null) {
      propOccProgress = Number(propOccProgress);
      if (!Number.isFinite(propOccProgress) || propOccProgress < 0 || propOccProgress > 100) {
        throw new Error('完成百分比必须在 0-100 之间');
      }
      propOccProgress = Math.round(propOccProgress);
    }
    const propOccNotified = 'occurrenceNotified' in patch ? !!patch.occurrenceNotified : null;

    // 计划字段整体预校验（开始/结束同时提交时按新值成对校验，避免"拖动整体调整"被旧值误判）
    const clearPlan = 'planDate' in patch && patch.planDate == null;
    const propDate = clearPlan ? null : ('planDate' in patch ? String(patch.planDate) : task.planDate);
    if (propDate != null && !/^\d{4}-\d{2}-\d{2}$/.test(propDate)) throw new Error('无效的计划日期');
    let propStart = clearPlan ? null : ('planStart' in patch ? patch.planStart : task.planStart);
    let propEnd = clearPlan ? null : ('planEnd' in patch ? patch.planEnd : task.planEnd);
    if (propStart != null) {
      propStart = Number(propStart);
      if (!validSlotMinutes(propStart)) throw new Error('计划开始时间必须是 30 分钟的整数倍');
    }
    if (propEnd != null) {
      propEnd = Number(propEnd);
      if (!validSlotMinutes(propEnd)) throw new Error('计划结束时间必须是 30 分钟的整数倍');
    }
    if (propStart != null && propEnd != null && propStart >= propEnd) {
      throw new Error('开始时间必须早于结束时间');
    }
    let propProgress = 'planProgress' in patch ? patch.planProgress : task.planProgress;
    if (propProgress != null) {
      propProgress = Number(propProgress);
      if (!Number.isFinite(propProgress) || propProgress < 0 || propProgress > 100) {
        throw new Error('完成百分比必须在 0-100 之间');
      }
      propProgress = Math.round(propProgress);
    }

    // 任务级周期规则预校验（1.5.4）：必须在赋值之前完成，避免"被拒绝的请求污染内存状态"
    const repeatNone = propRepeat === 'none';
    const normSpec = (key, min, max, name) => {
      if (repeatNone) return null;
      const raw = key in patch ? patch[key] : task[key];
      if (raw == null) return null;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < min || n > max) {
        throw new Error(name);
      }
      return n;
    };
    const propWeekday = normSpec('repeatWeekday', 0, 6, '周期星期需在 0-6 之间（0=周日）');
    const propDay = normSpec('repeatDay', 1, 31, '周期日期需在 1-31 之间');
    const propMonth = normSpec('repeatMonth', 1, 12, '周期月份需在 1-12 之间');
    if (!repeatNone && propDate == null) {
      if (propRepeat === 'weekly' && propWeekday == null) {
        throw new Error('每周周期需要选择星期几');
      }
      if ((propRepeat === 'monthly' || propRepeat === 'quarterly') && propDay == null) {
        throw new Error('每月/每季度周期需要选择日期');
      }
      if (propRepeat === 'quarterly' && propMonth == null) {
        throw new Error('每季度周期需要选择起始月份');
      }
    }

    for (const key of allowed) {
      if (!(key in patch)) continue;
      const value = patch[key];
      if (key === 'title') {
        if (!value || !String(value).trim()) throw new Error('标题不能为空');
        task.title = String(value).trim();
      } else if (key === 'note') {
        task.note = value == null ? '' : String(value);
      } else if (key === 'progressNote') {
        const next = value == null ? '' : String(value).slice(0, 4000);
        if (next !== task.progressNote) {
          task.progressNote = next;
          task.progressUpdatedAt = next ? new Date().toISOString() : null;
        }
      } else if (key === 'quadrant') {
        if (!QUADRANTS.includes(value)) throw new Error('无效的四象限标签');
        task.quadrant = value;
      } else if (key === 'dueAt') {
        task.dueAt = value || null;
      } else if (key === 'remindAt') {
        const next = value || null;
        if (next !== task.remindAt) task.remindedAt = null; // 提醒时间变化后允许再次提醒
        task.remindAt = next;
      } else if (key === 'completed') {
        task.completed = !!value;
        task.completedAt = value ? new Date().toISOString() : null;
      } else if (key === 'order') {
        const n = Number(value);
        if (!Number.isFinite(n)) throw new Error('无效的排序值');
        task.order = n;
      } else if (key === 'planDate') {
        task.planDate = propDate;
      } else if (key === 'planStart') {
        task.planStart = propStart;
        if (task.planStart != null && !task.planDate) task.planDate = todayLocalDate();
      } else if (key === 'planEnd') {
        task.planEnd = propEnd;
        if (task.planEnd != null && !task.planDate) task.planDate = todayLocalDate();
      } else if (key === 'planProgress') {
        task.planProgress = propProgress;
      } else if (key === 'repeat') {
        task.repeat = propRepeat;
      } else if (key === 'repeatWeekday') {
        task.repeatWeekday = propWeekday;
      } else if (key === 'repeatDay') {
        task.repeatDay = propDay;
      } else if (key === 'repeatMonth') {
        task.repeatMonth = propMonth;
      } else if (key === 'occurrenceDate') {
        if (occDate != null) {
          if (!task.occurrences || typeof task.occurrences !== 'object') task.occurrences = {};
          if (!task.occurrences[occDate]) task.occurrences[occDate] = {};
        }
      } else if (key === 'occurrenceCompleted') {
        if (occDate != null) task.occurrences[occDate].completed = propOccCompleted;
      } else if (key === 'occurrenceProgress') {
        if (occDate != null) {
          if (propOccProgress == null) delete task.occurrences[occDate].progress;
          else task.occurrences[occDate].progress = propOccProgress;
        }
      } else if (key === 'occurrenceNotified') {
        if (occDate != null) task.occurrences[occDate].notified = propOccNotified;
      }
    }
    if (clearPlan) {
      task.planDate = null;
      task.planStart = null;
      task.planEnd = null;
      task.planProgress = null;
      task.planEndNotified = false;
    }
    // 取消循环时清空周期规则（校验已在赋值前完成）
    if (task.repeat === 'none') {
      task.repeatWeekday = null;
      task.repeatDay = null;
      task.repeatMonth = null;
    }
    this._planChanged(task, oldDate, oldStart, oldEnd);
    task.updatedAt = new Date().toISOString();
    this._save();
    return task;
  }

  remove(id) {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx < 0) return false;
    this.tasks.splice(idx, 1);
    this._save();
    return true;
  }

  markReminded(id, remindAt) {
    const task = this.get(id);
    if (!task) return;
    task.remindedAt = remindAt;
    task.updatedAt = new Date().toISOString();
    this._save();
  }

  markPlanEndNotified(id) {
    const task = this.get(id);
    if (!task) return;
    task.planEndNotified = true;
    task.updatedAt = new Date().toISOString();
    this._save();
  }

  /** 循环任务：标记某天的"计划结束待反馈"通知已发 */
  markOccurrenceNotified(id, date) {
    const task = this.get(id);
    if (!task) return;
    if (!task.occurrences || typeof task.occurrences !== 'object') task.occurrences = {};
    if (!task.occurrences[date]) task.occurrences[date] = {};
    task.occurrences[date].notified = true;
    task.updatedAt = new Date().toISOString();
    this._save();
  }

  /** 指定周期内已完成的任务（按 completedAt 降序） */
  archive(period) {
    const now = new Date();
    const start = new Date(now);
    if (period === 'month') {
      start.setDate(1);
    } else if (period === 'quarter') {
      const q = Math.floor(start.getMonth() / 3) * 3;
      start.setMonth(q, 1);
    } else {
      // week：本周一 00:00:00
      const day = start.getDay() === 0 ? 7 : start.getDay();
      start.setDate(start.getDate() - day + 1);
    }
    start.setHours(0, 0, 0, 0);
    const list = this.tasks
      .filter((t) => t.completed && t.completedAt && new Date(t.completedAt) >= start)
      .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));
    return { period: ['week', 'month', 'quarter'].includes(period) ? period : 'week', start: start.toISOString(), end: now.toISOString(), tasks: list };
  }
}

module.exports = { TaskStore, QUADRANTS, REPEATS, todayLocalDate, nowLocalMinutes, validSlotMinutes, matchesRepeatDate };
