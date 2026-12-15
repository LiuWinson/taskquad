<script setup lang="ts">
import { ref, inject } from 'vue';
import type { QuadrantKey, Task } from '../types';
import { QUADRANTS } from '../types';
import type { TaskPayload } from '../api';
import {
  isoToLocalInput,
  localInputToIso,
  dateToLocalInput,
  pomodoroStats,
  WEEKDAY_LABELS,
} from '../time';
import type { RepeatType } from '../types';
import { useBackdropClose } from '../backdrop';

const props = defineProps<{
  task: Task | null;
  defaultQuadrant: QuadrantKey;
}>();

const emit = defineEmits<{
  close: [];
  save: [payload: TaskPayload];
  delete: [id: string];
  pomodoro: [];
}>();

const notify = inject<(message: string) => void>('notify', () => {});

const isEdit = props.task !== null;
const pomo = pomodoroStats(props.task?.pomodoros);
const backdrop = useBackdropClose(() => emit('close'));

const progressUpdatedText = (() => {
  const iso = props.task?.progressUpdatedAt;
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
})();

const title = ref(props.task?.title ?? '');
const note = ref(props.task?.note ?? '');
const progressNote = ref(props.task?.progressNote ?? '');
const quadrant = ref<QuadrantKey>(props.task?.quadrant ?? props.defaultQuadrant);
const dueAtLocal = ref(isoToLocalInput(props.task?.dueAt ?? null));
const remindAtLocal = ref(isoToLocalInput(props.task?.remindAt ?? null));

const QUICK_REMINDS = [
  { label: '截止前 5 分钟', ms: 5 * 60 * 1000 },
  { label: '截止前 15 分钟', ms: 15 * 60 * 1000 },
  { label: '截止前 1 小时', ms: 60 * 60 * 1000 },
  { label: '截止前 1 天', ms: 24 * 60 * 60 * 1000 },
];

function applyQuick(ms: number) {
  if (!dueAtLocal.value) return;
  const due = new Date(dueAtLocal.value);
  if (Number.isNaN(due.getTime())) return;
  remindAtLocal.value = dateToLocalInput(new Date(due.getTime() - ms));
}

// ---------- 周期（1.5.4）：周期任务到日子自动出现在「今日周期任务」 ----------
const repeatType = ref<RepeatType>(props.task?.repeat ?? 'none');
const repeatWeekday = ref<number>(props.task?.repeatWeekday ?? new Date().getDay());
const repeatDay = ref<number>(props.task?.repeatDay ?? new Date().getDate());
const repeatMonth = ref<number>(props.task?.repeatMonth ?? new Date().getMonth() + 1);

function save() {
  const trimmed = title.value.trim();
  if (!trimmed) {
    notify('标题不能为空');
    return;
  }
  const payload: TaskPayload = {
    title: trimmed,
    note: note.value,
    progressNote: progressNote.value,
    quadrant: quadrant.value,
    dueAt: localInputToIso(dueAtLocal.value),
    remindAt: localInputToIso(remindAtLocal.value),
    repeat: repeatType.value,
    repeatWeekday: repeatType.value === 'weekly' ? repeatWeekday.value : null,
    repeatDay:
      repeatType.value === 'monthly' || repeatType.value === 'quarterly' ? repeatDay.value : null,
    repeatMonth: repeatType.value === 'quarterly' ? repeatMonth.value : null,
  };
  emit('save', payload);
}
</script>

