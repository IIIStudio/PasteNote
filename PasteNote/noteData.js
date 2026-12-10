// 侧边栏与内容脚本共用的数据规则；可重复注入，不依赖 DOM 或 Chrome API。
(() => {
  if (globalThis.PasteNoteData) return;

  const COLORS = new Set(['white', 'ffe66e', 'a1ef9b', 'ffafdf', 'd7afff', '9edfff', 'e0e0e0', '767676']);
  const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const toText = value => value == null ? '' : String(value);
  const createId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  function normalizeData(data) {
    const sourceNotes = Array.isArray(data) ? data : isRecord(data) ? data.memos_notes : null;
    if (!Array.isArray(sourceNotes)) throw new Error('无效的笔记数据：笔记必须为数组');

    const sourceCategories = Array.isArray(data) ? undefined : data.memos_categories;
    if (sourceCategories != null && !isRecord(sourceCategories)) {
      throw new Error('无效的分类数据：分类必须为对象');
    }
    const categories = Object.fromEntries(Object.entries(sourceCategories || {}).map(([name, value]) => [
      name, Array.isArray(value) ? [...value] : []
    ]));
    if (!Object.hasOwn(categories, 'default')) categories.default = [];

    const now = new Date().toISOString();
    const ids = new Set();
    const notes = sourceNotes.map(note => {
      if (!isRecord(note)) throw new Error('无效的笔记数据：每条笔记必须为对象');

      let id = note.id;
      if (!((typeof id === 'string' && id.trim()) || (typeof id === 'number' && Number.isFinite(id))) || ids.has(String(id))) {
        id = createId();
      }
      ids.add(String(id));

      const category = typeof note.category === 'string' && note.category ? note.category : 'default';
      if (!Object.hasOwn(categories, category)) {
        Object.defineProperty(categories, category, { value: [], enumerable: true, writable: true, configurable: true });
      }
      return {
        ...note,
        id,
        title: toText(note.title),
        content: toText(note.content),
        imageUrl: toText(note.imageUrl),
        tags: [...new Set((Array.isArray(note.tags) ? note.tags : [])
          .filter(tag => typeof tag === 'string' || typeof tag === 'number')
          .map(tag => String(tag).trim()).filter(Boolean))],
        color: COLORS.has(note.color) ? note.color : 'white',
        category,
        pinned: note.pinned === true,
        archived: note.archived === true,
        createdAt: Number.isFinite(Date.parse(note.createdAt)) ? note.createdAt : now
      };
    });

    return { memos_notes: notes, memos_categories: categories };
  }

  function sortNotes(notes) {
    // 每条笔记只解析一次日期，避免在排序比较器中重复创建 Date。
    return notes.map(note => ({ note, time: Date.parse(note.createdAt) || 0 }))
      .sort((a, b) => Number(Boolean(b.note.pinned)) - Number(Boolean(a.note.pinned)) || b.time - a.time)
      .map(entry => entry.note);
  }

  function localDateKey(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function filterNotes(notes, {
    search = '', category = null, tags = [], hideArchived = false,
    hideNsfw = false, searchAllCategories = false
  } = {}) {
    const keyword = search.toLowerCase();
    const isDateSearch = /^\d{4}-\d{2}-\d{2}$/.test(search);
    return sortNotes(notes.filter(note => {
      if (hideArchived && note.archived) return false;
      if (hideNsfw && note.tags.some(tag => tag.toLowerCase() === 'nsfw')) return false;
      if (category !== null && !(searchAllCategories && search) && note.category !== category) return false;
      if (!tags.every(tag => note.tags.includes(tag))) return false;
      if (isDateSearch) return localDateKey(note.createdAt) === search;
      return !keyword || note.title.toLowerCase().includes(keyword) ||
        note.content.toLowerCase().includes(keyword) || note.tags.some(tag => tag.toLowerCase().includes(keyword));
    }));
  }

  function countNotesByDate(notes) {
    const counts = new Map();
    notes.forEach(note => {
      const key = localDateKey(note.createdAt);
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    });
    return counts;
  }

  function escapeHtml(value) {
    return toText(value).replace(/[&<>"']/g, character => HTML_ENTITIES[character]);
  }

  globalThis.PasteNoteData = Object.freeze({ normalizeData, sortNotes, filterNotes, localDateKey, countNotesByDate, escapeHtml });
})();
