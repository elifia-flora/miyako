/**
 * 详情面板的就地编辑逻辑：双击进入编辑、草稿、词表补全、键盘处理、保存。
 *
 * 从 App.vue 整组搬出来（第二步拆分）。只依赖传入的当前曲目、详情、作品清单、
 * 提示消息、保存后回调以及主进程 API；模板一行没改，直接解构返回的同名变量。
 */
import { nextTick, ref, watch, type Ref } from 'vue';
import { locale, t } from '../i18n';
import { entryIdOf, entryLabel, genreLabel, genreNameOf, moodDisplay, moodIdOf } from '../vocabLabels';
import { tempoLabel } from '../movementLabels';
import { displayTitleOf } from '../titleTemplate';
import { PERIODS, periodLabel } from '@shared/search.js';
import { applyVariable, suggestVariables } from '@shared/templateSuggest.js';
import { insertText, pickMode } from '@shared/suggest.js';
import { matchPresets } from '../titlePresets';
import { isComposing } from '../ime';

export type EditField =
  | 'title'
  | 'subtitle'
  | 'aliases'
  | 'moods'
  | 'period'
  | 'genre'
  | 'compositionType'
  | 'form'
  | 'formNumber'
  | 'opusNumber'
  | 'subType'
  | 'tempoTerm'
  | 'album'
  | 'albumNo'
  | 'work'
  | 'movementNo'
  | 'meter'
  | 'bpm'
  | 'keys'
  | 'instrumentationAbstract'
  | `credit:${string}`;

export type DetailEditOptions = {
  /** 当前选中曲目 id（保存时按它更新） */
  trackId: Ref<string | null>;
  /** 当前详情（保存成功后原地替换成主进程返回的完整详情） */
  detail: Ref<any>;
  /** 所属作品的显示标题（「所属作品」进入编辑时的初值） */
  workText: Ref<string>;
  /** 所属作品候选清单（保存时新建作品后刷新） */
  workOptions: Ref<any[]>;
  /** 底部提示消息（App 的 message ref） */
  message: Ref<any>;
  /** 主进程 API（传入而不是在模块里读 window.api，方便单测替换） */
  api: any;
  /** 填了查不到的作品名时问「是 / 否 / 取消」 */
  askNewWork: (name: string) => Promise<'yes' | 'no' | 'cancel'>;
  /** 保存成功后刷新列表里的曲名 / 拍号 / 调性 / 时期 */
  loadRows: (opts?: { autoSelect?: boolean }) => Promise<any>;
};