<template>
  <div
    class="modal-overlay"
    @mousedown="backdrop.onBackdropDown"
    @mouseup="backdrop.onBackdropUp"
  >
    <div class="modal">
      <div class="modal-head">
        <h2 class="modal-title">{{ isEdit ? '编辑任务' : '新建任务' }}</h2>
        <button class="modal-close" @click="emit('close')">×</button>
      </div>

      <div class="form">
        <div class="field">
          <label class="field-label" for="task-title"
            >标题<span class="req">*</span></label
          >
          <input
            id="task-title"
            v-model="title"
            class="input"
            type="text"
            placeholder="请输入任务标题"
            autofocus
          />
        </div>

        <div class="field">
          <label class="field-label" for="task-note">备注</label>
          <textarea
            id="task-note"
            v-model="note"
            class="textarea"
            placeholder="可选，补充说明"
          ></textarea>
        </div>

        <div class="field">
          <label class="field-label" for="task-progress">进展</label>
          <textarea
            id="task-progress"
            v-model="progressNote"
            class="textarea"
            placeholder="记录当前进展，例如：已完成初版方案，等同事反馈"
          ></textarea>
          <span class="field-hint">
            记录任务的当前进展（可随时编辑保存）；
            <template v-if="task && task.progressUpdatedAt">最近更新：{{ progressUpdatedText }}</template>
            <template v-else>尚未填写</template>
          </span>
        </div>

        <div class="field">
          <span class="field-label">四象限</span>
          <div class="quadrant-picker">
            <label
              v-for="q in QUADRANTS"
              :key="q.key"
              class="quad-option"
              :class="{ selected: quadrant === q.key }"
              :style="{
                '--q-color': q.color,
                borderColor: quadrant === q.key ? q.color : undefined,
              }"
            >
              <input
                type="radio"
                name="quadrant"
                :value="q.key"
                v-model="quadrant"
              />
              <span class="quad-dot" :style="{ background: q.color }"></span>
              {{ q.label }}
            </label>
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="task-due">需要完成时间</label>
          <input
            id="task-due"
            v-model="dueAtLocal"
            class="input"
            type="datetime-local"
          />
          <span class="field-hint">可留空</span>
        </div>

        <div class="field">
          <label class="field-label" for="task-remind">提醒时间</label>
          <input
            id="task-remind"
            v-model="remindAtLocal"
            class="input"
            type="datetime-local"
          />
          <div v-if="dueAtLocal" class="quick-btns">
            <button
              v-for="q in QUICK_REMINDS"
              :key="q.ms"
              class="quick-btn"
              type="button"
              @click="applyQuick(q.ms)"
            >
              {{ q.label }}
            </button>
          </div>
          <span class="field-hint">可留空；选择截止时间后可一键填充提醒</span>
        </div>

        <div class="field">
          <span class="field-label">周期（重复出现）</span>
          <div class="repeat-row">
            <select v-model="repeatType" class="input repeat-select">
              <option value="none">不循环</option>
              <option value="daily">每天</option>
              <option value="weekly">每周</option>
              <option value="monthly">每月</option>
              <option value="quarterly">每季度</option>
            </select>
            <select
              v-if="repeatType === 'weekly'"
              v-model.number="repeatWeekday"
              class="input repeat-select"
            >
              <option v-for="(label, idx) in WEEKDAY_LABELS" :key="idx" :value="idx">
                每{{ label }}
              </option>
            </select>
            <template v-else-if="repeatType === 'monthly'">
              <span class="repeat-inline">每月</span>
              <input v-model.number="repeatDay" class="input repeat-num" type="number" min="1" max="31" />
              <span class="repeat-inline">日</span>
            </template>
            <template v-else-if="repeatType === 'quarterly'">
              <span class="repeat-inline">每年</span>
              <select v-model.number="repeatMonth" class="input repeat-num">
                <option v-for="m in 12" :key="m" :value="m">{{ m }} 月</option>
              </select>
              <input v-model.number="repeatDay" class="input repeat-num" type="number" min="1" max="31" />
              <span class="repeat-inline">日起，每季度一次</span>
            </template>
          </div>
          <span class="field-hint">
            例：「每周 · 每周四」＝每周四都要做一次；到日子会自动出现在「每日计划 → 今日周期任务」，可按天勾选完成，任务持续出现、不会归档
          </span>
        </div>

        <div v-if="isEdit && task && !task.completed" class="field">
          <span class="field-label">番茄工作法</span>
          <div class="pomo-task-row">
            <span class="pomo-task-stats">
              🍅 已完成 {{ pomo.done }} 个 · 打断 {{ pomo.interrupted }} 次
              <template v-if="pomo.lastReason">（最近打断：{{ pomo.lastReason }}）</template>
            </span>
            <button class="btn btn-ghost pomo-start-btn" type="button" @click="emit('pomodoro')">
              🍅 开始番茄
            </button>
          </div>
          <span class="field-hint">番茄进行中可在顶部条查看倒计时；打断需填写原因，恢复后重新开始（时长可在「设置 → 番茄」调整）</span>
        </div>
      </div>

      <div class="modal-foot">
        <button
          v-if="isEdit"
          class="btn btn-danger delete-left"
          @click="emit('delete', props.task!.id)"
        >
          删除
        </button>
        <button class="btn btn-ghost" @click="emit('close')">取消</button>
        <button class="btn btn-primary" @click="save">保存</button>
      </div>
    </div>
  </div>
</template>
