// PasteNote Modal
class PasteNoteModal {
   constructor() {
     this.modal = null;
     this.shadowRoot = null; // Shadow DOM 根节点
     this.notes = [];
     this.filteredNotes = [];
     this.categories = { "default": [] }; // 分类数据结构
     this.currentCategory = 'default'; // 当前选中的分类
     this.currentPage = 1;
     this.pageSize = 20;
     this.isLoading = false;
     this.renderedCount = 0;
     this.keyboardHandler = this.handleKeyboard.bind(this);
     this.scrollHandler = null;
     this.lastFocusedElement = null;
     this.insertTargetElement = null; // 专门记录插入目标
     this.rightClickTarget = null; // 右键命中的可编辑元素（可穿透 shadow DOM）
     this.savedInputSelection = null; // 右键时 input/textarea 的光标位置
     this.savedRange = null; // 右键时 contentEditable 的选区
    this.imageHoverEnabled = true; // 图片预览开关
    this.nsfwFilterEnabled = false; // NSFW过滤开关

     // 监听焦点变化
     document.addEventListener('focusin', (e) => {
       if (this.isEditableElement(e.target)) {
         this.lastFocusedElement = e.target;
       }
     });

     // 记录右键命中的输入框与光标位置，避免依赖 focusin / activeElement
     document.addEventListener('contextmenu', (e) => this.captureRightClickContext(e), true);

     // 监听图片预览开关变化（与侧边栏同步）
     chrome.storage.onChanged.addListener((changes, namespace) => {
       if (namespace === 'local' && changes.imageHoverEnabled) {
         this.imageHoverEnabled = changes.imageHoverEnabled.newValue;
       }
       if (namespace === 'local' && changes.nsfwFilterEnabled) {
         this.nsfwFilterEnabled = changes.nsfwFilterEnabled.newValue;
         // 同步更新 toggle 状态
         const toggle = this.$('pastenote-nsfw-toggle-input');
         if (toggle) {
           toggle.checked = this.nsfwFilterEnabled;
         }
       }
     });
   }