export function useDetailEdit(opts: DetailEditOptions) {
  const { trackId, detail, workText, workOptions, message, api, askNewWork, loadRows } = opts;

/* ---- 详情面板的就地编辑（双击值 → 输入框 → Enter/失焦保存） ----
 *
 * 为什么双击而不是常驻输入框：详情面板首先是「读」的地方，
 * 满屏 input 会把 15px 的标题、调性链、制作名单压成一张表单。
 * 双击是明确的「我要改这一项」，改完立刻回到只读，版式不跳。
 *
 * 哪些字段可改，由 TrackPatch 决定（见 shared/types.ts）：
 * 标题 / 附注 / 别名 / 情绪 / 时期 / 拍号 / 速度 / 调性链 / 制作名单 / 编制摘要。
 */


const editField = ref<EditField | null>(null);
const editDraft = ref('');
const editSaving = ref(false);
const editInputEl = ref<HTMLInputElement | null>(null);
/**
 * 详情里所有可编辑字段共用一个 ref 名。Vue 在**多个同名 ref** 同时存在于模板时
 * 会把它收成数组（新增作品编号 / 子体裁四行之后冒烟撞到了 `focus is not a function`）。
 * 这里统一取「第一个还活着的元素」，调用处不再关心它是单个还是数组。
 */
function editInput(): HTMLInputElement | null {
  const v = editInputEl.value as unknown;
  if (Array.isArray(v)) return (v.find(Boolean) as HTMLInputElement) ?? null;
  return (v as HTMLInputElement) ?? null;
}
/** Esc 取消后 input 还会 blur 一次，别让那次 blur 把原值又提交一遍 */
let editCancelled = false;

/** 进入编辑态时的初始文本：界面看到什么就编辑什么，不做隐藏格式 */
function fieldValue(field: EditField): string {
  const d = detail.value;
  if (!d) return '';
  switch (field) {
    case 'title':
      return d.title ?? '';
    case 'subtitle':
      return d.subtitle ?? '';
    case 'aliases':
      return (d.aliases ?? []).join(' / ');
    case 'moods':
      // 编辑的是中文标签（怀旧 / 神秘），保存时再按词表翻回英文枚举
      return (d.moods ?? []).map((m: string) => moodDisplay(m, locale.value)).join(', ');
    case 'period':
      // 编辑的是「浪漫主义」这种显示名，保存时再翻回 romantic
      return d.period ? periodLabel(d.period, locale.value) : '';
    case 'genre':
      // 编辑的是「爵士」这种显示名，保存时再翻回词条 name（Jazz）
      return genreLabel(d.genre, locale.value);
    case 'compositionType':
      // 同上：编辑显示名，保存时翻回词条 id（symphony）
      return entryLabel('composition_type', d.compositionType, locale.value);
    case 'form':
      return entryLabel('form', d.form, locale.value);
    case 'formNumber':
      return d.formNumber ?? '';
    case 'opusNumber':
      // 编辑时显示档案里的原值（N/A 就是 N/A），「不适用」只是中文界面的读法
      return d.opusNumber ?? '';
    case 'subType':
      return entryLabel('composition_type', d.subType, locale.value);
    case 'tempoTerm':
      return tempoLabel(d.tempoTerm, locale.value);
    case 'album':
      return d.album ?? '';
    case 'albumNo':
      return d.albumTrackNo == null ? '' : String(d.albumTrackNo);
    case 'work':
      return workText.value;
    case 'movementNo':
      return d.movementNo == null ? '' : String(d.movementNo);
    case 'meter':
      // 未标注 = 空串，编辑框里是空的；placeholder 仍提示「如 4/4」
      return d.meter ?? '';
    case 'bpm':
      return d.bpm == null ? '' : String(d.bpm);
    case 'keys':
      return (d.keys ?? []).join(' → ');
    case 'instrumentationAbstract':
      return d.instrumentationAbstract ?? '';
    default:
      return d.credits?.[field.slice('credit:'.length)] ?? '';
  }
}

async function startEdit(field: EditField) {
  if (!detail.value || editSaving.value) return;
  editCancelled = false;
  closeFieldSug();
  editDraft.value = fieldValue(field);
  editField.value = field;
  await nextTick();
  const el = editInput();
  el?.focus();
  el?.select();
}

function cancelEdit() {
  editCancelled = true;
  editField.value = null;
  closeFieldSug();
}

/* ---- 字段补全：流派 / 情绪 ----
 *
 * 这两个字段是「从词表里挑」，不是自由输入，所以编辑框要带下拉：
 * 来源是 api.tags.suggest（词表 → tag 缓存），中文名、英文名、别名、译名都认。
 *
 * 键盘语义：**完全相等的候选照样留着**（它就是用户此刻想要的那一条），
 * 采纳之后文本没变 → 那一次回车直接落库；采纳会改文本（敲的是别名 / 缩写 / 另一种语言）
 * → 那一次回车只采纳，再回车才保存。判断在 shared/suggest.js 的 pickMode 里，
 * 不要在这里再写一套 toLowerCase 比较：两套归一化规则会在全角括号这类边角上打架。
 */
const fieldSug = ref<any[]>([]);
const fieldSugActive = ref(0);
const fieldSugOpen = ref(false);
/** 编辑框里的光标位置：变量补全按光标前的词匹配（预设仍看整条输入） */
const fieldCaret = ref(0);
let fieldSugTimer: any = null;

/** 哪个编辑字段有词表可补；其余字段（曲名、拍号…）返回 null */
function suggestDim(field: EditField | null): string | null {
  if (field === 'title') return 'template';
  if (field === 'work') return 'work';
  if (field === 'moods') return 'mood';
  if (field === 'genre') return 'genre';
  if (field === 'compositionType') return 'composition_type';
  if (field === 'form') return 'form';
  // 乐章的子体裁（Menuetto / 小步舞曲）也是从体裁树里挑，不另立词表
  if (field === 'subType') return 'composition_type';
  return null;
}

/** 光标所在的那一段：情绪是逗号分隔的多值，流派是单值 */
function fieldTailToken(s: string) {
  const m = /(?:^|[,，;；])\s*([^,，;；]*)$/.exec(s);
  return (m ? m[1] : s).trim();
}

/** 标题模板补全看整条输入；其它词表字段只看光标所在的那一段 */
function fieldToken(field: EditField | null, value: string): string {
  return field === 'title' || field === 'work' ? String(value ?? '').trim() : fieldTailToken(value);
}

function closeFieldSug() {
  clearTimeout(fieldSugTimer);
  fieldSugOpen.value = false;
  fieldSug.value = [];
  fieldSugActive.value = 0;
}

async function refreshFieldSug() {
  const dim = suggestDim(editField.value);
  if (!dim) {
    closeFieldSug();
    return;
  }
  const token = fieldToken(editField.value, editDraft.value);
  if (!token) {
    closeFieldSug();
    return;
  }
  if (dim === 'template') {
    /*
     * 标题补全有两类，顺序就是优先级：
     *   1. 预设（`for_Classical_Opus`）—— 整条替换，用户敲的就是它的名字；
     *   2. 模板变量（`c` / `%c` / `Cp` → `%{Composer}`）—— 插在光标处。
     */
    const vars = suggestVariables(editDraft.value, fieldCaret.value, 6).map((item) => ({
      id: `var:${item.key}`,
      name: item.label,
      desc: item.desc,
      variable: true,
      item,
    }));
    const list = matchPresets(token, 'title').map((preset) => ({
      id: preset.id,
      name: preset.name,
      template: preset.template,
      preset,
    }));
    // 回来时用户可能已经接着敲了：对不上就丢掉
    if (fieldToken(editField.value, editDraft.value) !== token) return;
    fieldSug.value = [...list, ...vars].slice(0, 8);
    // 预设会整条替换标题：默认不高亮，必须 ↓ / 鼠标选中才采纳
    fieldSugActive.value = -1;
    fieldSugOpen.value = fieldSug.value.length > 0;
    return;
  }
  if (dim === 'work') {
    /*
     * 所属作品：候选来自所有顶层作品 / 独立曲目（`workOptions`，不受当前搜索过滤影响）。
     * 显示的是标题模板**展开后**的标题；模板一个变量都没换上时 displayTitleOf 会退回原文。
     */
    const q = token.toLowerCase();
    const scored = (workOptions.value ?? [])
      .map((w: any) => ({ id: w.id, name: displayTitleOf(w, locale.value), work: true }))
      .filter((o: any) => !!o.name)
      .map((o: any) => {
        const n = o.name.toLowerCase();
        const score = n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : 99;
        return { ...o, score };
      })
      .filter((o: any) => o.score < 99)
      .sort((a: any, b: any) => a.score - b.score);
    if (editField.value !== 'work' || fieldToken(editField.value, editDraft.value).toLowerCase() !== q) return;
    fieldSug.value = scored.slice(0, 8);
    fieldSugActive.value = fieldSug.value.length ? 0 : -1;
    fieldSugOpen.value = fieldSug.value.length > 0;
    return;
  }
  const list = await api.tags.suggest(dim, token);
  // 回来时用户可能已经接着敲了：词对不上就丢掉，别把旧候选贴到新输入上
  if (suggestDim(editField.value) !== dim || fieldToken(editField.value, editDraft.value) !== token) return;
  // 不筛掉「和输入完全一样」的那条！以前这里 filter 掉它，剩下的全是编辑距离≤2 的近似项，
  // 下拉默认高亮第一条 → 打「神秘」按回车会被换成「悲伤」。
  // 后端已按 exact(100) > alias(96) > 前缀(80) > 子串(60) > 模糊 排序，正主永远在第一条。
  fieldSug.value = (list ?? []).slice(0, 8);
  fieldSugActive.value = 0;
  fieldSugOpen.value = fieldSug.value.length > 0;
}

/* 只在用户真的敲键时才去查：startEdit 填初值、采纳候选都改 editDraft，
   那两次不该把下拉又弹出来（否则刚打开编辑框就会闪一层候选） */
/** 点/拖到别的字符上：变量补全按新的 caret 算 */
function onFieldCaret() {
  const el = editInput();
  if (el) fieldCaret.value = el.selectionStart ?? editDraft.value.length;
}

function onFieldInput() {
  // 变量补全认的是「光标前那个词」，所以每次输入都记一下 caret
  const el = editInput();
  if (el) fieldCaret.value = el.selectionStart ?? editDraft.value.length;
  clearTimeout(fieldSugTimer);
  if (!suggestDim(editField.value)) return;
  fieldSugTimer = setTimeout(() => void refreshFieldSug(), 110);
}

/** 采纳候选：把光标所在那一段换成词条名（中文界面用中文显示名，英文界面用规范名） */
function applyFieldSug(s: any) {
  // 组合刚结束那一帧 v-model 可能还没跟上，先以输入框真实值为准
  const el = editInput();
  if (el && typeof el.value === 'string') editDraft.value = el.value;
  // 模板变量：插在光标处（`%c` / `Cp` 那一段被替换掉），不碰标题其余部分
  if (s?.variable) {
    const next = applyVariable(editDraft.value, s.item);
    editDraft.value = next.text;
    fieldCaret.value = next.caret;
    closeFieldSug();
    void nextTick(() => {
      const el2 = editInput();
      el2?.focus();
      el2?.setSelectionRange?.(next.caret, next.caret);
    });
    return;
  }
  // 预设名补全：整条标题换成模板原文，不是把名字塞进某个词的位置
  if (s?.preset) {
    editDraft.value = String(s.preset.template ?? '');
    closeFieldSug();
    void nextTick(() => {
      const el2 = editInput();
      el2?.setSelectionRange?.(editDraft.value.length, editDraft.value.length);
    });
    return;
  }
  // 所属作品：候选是展开后的作品标题，整段替换（不做词表那种逗号分段）
  if (s?.work) {
    editDraft.value = String(s.name ?? '');
    closeFieldSug();
    void nextTick(() => {
      const el2 = editInput();
      el2?.focus();
      el2?.setSelectionRange?.(editDraft.value.length, editDraft.value.length);
    });
    return;
  }
  const raw = editDraft.value;
  const m = /(?:^|[,，;；])(\s*)([^,，;；]*)$/.exec(raw);
  const head = m ? raw.slice(0, raw.length - m[2].length) : '';
  const text = insertText(s, locale.value);
  editDraft.value = `${head}${text}`;
  closeFieldSug();
  void nextTick(() => {
    const el2 = editInput();
    el2?.setSelectionRange?.(editDraft.value.length, editDraft.value.length);
  });
}

/**
 * 流派 / 情绪编辑框的键盘：↑↓ 选、Enter 采纳或保存、Esc 取消。
 *
 * 「采纳」还是「保存」由 pickMode 决定：采纳后文本不变（敲的就是候选本身）→ 直接保存，
 * 免得用户觉得第一下回车什么都没发生；会改文本才两段式。
 */
function onFieldKey(ev: KeyboardEvent) {
  // 组合期：↑↓ 是输入法翻页、Enter 是确认候选词，全都不能拦
  if (isComposing(ev)) return;

  if (fieldSugOpen.value && fieldSug.value.length) {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const n = fieldSug.value.length;
      const step = ev.key === 'ArrowDown' ? 1 : -1;
      fieldSugActive.value = (fieldSugActive.value + step + n) % n;
      return;
    }
  }
  if (ev.key === 'Enter') {
    ev.preventDefault();
    // 先取真实值再算 token：组合刚结束时 editDraft 还是旧的，会比错对象（静默换字）
    const el = ev.target as HTMLInputElement | null;
    if (el && typeof el.value === 'string') editDraft.value = el.value;
    const hit = fieldSugOpen.value && fieldSug.value.length ? fieldSug.value[fieldSugActive.value] : null;
    if (hit?.work) {
      editDraft.value = String(hit.name ?? '');
      closeFieldSug();
      void commitEdit();
      return;
    }
    if (hit?.variable || hit?.preset) {
      applyFieldSug(hit);
      return;
    }
    if (hit && pickMode(fieldToken(editField.value, editDraft.value), hit, locale.value) === 'adopt') {
      applyFieldSug(hit);
      return;
    }
    void commitEdit();
    return;
  }
  if (ev.key === 'Escape') {
    ev.preventDefault();
    cancelEdit();
  }
}

