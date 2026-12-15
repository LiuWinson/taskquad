<script setup lang="ts">
import { computed } from 'vue';
import type { Task } from '../types';
import { quadrantOf } from '../types';
import {
  formatDisplayTime,
  formatPlanRange,
  isOverdue,
  isToday,
  repeatLabel,
  repeatRuleLabel,
  repeatSpecOf,
} from '../time';

const props = defineProps<{
  tasks: Task[];
  loading: boolean;
  /** 当前"今天"（用于周期任务的按天完成状态） */
  todayKey: string;
}>();

const emit = defineEmits<{
  toggle: [task: Task];
  edit: [task: Task];
  add: [];
}>();

/** 周期任务显示"今天"是否已完成；普通任务看本体 */
function doneToday(t: Task): boolean {
  if (t.repeat && t.repeat !== 'none') {
    const occ = (t.occurrences || {})[props.todayKey] || {};
    return !!occ.completed;
  }
  return t.completed;
}

/** 周期规则标签：显式规则优先，其次计划块基准日 */
function ruleLabel(t: Task): string {
  if (!t.repeat || t.repeat === 'none') return '';
  const explicit = repeatRuleLabel(t.repeat, repeatSpecOf(t));
  if (repeatSpecOf(t)) return explicit;
  return repeatLabel(t.repeat);
}

interface Group {
  label: string;
  items: Task[];
}

const groups = computed<Group[]>(() => {
  const overdue: Task[] = [];
  const today: Task[] = [];
  const future: Task[] = [];
  const none: Task[] = [];

  for (const t of props.tasks) {
    if (t.completed) continue;
    if (!t.dueAt) none.push(t);
    else if (isOverdue(t.dueAt)) overdue.push(t);
    else if (isToday(t.dueAt)) today.push(t);
    else future.push(t);
  }

  return [
    { label: '已逾期', items: overdue },
    { label: '今天', items: today },
    { label: '未来', items: future },
    { label: '无日期', items: none },
  ];
});

const isEmpty = computed(() => groups.value.every((g) => g.items.length === 0));
</script>

<template>
  <div class="list-view">
    <div class="list-toolbar">
      <button class="primary-btn" @click="emit('add')">+ 新建任务</button>
    </div>

    <div v-if="loading && tasks.length === 0" class="loading-wrap">
      <div class="spinner"></div>
      <span>加载中…</span>
    </div>

    <div v-else-if="isEmpty" class="list-card">
      <div class="empty">
        <span class="empty-icon">🗒️</span>
        <span class="empty-text">暂无未完成任务</span>
        <span class="empty-hint">点击右上角「新建任务」开始安排</span>
      </div>
    </div>

    <div v-else class="list-card">
      <template v-for="group in groups" :key="group.label">
        <h3 v-if="group.items.length" class="group-head">{{ group.label }}</h3>
        <ul v-if="group.items.length">
          <li v-for="t in group.items" :key="t.id" class="task-row">
            <label class="checkbox" title="标记完成">
              <input
                type="checkbox"
                :checked="doneToday(t)"
                @change="emit('toggle', t)"
              />
              <span class="checkbox-box"></span>
            </label>
            <span class="task-title" @click="emit('edit', t)">{{ t.title }}</span>
            <span
              v-if="t.progressNote"
              class="progress-chip"
              :title="`进展：${t.progressNote}`"
              >📝 {{ t.progressNote }}</span
            >
            <div class="task-meta">
              <span
                class="qtag"
                :style="{
                  color: quadrantOf(t.quadrant).color,
                  borderColor: quadrantOf(t.quadrant).color,
                  background: quadrantOf(t.quadrant).color + '14',
                }"
              >
                {{ quadrantOf(t.quadrant).label }}
              </span>
              <span
                v-if="t.repeat && t.repeat !== 'none' && !t.planDate"
                class="plan-chip repeat-chip"
                :title="`周期任务：${ruleLabel(t)}（按天完成，不会归档）`"
                >🔁 {{ ruleLabel(t) }}</span
              >
              <span
                v-if="t.planDate"
                class="plan-chip"
                :title="`已安排计划：${formatPlanRange(t)}${ruleLabel(t) ? ' · 循环：' + ruleLabel(t) : ''}`"
                >{{ t.repeat && t.repeat !== 'none' ? '🔁' : '📅' }} {{ formatPlanRange(t) }}<template
                  v-if="ruleLabel(t)"
                  > · {{ ruleLabel(t) }}</template
                ></span
              >
              <span
                v-if="t.dueAt"
                class="due-badge"
                :class="{ overdue: isOverdue(t.dueAt) }"
              >
                {{ formatDisplayTime(t.dueAt) }}
              </span>
              <span
                v-if="t.remindAt"
                class="bell"
                :title="`提醒：${formatDisplayTime(t.remindAt)}`"
                >🔔</span
              >
            </div>
          </li>
        </ul>
      </template>
    </div>
  </div>
</template>