  isEditableElement(el) {
    if (!el) return false;
    return el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && ['text', 'search', 'email', 'url'].includes(el.type)) ||
      el.isContentEditable;
  }

  // 右键时记录真正的插入目标与光标位置
  captureRightClickContext(event) {
    // 模态框内部的右键（搜索框）不参与记录
    if (this.modal && this.modal.contains(event.target)) return;

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const target = path.find(node => node && node.nodeType === Node.ELEMENT_NODE && this.isEditableElement(node))
      || (this.isEditableElement(event.target) ? event.target : null);

    this.rightClickTarget = target || null;
    this.savedInputSelection = null;
    this.savedRange = null;

    if (!target) return;

    if (target.isContentEditable) {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        if (target.contains(range.commonAncestorContainer)) {
          this.savedRange = range.cloneRange();
        }
      }
    } else {
      // email / url 等类型的输入框不支持读取选区，忽略即可
      try {
        this.savedInputSelection = {
          element: target,
          start: target.selectionStart,
          end: target.selectionEnd
        };
      } catch (e) {
        this.savedInputSelection = null;
      }
    }
  }

  // 从 Shadow DOM 中获取元素
  $(id) {
    return this.shadowRoot ? this.shadowRoot.getElementById(id) : null;
  }

  async findTargetInput() {
    // 优先使用右键命中的输入框
    if (this.isEditableElement(this.rightClickTarget) && this.rightClickTarget.isConnected) {
      return this.rightClickTarget;
    }

    // 其次使用最后聚焦的元素
    if (this.lastFocusedElement && this.isEditableElement(this.lastFocusedElement) && this.lastFocusedElement.isConnected) {
      return this.lastFocusedElement;
    }

    // 尝试使用当前激活元素
    const active = document.activeElement;
    if (this.isEditableElement(active)) {
      return active;
    }

    // 尝试使用当前选区
    const selection = window.getSelection();
    if (selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      const container = range.commonAncestorContainer;
      if (container.nodeType === Node.TEXT_NODE) {
        return container.parentElement;
      }
      return container;
    }

    return null;
  }

   async show() {
     // 加载笔记和分类
     const result = await chrome.storage.local.get(['memos_notes', 'memos_categories']);
     this.notes = result.memos_notes || [];
     this.categories = result.memos_categories || { "default": [] };
     // 为旧数据补齐字段，避免渲染或点击时读取 undefined 抛异常
     this.notes.forEach(note => {
       if (!note.category) {
         note.category = 'default';
       }
       if (typeof note.archived !== 'boolean') {
         note.archived = false;
       }
       if (!Array.isArray(note.tags)) {
         note.tags = [];
       }
       if (typeof note.content !== 'string') {
         note.content = note.content == null ? '' : String(note.content);
       }
       if (typeof note.title !== 'string') {
         note.title = note.title == null ? '' : String(note.title);
       }
     });
     // 关键：对原始数据进行排序，确保后续所有操作都基于有序数据
     this.notes.sort((a, b) => {
       if (a.pinned && !b.pinned) return -1;
       if (!a.pinned && b.pinned) return 1;
       return new Date(b.createdAt) - new Date(a.createdAt);
     });
     this.filteredNotes = [...this.notes];
     this.currentCategory = 'default';
     this.currentPage = 1;
     this.renderedCount = 0;
     this.selectedTag = null;

     // 在打开模态框时记录插入目标（右键命中的元素优先）
     this.insertTargetElement = await this.findTargetInput();

     // 清理旧的图片预览浮层
     this.cleanupImagePreviews();

     // 加载图片预览开关状态
     try {
       const toggleResult = await chrome.storage.local.get(['imageHoverEnabled', 'nsfwFilterEnabled']);
       this.imageHoverEnabled = toggleResult.imageHoverEnabled !== undefined ? toggleResult.imageHoverEnabled : true;
       this.nsfwFilterEnabled = toggleResult.nsfwFilterEnabled === true;
     } catch (e) {
       this.imageHoverEnabled = true;
       this.nsfwFilterEnabled = false;
     }

     if (!this.modal) {
       this.modal = this.createModal();
       document.body.appendChild(this.modal);
     }

     this.modal.style.display = 'flex';

     // 使用 requestAnimationFrame 确保 DOM 已更新
     requestAnimationFrame(() => {
       this.renderCategories();
       this.renderTags();
       this.renderNotes();
       // 重新绑定滚动事件
       this.bindScrollEvent();
     });

     // 添加键盘事件监听
     document.addEventListener('keydown', this.keyboardHandler);
   }

  hide() {
    if (this.modal) {
      this.modal.style.display = 'none';
    }
    // 清理图片预览浮层
    this.cleanupImagePreviews();
    document.removeEventListener('keydown', this.keyboardHandler);
  }

  cleanupImagePreviews() {
    // 清除 document.body 上所有图片预览浮层
    document.querySelectorAll('.pastenote-img-preview').forEach(el => el.remove());
  }

  createModal() {
    // 创建 Shadow DOM 宿主元素
    const host = document.createElement('div');
    host.id = 'pastenote-modal-host';

    // 创建 Shadow DOM，隔离外部样式
    this.shadowRoot = host.attachShadow({ mode: 'open' });

    // 在 Shadow DOM 内部创建样式（不再注入到 document.head）
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      #pastenote-modal-wrapper {
        display: flex;
        flex-direction: column;
      }
      #pastenote-modal-overlay {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(0, 0, 0, 0.5);
        z-index: 2147483646;
      }
      #pastenote-modal-container {
        position: fixed;
        top: 100px;
        left: 50%;
        transform: translateX(-50%);
        background: #fff;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
        max-width: 500px;
        width: 90%;
        max-height: 80vh;
        display: flex;
        flex-direction: column;
        overflow: visible;
        z-index: 2147483647;
      }
      #pastenote-notes-content::-webkit-scrollbar {
        width: 6px;
      }
      #pastenote-notes-content::-webkit-scrollbar-track {
        background: #f0f0f0;
        border-radius: 3px;
      }
      #pastenote-notes-content::-webkit-scrollbar-thumb {
        background: #999;
        border-radius: 3px;
      }
      #pastenote-notes-content::-webkit-scrollbar-thumb:hover {
        background: #666;
      }
      #pastenote-tags-box.hide-scrollbar::-webkit-scrollbar {
        display: none;
      }
      #pastenote-tags-box {
        scrollbar-width: none;
        -ms-overflow-style: none;
      }
      #pastenote-categories-box {
        scrollbar-width: none;
        -ms-overflow-style: none;
      }
      .category-label {
        font-size: 12px;
        color: #666;
        margin-right: 8px;
        white-space: nowrap;
        font-weight: 500;
      }
      .pastenote-toggle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        cursor: pointer;
        user-select: none;
        -webkit-user-select: none;
      }
      .pastenote-toggle input[type="checkbox"] {
        display: none;
      }
      .pastenote-toggle .toggle-slider {
        position: relative;
        width: 28px;
        height: 14px;
        background: #ccc;
        border-radius: 7px;
        transition: background 0.3s;
        flex-shrink: 0;
      }
      .pastenote-toggle .toggle-slider::before {
        content: '';
        position: absolute;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: #fff;
        top: 2px;
        left: 2px;
        transition: transform 0.3s;
      }
      .pastenote-toggle input:checked + .toggle-slider {
        background: #000;
      }
      .pastenote-toggle input:checked + .toggle-slider::before {
        transform: translateX(14px);
      }
      .pastenote-toggle .toggle-label {
        font-size: 11px;
        color: #666;
        white-space: nowrap;
      }
      @keyframes fadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }
    `;
    this.shadowRoot.appendChild(style);

    // 创建全屏遮罩
    const overlay = document.createElement('div');
    overlay.id = 'pastenote-modal-overlay';

    // 创建容器
    const container = document.createElement('div');
    container.id = 'pastenote-modal-container';

    // 创建头部
    const header = document.createElement('div');
    header.style.cssText = `
      padding: 16px;
      border-bottom: 1px solid #000;
      display: flex;
      justify-content: space-between;
      align-items: center;
    `;
    header.innerHTML = `
      <div style="display: flex; align-items: center; gap: 10px;">
        <h2 style="margin: 0; font-size: 16px; font-weight: 600; color: #000;">PasteNote</h2>
        <label class="pastenote-toggle" title="筛选掉NSFW标签笔记">
          <input type="checkbox" id="pastenote-nsfw-toggle-input">
          <span class="toggle-slider"></span>
          <span class="toggle-label">NSFW</span>
        </label>
      </div>
      <button id="pastenote-close-btn" style="
        background: none;
        border: none;
        font-size: 18px;
        cursor: pointer;
        color: #000;
        padding: 2px 8px;
        line-height: 1;
      ">&times;</button>
    `;

    // 创建搜索框
    const searchBox = document.createElement('div');
    searchBox.style.cssText = 'padding: 12px 16px;';
    searchBox.innerHTML = `
      <input type="text" id="pastenote-search" placeholder="搜索笔记..." style="
        width: 100%;
        padding: 8px;
        border: 1px solid #000;
        font-size: 14px;
        box-sizing: border-box;
        outline: none;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      " autocomplete="off">
    `;

     // 创建分类区域
     const categoriesBox = document.createElement('div');
     categoriesBox.id = 'pastenote-categories-box';
     categoriesBox.style.cssText = `
       padding: 8px 16px;
       display: flex;
       align-items: center;
       gap: 8px;
       border-bottom: 1px solid #eee;
       overflow-x: auto;
       overflow-y: hidden;
       white-space: nowrap;
       scrollbar-width: none;
     `;
     categoriesBox.classList.add('hide-scrollbar');

     // 创建分类标签
     const categoryLabel = document.createElement('span');
     categoryLabel.className = 'category-label';
     categoryLabel.textContent = '分类:';
     categoriesBox.appendChild(categoryLabel);

     // 创建标签区域
     const tagsBox = document.createElement('div');
     tagsBox.id = 'pastenote-tags-box';
     tagsBox.style.cssText = `
       padding: 8px 16px;
       display: flex;
       align-items: center;
       gap: 8px;
       border-bottom: 1px solid #eee;
       overflow-x: auto;
       overflow-y: hidden;
       white-space: nowrap;
       scrollbar-width: none;
     `;
     tagsBox.classList.add('hide-scrollbar');

     // 创建内容区域
     const content = document.createElement('div');
     content.id = 'pastenote-notes-content';
     content.style.cssText = `
       flex: 1;
       overflow-y: auto;
       overflow-x: hidden;
       padding: 12px 16px;
       scrollbar-width: thin;
       scrollbar-color: #999 #f0f0f0;
       min-height: 0;
     `;

     // 组装
     container.appendChild(header);
     container.appendChild(searchBox);
     container.appendChild(categoriesBox);
     container.appendChild(tagsBox);
     container.appendChild(content);

    // 将遮罩和容器组合到 wrapper 中，wrapper 放入 Shadow DOM
    const wrapper = document.createElement('div');
    wrapper.id = 'pastenote-modal-wrapper';
    wrapper.appendChild(overlay);
    wrapper.appendChild(container);
    this.shadowRoot.appendChild(wrapper);

     // 绑定事件
     container.querySelector('#pastenote-close-btn').addEventListener('click', () => this.hide());
     overlay.addEventListener('click', () => this.hide());
     const searchInput = container.querySelector('#pastenote-search');
     searchInput.addEventListener('input', (e) => {
       this.filterNotes(e.target.value);
     });

     // NSFW过滤开关
     const nsfwToggle = container.querySelector('#pastenote-nsfw-toggle-input');
     nsfwToggle.checked = this.nsfwFilterEnabled;
     nsfwToggle.addEventListener('change', async (e) => {
       this.nsfwFilterEnabled = e.target.checked;
       try {
         await chrome.storage.local.set({ nsfwFilterEnabled: e.target.checked });
       } catch (err) {}
       this.filterNotes(searchInput.value);
     });

     // 设置分类区域拖动效果
     this.setupTagsListDrag(categoriesBox);

     // 设置标签区域拖动效果
     this.setupTagsListDrag(tagsBox);

    return host;
  }

   setupTagsListDrag(tagsBox) {
     if (!tagsBox) return;

     tagsBox.style.overflowX = 'auto';
     tagsBox.style.overflowY = 'hidden';

     let isDown = false;
     let startX;
     let scrollLeft;

     tagsBox.addEventListener('mousedown', (e) => {
       isDown = true;
       tagsBox.classList.add('active');
       startX = e.pageX - tagsBox.offsetLeft;
       scrollLeft = tagsBox.scrollLeft;
     });

     tagsBox.addEventListener('mouseleave', () => {
       isDown = false;
       tagsBox.classList.remove('active');
     });

     tagsBox.addEventListener('mouseup', () => {
       isDown = false;
       tagsBox.classList.remove('active');
     });

     tagsBox.addEventListener('mousemove', (e) => {
       if (!isDown) return;
       e.preventDefault();
       const x = e.pageX - tagsBox.offsetLeft;
       const walk = (x - startX) * 2;
       tagsBox.scrollLeft = scrollLeft - walk;
     });
   }

  renderCategories() {
    const categoriesBox = this.$('pastenote-categories-box');
    if (!categoriesBox) return;

     // 收集所有分类
     const allCategories = Object.keys(this.categories);

     categoriesBox.innerHTML = '';

     // 如果没有分类（只有default），显示提示信息
     if (allCategories.length <= 1) {
       const emptyTip = document.createElement('span');
       emptyTip.style.cssText = `
         font-size: 12px;
         color: #999;
         padding: 4px 0;
       `;
       emptyTip.textContent = '暂无自定义分类';
       categoriesBox.appendChild(emptyTip);
       return;
     }

     // 添加"全部"分类
     const allCategory = document.createElement('span');
     allCategory.style.cssText = `
       padding: 1px 4px;
       border: 1px solid #000;
       font-size: 10px;
       cursor: pointer;
       transition: background 0.15s;
       white-space: nowrap;
       background: ${this.currentCategory === 'all' ? '#000' : '#fff'};
       color: ${this.currentCategory === 'all' ? '#fff' : '#000'};
     `;
     allCategory.textContent = '全部';
     allCategory.addEventListener('click', () => {
       this.currentCategory = 'all';
       this.currentPage = 1;
       this.renderedCount = 0;
       this.selectedTag = null;
      this.filterNotes(this.$('pastenote-search').value);
      this.renderCategories();
      this.renderTags();
    });
    categoriesBox.appendChild(allCategory);

    // 添加"默认"分类
    const defaultCategory = document.createElement('span');
     defaultCategory.style.cssText = `
       padding: 1px 4px;
       border: 1px solid #000;
       font-size: 10px;
       cursor: pointer;
       transition: background 0.15s;
       white-space: nowrap;
       background: ${this.currentCategory === 'default' ? '#000' : '#fff'};
       color: ${this.currentCategory === 'default' ? '#fff' : '#000'};
     `;
     defaultCategory.textContent = '默认';
     defaultCategory.addEventListener('click', () => {
       this.currentCategory = 'default';
       this.currentPage = 1;
       this.renderedCount = 0;
       this.selectedTag = null;
      this.filterNotes(this.$('pastenote-search').value);
      this.renderCategories();
      this.renderTags();
    });
    categoriesBox.appendChild(defaultCategory);

    // 添加其他分类
    allCategories.forEach(category => {
       if (category !== 'default') {
         const categoryElement = document.createElement('span');
         categoryElement.style.cssText = `
           padding: 1px 4px;
           border: 1px solid #000;
           font-size: 10px;
           cursor: pointer;
           transition: background 0.15s;
           white-space: nowrap;
           background: ${this.currentCategory === category ? '#000' : '#fff'};
           color: ${this.currentCategory === category ? '#fff' : '#000'};
         `;
         categoryElement.textContent = category;
         categoryElement.addEventListener('click', () => {
           this.currentCategory = category;
           this.currentPage = 1;
           this.renderedCount = 0;
           this.selectedTag = null;
      this.filterNotes(this.$('pastenote-search').value);
      this.renderCategories();
      this.renderTags();
    });
    categoriesBox.appendChild(categoryElement);
       }
     });
   }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  getNoteColorStyle(color) {
    const colorMap = {
      'white': {
        background: '#fff',
        color: '#000',
        border: '#000',
        previewColor: '#666',
        tagBorder: '#999',
        timeColor: '#999'
      },
      'ffe66e': {
        background: '#fff2cc',
        color: '#000',
        border: '#000',
        previewColor: '#666',
        tagBorder: '#999',
        timeColor: '#999'
      },
      'a1ef9b': {
        background: '#e6f7e6',
        color: '#000',
        border: '#000',
        previewColor: '#666',
        tagBorder: '#999',
        timeColor: '#999'
      },
      'ffafdf': {
        background: '#ffe6f2',
        color: '#000',
        border: '#000',
        previewColor: '#666',
        tagBorder: '#999',
        timeColor: '#999'
      },
      'd7afff': {
        background: '#f0e6ff',
        color: '#000',
        border: '#000',
        previewColor: '#666',
        tagBorder: '#999',
        timeColor: '#999'
      },
      '9edfff': {
        background: '#e6f3ff',
        color: '#000',
        border: '#000',
        previewColor: '#666',
        tagBorder: '#999',
        timeColor: '#999'
      },
      'e0e0e0': {
        background: '#f5f5f5',
        color: '#000',
        border: '#000',
        previewColor: '#666',
        tagBorder: '#999',
        timeColor: '#999'
      },
      '767676': {
        background: '#767676',
        color: '#fff',
        border: '#000',
        previewColor: 'rgba(255, 255, 255, 0.8)',
        tagBorder: 'rgba(255, 255, 255, 0.5)',
        timeColor: 'rgba(255, 255, 255, 0.6)'
      }
    };
    return colorMap[color] || colorMap['white'];
  }

  renderTags() {
    const tagsBox = this.$('pastenote-tags-box');
    if (!tagsBox) return;

     // 获取当前分类下的笔记
     let currentCategoryNotes = this.notes;
     if (this.currentCategory && this.currentCategory !== 'all') {
       currentCategoryNotes = this.notes.filter(note => note.category === this.currentCategory);
     }

     // 收集当前分类下的所有标签
     const allTags = new Set();
     currentCategoryNotes.forEach(note => {
       if (note.tags && note.tags.length > 0) {
         note.tags.forEach(tag => allTags.add(tag));
       }
     });

     tagsBox.innerHTML = '';

     // 如果没有标签，显示提示信息但不隐藏区域
     if (allTags.size === 0) {
       const emptyTip = document.createElement('span');
       emptyTip.style.cssText = `
         font-size: 12px;
         color: #999;
         padding: 4px 0;
       `;
       emptyTip.textContent = '暂无标签';
       tagsBox.appendChild(emptyTip);
       return;
     }

     // 添加"全部"标签
     const allTag = document.createElement('span');
     allTag.style.cssText = `
       padding: 1px 4px;
       border: 1px solid #000;
       font-size: 10px;
       cursor: pointer;
       transition: background 0.15s;
       white-space: nowrap;
       background: ${!this.selectedTag ? '#000' : '#fff'};
       color: ${!this.selectedTag ? '#fff' : '#000'};
     `;
     allTag.textContent = '全部';
     allTag.addEventListener('click', () => {
       this.selectedTag = null;
       this.currentPage = 1;
       this.renderedCount = 0;
      this.filterNotes(this.$('pastenote-search').value);
      this.renderTags();
    });
    tagsBox.appendChild(allTag);

    // 添加其他标签
    allTags.forEach(tag => {
       const tagElement = document.createElement('span');
       tagElement.style.cssText = `
         padding: 1px 4px;
         border: 1px solid #000;
         font-size: 10px;
         cursor: pointer;
         transition: background 0.15s;
         white-space: nowrap;
         background: ${this.selectedTag === tag ? '#000' : '#fff'};
         color: ${this.selectedTag === tag ? '#fff' : '#000'};
       `;
       tagElement.textContent = tag;
       tagElement.addEventListener('click', () => {
         this.selectedTag = this.selectedTag === tag ? null : tag;
         this.currentPage = 1;
         this.renderedCount = 0;
      this.filterNotes(this.$('pastenote-search').value);
      this.renderTags();
    });
    tagsBox.appendChild(tagElement);
       });
   }

  async insertNoteContent(content) {
    const text = content == null ? '' : String(content);
    // 使用打开模态框时记录的插入目标
    let targetInput = this.insertTargetElement;

    // 如果记录的目标不存在、已从文档移除或不可编辑，尝试重新查找
    if (!targetInput || !targetInput.isConnected || !this.isEditableElement(targetInput)) {
      targetInput = await this.findTargetInput();
    }

    if (!targetInput || !targetInput.isConnected || !this.isEditableElement(targetInput)) {
      alert('未找到可编辑的输入框，请先点击输入框');
      return;
    }

    // 先聚焦，再在光标处插入（不再清空原有内容）
    try {
      targetInput.focus();
    } catch (e) {}

    if (targetInput.isContentEditable) {
      await this.insertContentEditable(targetInput, text);
    } else {
      await this.insertInput(targetInput, text);
    }

    // 关闭模态框
    this.hide();
  }

  async insertInput(element, content) {
    // 计算插入位置：优先使用右键时记录的光标，其次使用当前光标，最后追加到末尾
    let start = null;
    let end = null;

    if (this.savedInputSelection && this.savedInputSelection.element === element) {
      start = this.savedInputSelection.start;
      end = this.savedInputSelection.end;
    } else {
      try {
        start = element.selectionStart;
        end = element.selectionEnd;
      } catch (e) {
        // number 等类型不支持选区
        start = null;
      }
    }

    const oldValue = element.value || '';
    if (typeof start !== 'number' || start < 0 || start > oldValue.length) {
      start = oldValue.length;
    }
    if (typeof end !== 'number' || end < start || end > oldValue.length) {
      end = start;
    }

    try {
      element.setSelectionRange(start, end);
    } catch (e) {
      // 某些 input type 不支持 setSelectionRange，忽略后走兜底逻辑
    }

    // 优先使用浏览器原生插入：会派发真实 input 事件，React/Vue 等受控组件能同步状态
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, content);
    } catch (e) {
      inserted = false;
    }

    if (inserted && element.value !== oldValue) {
      return;
    }

    // 兜底：用原生 value setter 写入，绕过框架重写的 setter，确保 change 能被感知
    const newValue = oldValue.slice(0, start) + content + oldValue.slice(end);
    const proto = element.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');

    if (descriptor && descriptor.set) {
      descriptor.set.call(element, newValue);
    } else {
      element.value = newValue;
    }

    const caret = start + content.length;
    try {
      element.setSelectionRange(caret, caret);
    } catch (e) {}

    element.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: content
    }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async insertContentEditable(element, content) {
    const selection = window.getSelection();
    let range = null;

    // 恢复右键时的选区，否则插入到内容末尾
    if (this.savedRange && element.contains(this.savedRange.commonAncestorContainer)) {
      range = this.savedRange.cloneRange();
    }
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
    }

    try {
      element.focus();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
    } catch (e) {}

    const before = element.innerHTML;

    // 优先使用原生插入：Quill / ProseMirror / Lexical 等编辑器依赖 beforeinput / input 事件
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, content);
    } catch (e) {
      inserted = false;
    }

    if (inserted && element.innerHTML !== before) {
      return;
    }

    // 兜底：手动插入文本节点（保留换行），不再整体重写 innerHTML
    const targetRange = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : range;
    const canInsert = targetRange && element.contains(targetRange.commonAncestorContainer);

    if (canInsert) {
      targetRange.deleteContents();
    }

    const lines = content.split('\n');
    const fragment = document.createDocumentFragment();
    lines.forEach((line, index) => {
      if (line) {
        fragment.appendChild(document.createTextNode(line));
      }
      if (index < lines.length - 1) {
        fragment.appendChild(document.createElement('br'));
      }
    });

    if (canInsert) {
      targetRange.insertNode(fragment);
      targetRange.collapse(false);
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(targetRange);
      }
    } else {
      element.appendChild(fragment);
    }

    element.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: content
    }));
  }

  renderNotes() {
    const content = this.$('pastenote-notes-content');
    if (!content) return;

     // 如果是第一次加载或重新渲染，清空容器
     if (this.currentPage === 1) {
       content.innerHTML = '';
       this.renderedCount = 0;
     }

     // 如果没有笔记
     if (this.filteredNotes.length === 0) {
       if (this.currentPage === 1) {
         // 检查是否因为没有选择分类而没有笔记
         const totalNotes = this.notes.length;
         if (totalNotes === 0) {
           content.innerHTML = `
             <div style="
               text-align: center;
               padding: 40px 20px;
               color: #999;
             ">
               <div style="font-size: 36px; margin-bottom: 12px;">📝</div>
               <div style="font-size: 14px; margin-bottom: 6px;">暂无笔记</div>
               <div style="font-size: 12px;">请先创建一些笔记</div>
             </div>
           `;
         } else {
           content.innerHTML = `
             <div style="
               text-align: center;
               padding: 40px 20px;
               color: #999;
             ">
               <div style="font-size: 36px; margin-bottom: 12px;">📂</div>
               <div style="font-size: 14px; margin-bottom: 6px;">该分类下暂无笔记</div>
               <div style="font-size: 12px;">请选择其他分类或创建笔记</div>
             </div>
           `;
         }
       }
       return;
     }

    // 计算要渲染的笔记范围
    const startIndex = (this.currentPage - 1) * this.pageSize;
    const endIndex = Math.min(startIndex + this.pageSize, this.filteredNotes.length);

    // 如果没有更多笔记，移除加载提示
    if (startIndex >= this.filteredNotes.length) {
      const loadingIndicator = this.$('pastenote-loading');
      if (loadingIndicator) {
        loadingIndicator.textContent = '已加载全部笔记';
        loadingIndicator.style.display = 'block';
      }
      return;
    }

    // 渲染当前页的笔记
    for (let i = startIndex; i < endIndex; i++) {
      const note = this.filteredNotes[i];
       const noteItem = document.createElement('div');
       noteItem.className = 'pastenote-note-item';
       
       // 创建时间
       const createTime = new Date(note.createdAt).toLocaleString('zh-CN');

       if (note.pinned) {
         // 置顶笔记：黑底白字，与侧边栏一致
         noteItem.style.cssText = `
           background: #000;
           color: #fff;
           border: 1px solid #000;
           padding: 8px;
           margin-bottom: 8px;
           cursor: pointer;
           position: relative;
         `;
         noteItem.innerHTML = `
           <div style="
             font-weight: 600;
             margin-bottom: 4px;
             padding-right: 40px;
             overflow: hidden;
             text-overflow: ellipsis;
             white-space: nowrap;
             font-size: 14px;
           ">
             ${this.escapeHtml(note.title || '无标题')}
           </div>
           <div style="
             font-size: 12px;
             color: rgba(255, 255, 255, 0.8);
             margin-bottom: 4px;
             padding-right: 40px;
             overflow: hidden;
             text-overflow: ellipsis;
             white-space: nowrap;
           ">
             ${this.escapeHtml(note.content.substring(0, 50))}${note.content.length > 50 ? '...' : ''}
           </div>
           ${note.tags && note.tags.length > 0 ? `
             <div style="
               display: flex;
               gap: 4px;
               flex-wrap: wrap;
               padding-right: 40px;
             ">
               ${note.tags.map(tag => `
                 <span style="
                   font-size: 10px;
                   padding: 1px 4px;
                   border: 1px solid rgba(255, 255, 255, 0.5);
                   color: #fff;
                 ">
                   ${this.escapeHtml(tag)}
                 </span>
               `).join('')}
             </div>
           ` : ''}
           <div style="
             font-size: 10px;
             color: rgba(255, 255, 255, 0.6);
             position: absolute;
             bottom: 1px;
             right: 2px;
           ">${createTime}</div>
         `;
        } else {
          // 普通笔记：应用背景颜色
          const colorStyle = this.getNoteColorStyle(note.color);
          noteItem.style.cssText = `
            background: ${colorStyle.background};
            color: ${colorStyle.color};
            border: 1px solid ${colorStyle.border};
            padding: 8px;
            margin-bottom: 8px;
            cursor: pointer;
            position: relative;
          `;
          noteItem.innerHTML = `
            <div style="
              font-weight: 600;
              margin-bottom: 4px;
              padding-right: 40px;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
              font-size: 14px;
            ">
              ${this.escapeHtml(note.title || '无标题')}
            </div>
            <div style="
              font-size: 12px;
              color: ${colorStyle.previewColor};
              margin-bottom: 4px;
              padding-right: 40px;
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
            ">
              ${this.escapeHtml(note.content.substring(0, 50))}${note.content.length > 50 ? '...' : ''}
            </div>
            ${note.tags && note.tags.length > 0 ? `
              <div style="
                display: flex;
                gap: 4px;
                flex-wrap: wrap;
                padding-right: 40px;
              ">
                ${note.tags.map(tag => `
                  <span style="
                    font-size: 10px;
                    padding: 1px 4px;
                    border: 1px solid ${colorStyle.tagBorder};
                    color: ${colorStyle.previewColor};
                  ">
                    ${this.escapeHtml(tag)}
                  </span>
                `).join('')}
              </div>
            ` : ''}
            <div style="
              font-size: 10px;
              color: ${colorStyle.timeColor};
              position: absolute;
              bottom: 1px;
              right: 2px;
            ">${createTime}</div>
          `;
        }

        // 鼠标悬停效果：只有普通笔记会变，置顶笔记保持黑色
        // 对于有颜色的笔记，悬停时稍微加深颜色而不是变成白色
        if (!note.pinned) {
          const colorStyle = this.getNoteColorStyle(note.color);
          if (note.color && note.color !== 'white') {
            // 有颜色的笔记：悬停时稍微加深
            noteItem.addEventListener('mouseenter', () => {
              noteItem.style.filter = 'brightness(0.9)';
            });
            noteItem.addEventListener('mouseleave', () => {
              noteItem.style.filter = 'none';
            });
          } else {
            // 白色笔记：原来的悬停效果
            noteItem.addEventListener('mouseenter', () => {
              noteItem.style.background = '#f5f5f5';
            });
            noteItem.addEventListener('mouseleave', () => {
              noteItem.style.background = '#fff';
            });
          }
        }

      // 有图片链接时，添加图片预览浮层（全部用 inline style）
      if (note.imageUrl && note.imageUrl.trim()) {
        const previewDiv = document.createElement('div');
        previewDiv.className = 'pastenote-img-preview';
        previewDiv.style.cssText = 'position:fixed;z-index:2147483648;pointer-events:none;opacity:0;transition:opacity 0.2s;min-width:100px;min-height:60px;max-width:380px;max-height:300px;overflow:hidden;background:#fff;border:1px solid #ddd;border-radius:8px;box-shadow:0 4px 20px rgba(0,0,0,0.15);padding:4px;display:block;';
        const img = document.createElement('img');
        img.src = note.imageUrl;
        img.style.cssText = 'width:auto;max-width:100%;max-height:290px;object-fit:contain;border-radius:4px;display:block;';
        img.onerror = function() {
          img.style.display = 'none';
        };
        previewDiv.appendChild(img);
        document.body.appendChild(previewDiv);

        noteItem.addEventListener('mouseenter', () => {
          if (!this.imageHoverEnabled) return;
          const rect = noteItem.getBoundingClientRect();
          const previewWidth = 380;
          const previewHeight = 300;

          let left = rect.right + 8;
          let top = rect.bottom - previewHeight;
          if (top < 10) top = rect.top;
          if (left + previewWidth > window.innerWidth - 10) {
            left = rect.left - previewWidth - 8;
          }
          if (left < 10) {
            left = rect.left;
            top = rect.bottom + 6;
          }
          if (top + previewHeight > window.innerHeight - 10) {
            top = window.innerHeight - previewHeight - 10;
          }
          if (top < 10) top = 10;

          previewDiv.style.left = left + 'px';
          previewDiv.style.top = top + 'px';
          previewDiv.style.opacity = '1';
        });

        noteItem.addEventListener('mouseleave', () => {
          previewDiv.style.opacity = '0';
        });
      }

      // 点击插入内容到输入框
      noteItem.addEventListener('click', () => {
        // 检查是否有 url 标签（不区分大小写）
        const tags = Array.isArray(note.tags) ? note.tags : [];
        const hasUrlTag = tags.some(tag => String(tag).toLowerCase() === 'url');
        if (hasUrlTag) {
          // 以换行为分界线：第一部分是URL，第二部分是prompt
          const parts = note.content.split('\n\n');
          const firstLine = parts[0].trim();
          const prompt = parts.slice(1).join('\n\n').trim();

          // 第一行必须是http开头才作为URL处理
          if (firstLine && firstLine.startsWith('http')) {
            window.open(firstLine, '_blank');
            if (prompt) {
              this.insertNoteContent(prompt);
            } else {
              this.hide();
            }
          } else {
            // 第一行不是http开头，降级为普通插入
            this.insertNoteContent(note.content || '');
          }
        } else {
          this.insertNoteContent(note.content || '');
        }
      });

      content.appendChild(noteItem);
      this.renderedCount = endIndex;
    }

    // 更新加载提示
    this.updateLoadingIndicator();
  }

   filterNotes(keyword) {
       const content = this.$('pastenote-notes-content');
       if (!content) return;

       // 根据选中的分类过滤
       this.filteredNotes = [...this.notes];

       // NSFW过滤：开启时排除带有NSFW标签的笔记
       if (this.nsfwFilterEnabled) {
         this.filteredNotes = this.filteredNotes.filter(note =>
           !note.tags || !note.tags.some(tag => tag.toLowerCase() === 'nsfw')
         );
       }

       // 已归档的笔记不参与右键插入列表
       this.filteredNotes = this.filteredNotes.filter(note => !note.archived);


       if (this.currentCategory && this.currentCategory !== 'all') {
         this.filteredNotes = this.filteredNotes.filter(note => note.category === this.currentCategory);
       }

       // 根据选中的标签过滤
       if (this.selectedTag) {
         this.filteredNotes = this.filteredNotes.filter(note =>
           note.tags && note.tags.includes(this.selectedTag)
         );
       }

       // 再根据关键词过滤
       if (keyword) {
         this.filteredNotes = this.filteredNotes.filter(note =>
           (note.title || '').toLowerCase().includes(keyword.toLowerCase()) ||
           (note.content || '').toLowerCase().includes(keyword.toLowerCase()) ||
           (note.tags && note.tags.some(tag => tag.toLowerCase().includes(keyword.toLowerCase())))
         );
       }

       // 置顶笔记排在前面，非置顶的按创建时间倒序排列（与popup/sidebar保持一致）
       this.filteredNotes.sort((a, b) => {
         if (a.pinned && !b.pinned) return -1;
         if (!a.pinned && b.pinned) return 1;
         // 都是置顶或都不是置顶时，按创建时间倒序（新的在前）
         return new Date(b.createdAt) - new Date(a.createdAt);
       });

       this.currentPage = 1;
       this.renderedCount = 0;

       if (this.filteredNotes.length === 0) {
         content.innerHTML = '';
         content.innerHTML = `
           <div style="
             text-align: center;
             padding: 40px 20px;
             color: #999;
           ">
             <div style="font-size: 36px; margin-bottom: 12px;">🔍</div>
             <div>没有找到匹配的笔记</div>
           </div>
         `;
         return;
       }

       this.renderNotes();
     }

  handleKeyboard(event) {
    if (!this.modal || this.modal.style.display === 'none') {
      return;
    }

    // ESC 关闭
    if (event.key === 'Escape') {
      event.preventDefault();
      this.hide();
    }
  }

  updateLoadingIndicator() {
    const content = this.$('pastenote-notes-content');
    if (!content) return;

    // 创建或更新加载提示
    let loadingIndicator = this.$('pastenote-loading');

    if (this.renderedCount < this.filteredNotes.length) {
      if (!loadingIndicator) {
        loadingIndicator = document.createElement('div');
        loadingIndicator.id = 'pastenote-loading';
        loadingIndicator.style.cssText = `
          text-align: center;
          padding: 20px;
          color: #999;
          font-size: 14px;
          display: none;
        `;
        loadingIndicator.textContent = '加载中...';
        content.appendChild(loadingIndicator);
      }
      loadingIndicator.style.display = 'none';
    } else {
      // 不显示"已加载全部笔记"，直接隐藏加载提示
      if (loadingIndicator) {
        loadingIndicator.style.display = 'none';
      }
    }
  }

  bindScrollEvent() {
    const content = this.$('pastenote-notes-content');
    if (!content) {
      return;
    }

    // 移除旧的监听器（如果存在）
    if (this.scrollHandler) {
      content.removeEventListener('scroll', this.scrollHandler);
    }

    // 创建并绑定新的监听器
    this.scrollHandler = () => {
      // 如果正在加载或已加载全部，不处理
      if (this.isLoading || this.renderedCount >= this.filteredNotes.length) {
        return;
      }

      // 计算滚动位置
      const scrollTop = content.scrollTop || 0;
      const scrollHeight = content.scrollHeight || 0;
      const clientHeight = content.clientHeight || 0;

      // 当滚动到距离底部150px时开始加载
      const threshold = 150;
      const distanceToBottom = scrollHeight - scrollTop - clientHeight;

      // 使用更宽松的条件：距离底部小于等于阈值时触发
      if (distanceToBottom <= threshold) {
        this.loadMoreNotes();
      }
    };

    content.addEventListener('scroll', this.scrollHandler);
  }

  async loadMoreNotes() {
    if (this.isLoading) return;

    this.isLoading = true;

    const loadingIndicator = this.$('pastenote-loading');
    if (loadingIndicator) {
      loadingIndicator.textContent = '加载中...';
      loadingIndicator.style.display = 'block';
    }

    // 模拟异步加载延迟
    await new Promise(resolve => setTimeout(resolve, 300));

    this.currentPage++;
    this.renderNotes();

    this.isLoading = false;

    // 隐藏加载提示
    if (loadingIndicator) {
      loadingIndicator.style.display = 'none';
    }
  }
}

// 创建全局模态框实例
const pastenoteModal = new PasteNoteModal();

// 监听来自 background 的消息
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'openModal') {
    pastenoteModal.show();
    return true;
  }
});