/** 中文时期写成规范值；认不出就是错输入（时期是定死的枚举，不收新词） */
function toPeriodId(s: string) {
  const k = s.trim().toLowerCase();
  return PERIODS.find((p: any) => p.terms.some((x: string) => x.toLowerCase() === k))?.id ?? null;
}

const splitList = (v: string, re: RegExp) =>
  v
    .split(re)
    .map((s) => s.trim())
    .filter(Boolean);

async function commitEdit() {
  if (editCancelled) {
    editCancelled = false;
    return;
  }
  const field = editField.value;
  if (!field) return;
  // 先退出编辑态：blur 与 Enter 可能都会走到这里，第二次必须什么都不做
  editField.value = null;
  closeFieldSug();
  await saveEdit(field, editDraft.value);
}

/**
 * 回车提交。**必须走这里，不能直接 @keydown.enter="commitEdit"。**
 *
 * 用中文输入法时，按 Enter「确认候选词」那一下也会派发 keydown（isComposing=true），
 * 而此刻 Vue 的 vModelText 还没把组合文本同步进 editDraft（组合期内的 input 事件被它丢掉）。
 * 直接提交就会拿组合前的旧值去存：原值为空 → 走「清空」分支，用户看到的就是「回车保存不上」。
 * 所以：组合期内的 Enter 一律当作「确认候选」放过去，不提交。
 */
function commitOnEnter(e: KeyboardEvent) {
  if (isComposing(e)) return;
  // 双保险：v-model 若因任何原因滞后，以输入框里的真实值为准
  const el = e.target as HTMLInputElement | null;
  if (el && typeof el.value === 'string') editDraft.value = el.value;
  void commitEdit();
}

/** 失焦提交：同样以输入框真实值为准（点走的那一刻可能刚好撞上组合结束） */
function commitOnBlur(e: FocusEvent) {
  const el = e.target as HTMLInputElement | null;
  if (el && typeof el.value === 'string') editDraft.value = el.value;
  void commitEdit();
}

/** 按界面看到的标题找工作：先比展开后的标题，再比档案原文（模板没换上时的回退） */
function findWorkOptionByTitle(input: string): any | null {
  const q = input.trim().toLowerCase();
  if (!q) return null;
  const list = workOptions.value ?? [];
  const byDisplay = list.find((w: any) => displayTitleOf(w, locale.value).trim().toLowerCase() === q);
  if (byDisplay) return byDisplay;
  return list.find((w: any) => String(w?.title ?? '').trim().toLowerCase() === q) ?? null;
}

/** 取消「新建作品？」后回到编辑框，保留用户刚敲的文本 */
function resumeFieldEdit(field: EditField, draft: string) {
  if (!detail.value || editSaving.value) return;
  editCancelled = false;
  editDraft.value = draft;
  editField.value = field;
  void nextTick(() => {
    const el = editInput();
    el?.focus();
    el?.select();
    void refreshFieldSug();
  });
}

async function saveEdit(field: EditField, raw: string) {
  const d = detail.value;
  const id = trackId.value;
  if (!d || !id) return;
  const v = raw.trim();
  const patch: Record<string, unknown> = {};
  let invalid: string | null = null;

  if (field === 'title') {
    if (!v) return;
    if (v !== d.title) patch.title = v;
  } else if (field === 'subtitle') {
    if (v === (d.subtitle ?? '')) return;
    patch.subtitle = v || null;
  } else if (field === 'aliases') {
    patch.aliases = splitList(v, /[/,，;；]/);
  } else if (field === 'moods') {
    // 中文标签 / 别名 → 词表里的 id；认不出的按小写原样存（不吞输入，搜索仍能按字面命中）
    patch.moods = splitList(v, /[,，;；]/).map(moodIdOf);
  } else if (field === 'period') {
    if (!v) patch.period = null;
    else {
      const pid = toPeriodId(v);
      if (!pid) invalid = 'msg.badPeriod';
      else if (pid !== d.period) patch.period = pid;
    }
  } else if (field === 'genre') {
    // 流派是单值：中文 / 别名 → 词条 name；词表外的写法原样存
    if (!v) patch.genre = null;
    else {
      const name = genreNameOf(v);
      if (name && name !== (d.genre ?? '')) patch.genre = name;
    }
  } else if (field === 'compositionType') {
    // 体裁：单值，中文 / 别名 → 词条 id；词表外的写法原样存（不吞输入）
    if (!v) patch.compositionType = null;
    else {
      const next = entryIdOf('composition_type', v);
      if (next !== (d.compositionType ?? '')) patch.compositionType = next;
    }
  } else if (field === 'form') {
    if (!v) patch.form = null;
    else {
      const next = entryIdOf('form', v);
      if (next !== (d.form ?? '')) patch.form = next;
    }
  } else if (field === 'formNumber') {
    if (v !== (d.formNumber ?? '')) patch.formNumber = v || null;
  } else if (field === 'opusNumber') {
    if (v !== (d.opusNumber ?? '')) patch.opusNumber = v || null;
  } else if (field === 'subType') {
    if (!v) patch.subType = null;
    else {
      const next = entryIdOf('composition_type', v);
      if (next !== (d.subType ?? '')) patch.subType = next;
    }
  } else if (field === 'tempoTerm') {
    if (v !== (d.tempoTerm ?? '')) patch.tempoTerm = v || null;
  } else if (field === 'album') {
    // 专辑是自由文本，不进词表
    if (!v) patch.album = null;
    else if (v !== (d.album ?? '')) patch.album = v.trim();
  } else if (field === 'albumNo') {
    // 专辑内序号：只收正整数。0 / 负数 / 非数字都当作「清空」，
    // 而不是报错拦下来 —— 用户想擦掉一个填错的序号时不该被卡住。
    const n = Number(v);
    const next = v && Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    if (next !== (d.albumTrackNo ?? null)) patch.albumTrackNo = next;
  } else if (field === 'work') {
    // 所属作品：界面输入标题，底层换算成作品 id；匹配不到时问「是 / 否 / 取消」
    if (!v) invalid = 'detail.workRequired';
    else {
      let hit = findWorkOptionByTitle(v);
      if (!hit) {
        const choice = await askNewWork(v);
        if (choice === 'cancel') {
          // 回到编辑框，保留刚敲的名字方便改
          resumeFieldEdit('work', v);
          return;
        }
        if (choice !== 'yes') return;
        try {
          const created = await api.tracks.create({ title: v });
          workOptions.value = await api.tracks.works();
          hit = { id: created.id };
        } catch (err: any) {
          message.value = { key: 'msg.saveFailed', vars: { note: String(err?.message ?? err) } };
          return;
        }
      }
      if (hit.id !== d.parentId) patch.parentId = hit.id;
    }
  } else if (field === 'movementNo') {
    // 乐章序号：正整数；空 / 非正数按「未标注」处理（排序时落到后面，再由添加顺序兜底）
    const n = Number(v);
    const next = v && Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    if (next !== (d.movementNo ?? null)) patch.movementNo = next;
  } else if (field === 'meter') {
    // 留空 = 清除标注，回到「未标注」；网格与播放仍按 4/4 兜底
    if (!v.trim()) {
      if (d.meter != null) patch.meter = null;
    } else {
      // 只收 num/den 两个整数，剩下的（C、cut time）交给网格的拍号标记
      const m = v.match(/^(\d+)\s*\/\s*(\d+)$/);
      if (!m) invalid = 'msg.badMeter';
      else patch.meter = { num: Number(m[1]), den: Number(m[2]) };
    }
  } else if (field === 'bpm') {
    // 留空 = 清除标注，播放按 120 BPM 兜底
    if (!v.trim()) {
      if (d.bpm != null) patch.bpm = null;
    } else {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) invalid = 'msg.badBpm';
      else patch.bpm = n;
    }
  } else if (field === 'keys') {
    patch.keys = splitList(v, /[→>\/,，;；]/);
  } else if (field === 'instrumentationAbstract') {
    if (v === (d.instrumentationAbstract ?? '')) return;
    patch.instrumentationAbstract = v || null;
  } else if (field.startsWith('credit:')) {
    const key = field.slice('credit:'.length);
    const next = { ...(d.credits ?? {}), [key]: v || null };
    patch.credits = next;
  }

  if (invalid) {
    message.value = { key: invalid };
    return;
  }
  if (!Object.keys(patch).length) return;

  editSaving.value = true;
  try {
    const next = await api.tracks.update(id, patch);
    if (!next) {
      message.value = { key: 'msg.saveFailed', vars: { note: t('msg.unknown') } };
      return;
    }
    // 主进程回的是改完的完整详情：直接替换，避免再 get 一次把音频也重载一遍
    detail.value = next;
    message.value = { key: 'msg.saved' };
    // 列表里的曲名 / 拍号 / 调性 / 时期都是详情里改的，得同步
    await loadRows();
  } catch (err: any) {
    message.value = { key: 'msg.saveFailed', vars: { note: String(err?.message ?? err) } };
  } finally {
    editSaving.value = false;
  }
}

  // 换曲目时收起编辑框：否则上一首的草稿会贴在新曲目上，看着像已经改过去了
  watch(trackId, () => {
    editField.value = null;
    editCancelled = false;
    closeFieldSug();
  });

  return {
    editField,
    editDraft,
    editSaving,
    editInputEl,
    startEdit,
    cancelEdit,
    resumeFieldEdit,
    saveEdit,
    fieldSug,
    fieldSugOpen,
    fieldSugActive,
    applyFieldSug,
    onFieldInput,
    onFieldCaret,
    onFieldKey,
    commitOnEnter,
    commitOnBlur,
  };
}
