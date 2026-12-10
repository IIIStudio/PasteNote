// 侧边栏交互；数据兼容、筛选和排序规则由 noteData.js 统一维护。

class MemosPlugin {
  constructor() {
    this.notes = [];
    this.filteredNotes = [];
    this.categories = {
      "default": []
    }; // 分类数据结构
    this.currentCategory = 'default'; // 当前选中的分类
    this.currentFilter = { search: '', tags: [] };
    this.currentTabInfo = null; // 保存当前标签页信息
    this.currentPage = 1;
    this.pageSize = 20;
    this.isLoading = false;
    this.renderedCount = 0;
    this.imageHoverEnabled = true;
    this.nsfwFilterEnabled = false; // NSFW过滤开关
    this.archiveFilterEnabled = true; // 归档过滤开关（默认开启：隐藏已归档笔记）
    this.ready = this.init();
    this.ready.catch(error => {
      console.error('PasteNote initialization failed:', error);
      this.showToast('加载笔记失败：' + error.message);
    });
  }

  async init() {
    await Promise.all([this.loadNotes(), this.getCurrentTabInfo()]);
    this.bindEvents();
    this.bindTagInputEvents();
    this.bindCategoryModalEvents();
    this.bindCategoryContextMenu();
    this.bindRenameCategoryModal();
    this.bindConfirmModalEvents();
    this.bindAlertModalEvents();
    // 所有偏好已加载，首次渲染即可应用分类与筛选设置。
    this.filterNotes();
    this.renderCategories();
    this.renderTags();
    this.renderCalendar();
    this.updateSyncButtons();
    this.listenForTabChanges();
    this.bindScrollEvent();
    // 监听容器宽度变化，重新渲染热力图（防抖），使列数随侧边栏宽度自适应。
    const calWrap = document.querySelector('.calendar-container');
    let resizeTimer = null;
    const debouncedRender = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => this.renderCalendar(), 150);
    };
    if (calWrap && window.ResizeObserver) {
      new ResizeObserver(debouncedRender).observe(calWrap);
    } else {
      window.addEventListener('resize', debouncedRender);
    }
    this.saveLastCategory();
  }

  async loadNotes() {
    const result = await chrome.storage.local.get([
      'memos_notes', 'memos_categories', 'lastSelectedCategory',
      'imageHoverEnabled', 'nsfwFilterEnabled', 'archiveFilterEnabled'
    ]);
    const data = PasteNoteData.normalizeData({
      memos_notes: result.memos_notes ?? [],
      memos_categories: result.memos_categories
    });
    this.notes = data.memos_notes;
    this.categories = data.memos_categories;
    this.currentCategory = typeof result.lastSelectedCategory === 'string' && Object.hasOwn(this.categories, result.lastSelectedCategory)
      ? result.lastSelectedCategory : 'default';
    this.imageHoverEnabled = result.imageHoverEnabled !== false;
    this.nsfwFilterEnabled = result.nsfwFilterEnabled === true;
    this.archiveFilterEnabled = result.archiveFilterEnabled !== false;
    document.getElementById('imageHoverToggle').checked = this.imageHoverEnabled;
    document.getElementById('nsfwFilterToggle').checked = this.nsfwFilterEnabled;
    document.getElementById('archiveFilterToggle').checked = this.archiveFilterEnabled;
    this.applyImageHoverState(this.imageHoverEnabled);
  }

  getDataSnapshot() {
    return { memos_notes: this.notes, memos_categories: this.categories };
  }

  async saveNotes({ sync = true } = {}) {
    await chrome.storage.local.set(this.getDataSnapshot());
    // 如果启用了云同步，自动上传到云端
    if (sync) this.syncToCloud();
  }

  async replaceData(data, { sync = true } = {}) {
    const normalized = PasteNoteData.normalizeData(data);
    // 校验并成功写入后再替换界面数据，失败时保留当前笔记。
    await chrome.storage.local.set(normalized);
    this.notes = normalized.memos_notes;
    this.categories = normalized.memos_categories;
    if (!Object.hasOwn(this.categories, this.currentCategory)) this.currentCategory = 'default';
    this.currentFilter.tags = [];
    this.renderedCount = 0;
    this.filterNotes();
    this.renderCategories();
    this.renderTags();
    this.renderCalendar();
    await this.saveLastCategory();
    if (sync) this.syncToCloud();
  }

   async getCurrentTabInfo() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        this.currentTabInfo = {
          url: tab.url,
          title: tab.title
        };
      }
    } catch (error) {
    }
  }

    listenForTabChanges() {
      // 监听来自 background 的消息
      chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.type === 'tabChanged' || message.type === 'tabUpdated') {
          this.currentTabInfo = {
            url: message.url,
            title: message.title
          };
        }
      });
    }

   // 分类管理方法
   addCategory(categoryName) {
     if (!categoryName || Object.hasOwn(this.categories, categoryName)) {
       return false;
     }
     Object.defineProperty(this.categories, categoryName, { value: [], enumerable: true, writable: true, configurable: true });
     this.saveNotes();
     this.renderCategories();
     return true;
   }

  // 保存当前分类到存储
  async saveLastCategory() {
    try {
      await chrome.storage.local.set({ lastSelectedCategory: this.currentCategory });
    } catch (error) {
    }
  }

  // 切换图片预览开关
  async toggleImageHover(enabled) {
    this.imageHoverEnabled = enabled;
    this.applyImageHoverState(enabled);
    try {
      await chrome.storage.local.set({ imageHoverEnabled: enabled });
    } catch (error) {
    }
  }

  // 应用图片预览开关状态到 DOM
  applyImageHoverState(enabled) {
    const notesSection = document.querySelector('.notes-section');
    if (notesSection) {
      notesSection.classList.toggle('image-hover-disabled', !enabled);
    }
  }

  // 切换NSFW过滤开关
  async toggleNsfwFilter(enabled) {
    this.nsfwFilterEnabled = enabled;
    try {
      await chrome.storage.local.set({ nsfwFilterEnabled: enabled });
    } catch (error) {
    }
    this.filterNotes();
  }

  // 切换归档过滤开关
  async toggleArchiveFilter(enabled) {
    this.archiveFilterEnabled = enabled;
    try {
      await chrome.storage.local.set({ archiveFilterEnabled: enabled });
    } catch (error) {
    }
    this.filterNotes();
    this.renderTags();
  }

  // 切换笔记归档状态
  async toggleArchive(noteId, noteEl) {
    const index = this.notes.findIndex(n => n.id === noteId);
    if (index === -1) return;
    const note = this.notes[index];

    if (note.archived) {
      // 取消归档：笔记保持显示，仅更新样式与按钮
      note.archived = false;
      note.updatedAt = new Date().toISOString();
      await this.saveNotes();
      if (noteEl) {
        noteEl.classList.remove('archived');
        this.updateArchiveBadge(noteEl, false);
        const btn = noteEl.querySelector('.note-archive-btn');
        if (btn) {
          btn.classList.remove('archived');
          btn.title = '归档';
        }
      }
      this.renderCalendar();
      this.showToast('已取消归档');
      return;
    }

    // 归档
    note.archived = true;
    note.updatedAt = new Date().toISOString();
    await this.saveNotes();

    if (this.archiveFilterEnabled && noteEl) {
      // 归档开关开启时从列表隐藏：向右滑动消失，下方笔记上移
      this.animateSlideOut(noteEl, () => {
        this.filterNotes();
        this.renderTags();
        this.renderCalendar();
      });
    } else {
      // 归档开关关闭时仍显示：灰化并同步更新按钮与归档标签
      if (noteEl) {
        noteEl.classList.add('archived');
        this.updateArchiveBadge(noteEl, true);
        const btn = noteEl.querySelector('.note-archive-btn');
        if (btn) {
          btn.classList.add('archived');
          btn.title = '取消归档';
        }
      }
      this.renderTags();
      this.renderCalendar();
    }
    this.showToast('笔记已归档');
  }

  // 在笔记卡片右上角添加/移除「归档」标签（用于增量更新）
  updateArchiveBadge(noteEl, archived) {
    if (!noteEl) return;
    const existing = noteEl.querySelector('.note-archived-badge');
    if (archived) {
      if (existing) return;
      const badge = document.createElement('div');
      badge.className = 'note-archived-badge';
      badge.textContent = '归档';
      const categoryEl = noteEl.querySelector('.note-category');
      if (categoryEl) {
        categoryEl.insertAdjacentElement('afterend', badge);
      } else {
        noteEl.appendChild(badge);
      }
    } else if (existing) {
      existing.remove();
    }
  }

  // 向右滑出并收拢高度，使下方笔记上移
  animateSlideOut(el, done) {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      // 动画结束后立即移除元素，避免残留导致横向溢出
      if (el && el.parentNode) el.parentNode.removeChild(el);
      if (typeof done === 'function') done();
    };

    if (!el || typeof el.animate !== 'function') {
      finish();
      return;
    }

    const style = getComputedStyle(el);
    const from = {
      transform: 'translateX(0)',
      opacity: 1,
      height: el.offsetHeight + 'px',
      marginBottom: style.marginBottom,
      paddingTop: style.paddingTop,
      paddingBottom: style.paddingBottom,
      borderTopWidth: style.borderTopWidth,
      borderBottomWidth: style.borderBottomWidth
    };
    const to = {
      transform: 'translateX(120%)',
      opacity: 0,
      height: '0px',
      marginBottom: '0px',
      paddingTop: '0px',
      paddingBottom: '0px',
      borderTopWidth: '0px',
      borderBottomWidth: '0px'
    };

    el.classList.add('sliding-out');
    const anim = el.animate([from, to], {
      duration: 380,
      easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
      fill: 'forwards'
    });
    anim.onfinish = finish;
    // 兜底：动画被中断时也要收尾
    setTimeout(finish, 600);
  }

   async deleteCategory(categoryName) {
     if (categoryName === 'default') {
       this.showToast('默认分类不能删除');
       return false;
     }

     // 如果删除的是当前选中的分类，切换到默认分类
     if (this.currentCategory === categoryName) {
       this.currentCategory = 'default';
       this.saveLastCategory();
     }

     if (Object.hasOwn(this.categories, categoryName)) {
       // 删除该分类下的所有笔记
       this.notes = this.notes.filter(note => note.category !== categoryName);
       delete this.categories[categoryName];
       this.saveNotes();

       this.renderCategories();
       this.renderTags();
       this.filterNotes();
       this.renderCalendar();

       this.showToast(`分类"${categoryName}"已删除，相关笔记已彻底删除`);
       return true;
     }
     return false;
   }

  switchCategory(categoryName) {
    if (Object.hasOwn(this.categories, categoryName)) {
      this.currentCategory = categoryName;
      this.currentFilter.tags = [];
      this.filterNotes();
      this.renderCategories();
      this.renderTags();
      // 保存当前分类到存储
      this.saveLastCategory();
    }
  }

     renderCategories() {
       const container = document.getElementById('categoriesContainer');
       if (!container) return;

       // 完全重建分类容器内容
       const defaultBtn = container.querySelector('button[data-category="default"]');
       const addBtn = container.querySelector('#addCategoryBtn');

       // 清空容器
       container.innerHTML = '';

       // 先添加默认按钮
       if (defaultBtn) {
         container.appendChild(defaultBtn);
       }

       // 紧接着添加添加按钮
       if (addBtn) {
         container.appendChild(addBtn);
       }

       // 为每个分类创建按钮（除了默认分类），追加到添加按钮后面
       Object.keys(this.categories).forEach(category => {
         if (category !== 'default') {
           const btn = document.createElement('button');
           btn.className = 'btn btn-small category-btn' + (category === this.currentCategory ? ' active' : '');
           btn.textContent = category;
           btn.dataset.category = category;

           // 右键菜单
           btn.addEventListener('contextmenu', (e) => {
             e.preventDefault();
             e.stopPropagation();
             this.showCategoryContextMenu(e, category);
           });

           // 直接追加到容器末尾
           container.appendChild(btn);
         }
        });

       // 更新默认按钮的激活状态 - 只有当前选中分类是default时才激活
       if (defaultBtn) {
         if (this.currentCategory === 'default') {
           defaultBtn.classList.add('active');
         } else {
           defaultBtn.classList.remove('active');
         }
       }

      }

   changeNoteColor(noteId, color) {
    const noteIndex = this.notes.findIndex(note => note.id === noteId);
    if (noteIndex !== -1) {
      this.notes[noteIndex].color = color;
      this.saveNotes();
      this.filterNotes();
      this.showToast('笔记颜色已更新');
    }
  }

  getColorClassName(color) {
    const colorMap = {
      'ffe66e': 'yellow',
      'a1ef9b': 'green',
      'ffafdf': 'pink',
      'd7afff': 'purple',
      '9edfff': 'lightblue',
      'e0e0e0': 'lightgray',
      '767676': 'gray'
    };
    return colorMap[color] || '';
  }

  applyColorToEditor(color = this.currentColor) {
    const modal = document.getElementById('noteModal');
    if (modal.style.display === 'block') {
      const titleInput = document.getElementById('noteTitle');
      const contentTextarea = document.getElementById('noteContent');
      
      if (color === '767676') {
        // 灰色背景，字体改为白色
        titleInput.style.backgroundColor = '#767676';
        titleInput.style.color = '#ffffff';
        contentTextarea.style.backgroundColor = '#767676';
        contentTextarea.style.color = '#ffffff';
      } else {
        // 其他颜色，恢复默认样式
        titleInput.style.backgroundColor = '';
        titleInput.style.color = '';
        contentTextarea.style.backgroundColor = '';
        contentTextarea.style.color = '';
      }
    }
  }

   async syncToCloud() {
     try {
       const config = await this.getCloudConfig();
       if (!config || typeof CloudSync === 'undefined') return;
       const sync = new CloudSync(config);
       await sync.upload(this.getDataSnapshot());
     } catch (err) {
       console.warn('自动云同步失败:', err);
       this.showToast('本地已保存，云同步失败：' + err.message);
     }
   }

     bindEvents() {
       const searchInput = document.getElementById('searchInput');
       const clearBtn = document.getElementById('clearSearchBtn');
       
       searchInput.addEventListener('input', (e) => {
         this.currentFilter.search = e.target.value;
         this.filterNotes();
         clearBtn.classList.toggle('visible', e.target.value.length > 0);
       });

       clearBtn.addEventListener('click', () => {
         searchInput.value = '';
         this.currentFilter.search = '';
         this.filterNotes();
         clearBtn.classList.remove('visible');
       });

       // 每个侧边栏只绑定一次，避免每次渲染为每张卡片增加全局监听器。
       document.addEventListener('click', (e) => {
         document.querySelectorAll('.color-picker-container.expanded').forEach(picker => {
           if (!picker.contains(e.target)) picker.classList.remove('expanded');
         });
       });

      // 分类容器事件委托 - 处理分类切换
      document.getElementById('categoriesContainer').addEventListener('click', (e) => {
        // 处理分类切换
        const categoryBtn = e.target.closest('button[data-category]');
        if (categoryBtn && categoryBtn.id !== 'addCategoryBtn') {
          const categoryName = categoryBtn.dataset.category;
          this.switchCategory(categoryName);
        }
      });

     // 添加分类按钮事件
     document.getElementById('addCategoryBtn').addEventListener('click', () => {
       this.showCategoryModal();
     });

     document.getElementById('addUrlNoteBtn').addEventListener('click', () => {
       this.addUrlNote();
     });

     document.getElementById('addNoteBtn').addEventListener('click', () => {
       this.showNoteModal();
     });

    document.getElementById('saveNoteBtn').addEventListener('click', () => {
      this.saveNote();
    });

    document.getElementById('cancelBtn').addEventListener('click', () => {
      this.hideNoteModal();
    });

     // 删除笔记按钮已移除，不需要绑定事件

     // 笔记模态框关闭 - 使用统一的关闭触发器
      document.querySelectorAll('.modal-close-trigger[data-target="noteModal"]').forEach(el => {
        el.addEventListener('click', () => {
          this.hideNoteModal();
        });
      });

      // 笔记模态框右上角 X 按钮关闭
      document.querySelector('#noteModal .close').addEventListener('click', () => {
        this.hideNoteModal();
      });

     // 同步模态框事件
     document.getElementById('syncBtn').addEventListener('click', () => {
       this.showSyncModal();
     });

     // 同步模态框关闭 - 使用统一的关闭触发器
      document.querySelectorAll('.modal-close-trigger[data-target="syncModal"]').forEach(el => {
        el.addEventListener('click', () => {
          this.hideSyncModal();
        });
      });

      // 同步模态框右上角 X 按钮关闭
      document.querySelector('#syncModal .close').addEventListener('click', () => {
        this.hideSyncModal();
      });

    document.getElementById('enableCloudSync').addEventListener('change', (e) => {
      document.getElementById('cloudConfigSection').style.display =
        e.target.checked ? 'block' : 'none';
    });

    document.getElementById('saveSyncConfig').addEventListener('click', () => {
      this.saveSyncConfig();
    });

    document.getElementById('importBtn').addEventListener('click', () => {
      this.importNotes();
    });

    document.getElementById('exportBtn').addEventListener('click', () => {
      this.exportNotes();
    });

    // 图片上传按钮
    document.getElementById('uploadImageBtn').addEventListener('click', () => {
      document.getElementById('imageFileInput').click();
    });

    document.getElementById('imageFileInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        this.uploadImage(file);
      }
      e.target.value = '';
    });

    // 图片预览开关
    document.getElementById('imageHoverToggle').addEventListener('change', (e) => {
      this.toggleImageHover(e.target.checked);
    });

    // NSFW过滤开关
    document.getElementById('nsfwFilterToggle').addEventListener('change', (e) => {
      this.toggleNsfwFilter(e.target.checked);
    });

    // 归档过滤开关
    document.getElementById('archiveFilterToggle').addEventListener('change', (e) => {
      this.toggleArchiveFilter(e.target.checked);
    });

    // 标签列表和分类列表鼠标拖动功能
    this.setupDragScroll(document.getElementById('tagsContainer'));
    this.setupDragScroll(document.getElementById('categoriesContainer'), {
      shouldSkip: (e) => e.target.closest('#addCategoryBtn') || e.button === 2
    });
  }

  setupDragScroll(element, options = {}) {
    if (!element) return;

    let isDown = false;
    let startX;
    let scrollLeft;

    element.addEventListener('mousedown', (e) => {
      if (options.shouldSkip && options.shouldSkip(e)) return;
      isDown = true;
      element.classList.add('active');
      startX = e.pageX - element.offsetLeft;
      scrollLeft = element.scrollLeft;
    });

    element.addEventListener('mouseleave', () => {
      isDown = false;
      element.classList.remove('active');
    });

    element.addEventListener('mouseup', () => {
      isDown = false;
      element.classList.remove('active');
    });

    element.addEventListener('mousemove', (e) => {
      if (!isDown) return;
      e.preventDefault();
      const x = e.pageX - element.offsetLeft;
      const walk = (x - startX) * 2;
      element.scrollLeft = scrollLeft - walk;
    });
  }

  filterNotes() {
    this.filteredNotes = PasteNoteData.filterNotes(this.notes, {
      search: this.currentFilter.search,
      tags: this.currentFilter.tags,
      category: this.currentCategory,
      hideNsfw: this.nsfwFilterEnabled,
      hideArchived: this.archiveFilterEnabled,
      searchAllCategories: true
    });

    // 记住之前已渲染的数量，避免编辑/分类变更后滚动位置丢失
    const previousCount = this.renderedCount;
    this.currentPage = 1;
    this.renderNotes();
    // 补齐之前已加载的所有页面
    while (this.renderedCount < Math.min(previousCount, this.filteredNotes.length)) {
      this.currentPage++;
      this.renderNotes();
    }
  }

  renderNotes() {
    const container = document.getElementById('notesList');

    // 如果是第一次加载或重新渲染，清空容器
    if (this.currentPage === 1) {
      container.innerHTML = '';
      this.renderedCount = 0;
    }

    // 计算要渲染的笔记范围
    const startIndex = (this.currentPage - 1) * this.pageSize;
    const endIndex = Math.min(startIndex + this.pageSize, this.filteredNotes.length);

    if (startIndex >= this.filteredNotes.length) return;

    // 渲染当前页的笔记
    const fragment = document.createDocumentFragment();
    for (let i = startIndex; i < endIndex; i++) {
      const note = this.filteredNotes[i];
      const noteId = PasteNoteData.escapeHtml(note.id);
      const div = document.createElement('div');
      let className = 'note-item';
      if (note.pinned) {
        className += ' pinned';
      } else if (note.color && note.color !== 'white') {
        className += ' ' + this.getColorClassName(note.color);
      }
      if (note.archived) {
        className += ' archived';
      }
      div.className = className;

      let titleHtml = '';
      if (note.title && note.title.trim()) {
        titleHtml = `<div class="note-title">${PasteNoteData.escapeHtml(note.title)}</div>`;
      }

      let imageHtml = '';
      let imageBtnHtml = '';
      if (note.imageUrl && note.imageUrl.trim()) {
        imageHtml = '<div class="note-image-preview"><img alt=""></div>';
        imageBtnHtml = `<button class="note-image-btn" data-note-id="${noteId}" title="显示图片"><span class="image-icon-wrap"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="loader-spin"><circle cx="12" cy="12" r="10"/><path d="M22 12a1 1 0 0 1-10 0 1 1 0 0 0-10 0"/><path d="M7 20.7a1 1 0 1 1 5-8.7 1 1 0 1 0 5-8.6"/><path d="M7 3.3a1 1 0 1 1 5 8.6 1 1 0 1 0 5 8.6"/></g></svg></span></button>`;
      }

      const createTime = new Date(note.createdAt).toLocaleString('zh-CN');

      div.innerHTML = `
        ${titleHtml}
        ${imageHtml}
        <div class="note-preview">${PasteNoteData.escapeHtml(note.content.substring(0, 50))}${note.content.length > 50 ? '...' : ''}</div>
        <div class="note-tags">
          ${note.tags.map(tag => `<span class="note-tag">${PasteNoteData.escapeHtml(tag)}</span>`).join('')}
        </div>
        <div class="note-category">${PasteNoteData.escapeHtml(note.category !== 'default' ? note.category : '默认')}</div>
        ${note.archived ? '<div class="note-archived-badge">归档</div>' : ''}
        <div class="note-time">${createTime}</div>
        <div class="note-actions">
          <div class="color-picker-container" data-note-id="${noteId}">
            <button class="color-picker-toggle" style="background: ${note.color === 'white' ? '#ffffff' : '#' + note.color}; ${note.color === 'white' ? 'border: 1px solid #ccc;' : ''}"></button>
            <div class="color-picker-dropdown">
              <button class="color-btn small ${note.color === 'white' ? 'active' : ''}" data-color="white" style="background: white; border: 1px solid #ccc;"></button>
              <button class="color-btn small" data-color="ffe66e" style="background: #ffe66e;"></button>
              <button class="color-btn small" data-color="a1ef9b" style="background: #a1ef9b;"></button>
              <button class="color-btn small" data-color="ffafdf" style="background: #ffafdf;"></button>
              <button class="color-btn small" data-color="d7afff" style="background: #d7afff;"></button>
              <button class="color-btn small" data-color="9edfff" style="background: #9edfff;"></button>
              <button class="color-btn small" data-color="e0e0e0" style="background: #e0e0e0;"></button>
              <button class="color-btn small" data-color="767676" style="background: #767676;"></button>
            </div>
          </div>
          <button class="note-pin-btn ${note.pinned ? 'pinned' : ''}" data-note-id="${noteId}" title="${note.pinned ? '取消置顶' : '置顶'}"><span class="pin-icon-wrap">${note.pinned ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89"/><path class="pin-off-slash" d="m2 2 20 20" stroke-dasharray="29"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"/></svg>' : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="17" x2="12" y2="22"/><path d="M9 10.8c0 .8-.4 1.5-1.1 1.8l-1.8.9c-.7.3-1.1 1-1.1 1.8v.8c0 .6.4 1 1 1h12c.6 0 1-.4 1-1v-.8c0-.8-.4-1.5-1.1-1.8l-1.8-.9c-.7-.3-1.1-1-1.1-1.8v-3.8c0-.6.4-1 1-1 1.1 0 2-.9 2-2s-.9-2-2-2h-8c-1.1 0-2 .9-2 2s.9 2 2 2 1 .4 1 1v3.8Z"/></svg>'}</span></button>
          <button class="note-edit-btn" data-note-id="${noteId}" title="编辑"><span class="edit-icon-wrap"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m11 10 3 3"/><path d="M6.5 21A3.5 3.5 0 1 0 3 17.5a2.62 2.62 0 0 1-.708 1.792A1 1 0 0 0 3 21z"/><path d="M9.969 17.031 21.378 5.624a1 1 0 0 0-3.002-3.002L6.967 14.031"/></svg></span></button>
          ${imageBtnHtml}
          <button class="note-archive-btn${note.archived ? ' archived' : ''}" data-note-id="${noteId}" title="${note.archived ? '取消归档' : '归档'}"><span class="archive-icon-wrap"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/></svg></span></button>
          <button class="note-delete-btn" data-note-id="${noteId}" title="删除"><span class="delete-icon-wrap"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><g class="trash-lid"><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><path d="M3 6h18"/></g><path class="trash-body" d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><g class="trash-lines"><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></g></svg></span></button>
        </div>
      `;

      // 点击图标按钮在屏幕内显示全图（灯箱）
      if (note.imageUrl && note.imageUrl.trim()) {
        const imgBtn = div.querySelector('.note-image-btn');
        imgBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.showImageLightbox(note.imageUrl);
        });

        // 图片浮层预览定位：图片右边缘对齐笔记右边缘，优先显示在下方，空间不足时显示在上方
        const previewEl = div.querySelector('.note-image-preview');
        const previewImage = previewEl.querySelector('img');
        previewImage.onerror = () => { previewImage.style.display = 'none'; };
        div.addEventListener('mouseenter', () => {
          if (!this.imageHoverEnabled) return;
          if (!previewImage.hasAttribute('src')) previewImage.src = note.imageUrl;
          const rect = div.getBoundingClientRect();
          const previewMaxHeight = 350; // 匹配 CSS .note-image-preview max-height

          previewEl.style.right = (window.innerWidth - rect.right - 7) + 'px';
          previewEl.style.left = 'auto';

          // 判断下方是否有足够空间显示图片预览
          if (rect.bottom + previewMaxHeight > window.innerHeight) {
            // 空间不足，显示在笔记项上方
            previewEl.style.top = 'auto';
            previewEl.style.bottom = (window.innerHeight - rect.top) + 'px';
          } else {
            // 空间足够，显示在笔记项下方
            previewEl.style.top = rect.bottom + 'px';
            previewEl.style.bottom = 'auto';
          }
        });
      }

      // 单击复制笔记内容
      div.addEventListener('click', (e) => {
        // 如果点击的是编辑、删除、置顶、图片按钮或颜色选择器，不触发复制
        if (e.target.closest('.note-actions')) {
          return;
        }
        // 检查是否有 url 标签（不区分大小写）
        const hasUrlTag = note.tags.some(tag => tag.toLowerCase() === 'url');
        if (hasUrlTag) {
          // 以换行为分界线，第一行必须是http开头
          const parts = note.content.split('\n\n');
          const firstLine = parts[0].trim();
          if (firstLine && firstLine.startsWith('http')) {
            window.open(firstLine, '_blank');
          } else {
            // 第一行不是http开头，降级为普通复制
            navigator.clipboard.writeText(note.content).then(() => {
              this.showToast('已复制笔记内容');
            });
          }
        } else {
          // 否则复制笔记内容
          navigator.clipboard.writeText(note.content).then(() => {
            this.showToast('已复制笔记内容');
          });
        }
      });

      // 颜色选择器：点击 toggle 按钮展开/折叠
      const colorPicker = div.querySelector('.color-picker-container');
      const toggleBtn = colorPicker.querySelector('.color-picker-toggle');
      const dropdown = colorPicker.querySelector('.color-picker-dropdown');
      
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        // 切换展开/折叠
        colorPicker.classList.toggle('expanded');
      });
      
      // 选择颜色
      dropdown.addEventListener('click', (e) => {
        e.stopPropagation();
        const colorBtn = e.target.closest('.color-btn.small');
        if (colorBtn) {
          const color = colorBtn.dataset.color;
          this.changeNoteColor(note.id, color);
          
          // 更新 toggle 按钮的颜色
          toggleBtn.style.background = color === 'white' ? '#ffffff' : '#' + color;
          if (color === 'white') {
            toggleBtn.style.border = '1px solid #ccc';
          } else {
            toggleBtn.style.border = 'none';
          }
          
          // 更新激活状态
          dropdown.querySelectorAll('.color-btn.small').forEach(btn => {
            btn.classList.toggle('active', btn === colorBtn);
          });
          
          // 折叠回去
          colorPicker.classList.remove('expanded');
        }
      });
      
      // 置顶按钮点击事件
      const pinBtn = div.querySelector('.note-pin-btn');
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const actualIndex = this.notes.findIndex(n => n.id === note.id);
        this.notes[actualIndex].pinned = !this.notes[actualIndex].pinned;
        this.saveNotes();
        this.filterNotes();
      });

      // 编辑按钮点击事件
      const editBtn = div.querySelector('.note-edit-btn');
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const actualIndex = this.notes.findIndex(n => n.id === note.id);
        this.showNoteModal(actualIndex);
      });

      // 删除按钮点击事件
      const deleteBtn = div.querySelector('.note-delete-btn');
      deleteBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (await this.showConfirm('删除笔记', '确定删除此笔记？')) {
          const actualIndex = this.notes.findIndex(n => n.id === note.id);
          this.notes.splice(actualIndex, 1);
          this.saveNotes();
          this.filterNotes();
          this.renderTags();
          this.renderCalendar();
          this.showToast('笔记已删除');
        }
      });

      // 归档按钮点击事件
      const archiveBtn = div.querySelector('.note-archive-btn');
      if (archiveBtn) {
        archiveBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleArchive(note.id, div);
        });
      }

      fragment.appendChild(div);
      this.renderedCount = endIndex;
    }
    container.appendChild(fragment);

  }

  renderTags() {
    // 只获取当前分类下的笔记的标签（归档开关开启时排除已归档笔记）
    const currentCategoryNotes = this.notes.filter(note =>
      note.category === this.currentCategory && !(this.archiveFilterEnabled && note.archived)
    );
    const allTags = [...new Set(currentCategoryNotes.flatMap(note => note.tags))];
    const container = document.getElementById('tagsContainer');
    container.innerHTML = '';

    allTags.forEach(tag => {
      const span = document.createElement('span');
      span.className = 'tag' + (this.currentFilter.tags.includes(tag) ? ' active' : '');
      span.textContent = tag;
      span.addEventListener('click', () => this.toggleTagFilter(tag));
      container.appendChild(span);
    });
  }

  renderCategorySelect() {
    const select = document.getElementById('noteCategorySelect');
    if (!select) return;
    select.innerHTML = '';
    const categories = Object.keys(this.categories);
    categories.forEach(cat => {
      const option = document.createElement('option');
      option.value = cat;
      option.textContent = cat === 'default' ? '默认' : cat;
      select.appendChild(option);
    });
  }

  toggleTagFilter(tag) {
    const idx = this.currentFilter.tags.indexOf(tag);
    if (idx > -1) {
      this.currentFilter.tags.splice(idx, 1);
    } else {
      this.currentFilter.tags.push(tag);
    }
    document.querySelectorAll('.tag').forEach(el => {
      el.classList.toggle('active', this.currentFilter.tags.includes(el.textContent));
    });
    this.filterNotes();
  }

  renderCalendar() {
    const container = document.getElementById('contributionCalendar');
    container.innerHTML = '';

    // 获取今天的日期
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // 根据容器宽度动态计算要显示的周数（列数）
    // 每列宽度 = 格子宽度(8px) + 间隙(2px) = 10px
    const cellSize = 8;
    const gapSize = 2;
    const containerWidth = container.clientWidth || 300;
    let weekCount = Math.floor((containerWidth + gapSize) / (cellSize + gapSize));
    // 列数纯粹由容器宽度决定（最少10列，上限150防极端），宽度变大就显示更多列
    weekCount = Math.max(10, Math.min(weekCount, 150));
    // 最右一列对齐到包含今天的这一周（周日开始），向左排布 weekCount 列
    const todayWeekStart = new Date(today);
    todayWeekStart.setDate(todayWeekStart.getDate() - todayWeekStart.getDay());
    const startDate = new Date(todayWeekStart);
    startDate.setDate(startDate.getDate() - (weekCount - 1) * 7);
    // 总天数严格等于 列数 * 7，避免多出 1 列被 overflow 裁切
    const totalDays = weekCount * 7;
    const notesByDate = PasteNoteData.countNotesByDate(this.notes);
    const fragment = document.createDocumentFragment();

    // 创建日期数组，从最早到今天
    const days = [];
    for (let i = 0; i < totalDays; i++) {
      const date = new Date(startDate);
      date.setDate(date.getDate() + i);
      days.push(date);
    }

    // 按照GitHub的方式排列：7行（周日到周六），按列从左到右渲染
    days.forEach(date => {
      // 只显示今天及之前的日期，且在有笔记的日期范围内
      if (date > today) return;

      // 使用本地时区格式化日期
      const dateStr = PasteNoteData.localDateKey(date);

      const dayDiv = document.createElement('div');
      dayDiv.className = 'calendar-day';
      dayDiv.dataset.date = dateStr;

      const noteCount = notesByDate.get(dateStr) || 0;

      if (noteCount > 0) {
        // 颜色等级计算：1条=level1, 2-3条=level2, 4-5条=level3, 6+条=level4
        let level;
        if (noteCount === 1) level = 1;
        else if (noteCount <= 3) level = 2;
        else if (noteCount <= 5) level = 3;
        else level = 4;
        dayDiv.setAttribute('data-level', level);
      }

      // 鼠标悬停显示提示
      dayDiv.addEventListener('mouseenter', (e) => {
        if (noteCount > 0) {
          this.positionCalendarTooltip(e, dateStr, noteCount);
        }
      });

      dayDiv.addEventListener('mousemove', (e) => {
        if (noteCount > 0) {
          this.positionCalendarTooltip(e, dateStr, noteCount);
        }
      });

      dayDiv.addEventListener('mouseleave', () => {
        document.getElementById('calendarTooltip').style.display = 'none';
      });

      // 点击格子
      dayDiv.addEventListener('click', () => {
        if (noteCount > 0) {
          // 点击绿块：显示当天的笔记
          this.currentFilter.search = dateStr;
          document.getElementById('searchInput').value = dateStr;
          document.getElementById('clearSearchBtn').classList.add('visible');
          this.filterNotes();
          this.showToast(`已显示 ${dateStr} 的笔记`);
        } else {
          // 点击空白格子：取消日期筛选
          if (this.currentFilter.search && this.currentFilter.search.match(/^\d{4}-\d{2}-\d{2}$/)) {
            this.currentFilter.search = '';
            document.getElementById('searchInput').value = '';
            document.getElementById('clearSearchBtn').classList.remove('visible');
            this.filterNotes();
            this.showToast('已取消日期筛选');
          }
        }
      });

      fragment.appendChild(dayDiv);
    });
    container.appendChild(fragment);

    // 在活跃度标题右边显示笔记总数
    const calendarContainer = document.querySelector('.calendar-container h3');
    if (calendarContainer) {
      // 移除之前存在的计数
      const existingCount = calendarContainer.querySelector('.note-count');
      if (existingCount) {
        existingCount.remove();
      }

      const countSpan = document.createElement('span');
      countSpan.className = 'note-count';
      countSpan.textContent = `${this.notes.length} 条笔记`;
      calendarContainer.appendChild(countSpan);
    }
  }

  positionCalendarTooltip(e, dateStr, noteCount) {
    const tooltip = document.getElementById('calendarTooltip');
    tooltip.innerHTML = `${dateStr} · ${noteCount} 条笔记`;
    tooltip.style.display = 'block';

    const tooltipWidth = tooltip.offsetWidth;
    const tooltipHeight = tooltip.offsetHeight;
    const windowWidth = window.innerWidth;
    const windowHeight = window.innerHeight;

    let left = e.clientX + 10;
    let top = e.clientY - tooltipHeight - 10;

    // 如果靠右边，tooltip 显示在左边
    if (left + tooltipWidth > windowWidth) {
      left = e.clientX - tooltipWidth - 10;
    }

    // 如果靠顶部，tooltip 显示在下方
    if (top < 10) {
      top = e.clientY + 10;
    }

    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
  }

   showNoteModal(noteIndex = null) {
       this.editingIndex = noteIndex;
       this.selectedTags = [];
       this.availableTags = []; // 存储可用标签
       const modal = document.getElementById('noteModal');
       const title = document.getElementById('modalTitle');
       const pinnedBanner = document.getElementById('pinnedBanner');
       const categorySelect = document.getElementById('noteCategorySelect');

       // 渲染分类选择器
       this.renderCategorySelect();

      if (noteIndex !== null) {
        title.textContent = '编辑笔记';
        const note = this.notes[noteIndex];
        document.getElementById('noteTitle').value = note.title;
        document.getElementById('noteContent').value = note.content;
        document.getElementById('noteImageUrl').value = note.imageUrl || '';
        this.selectedTags = [...note.tags];
        this.currentColor = note.color || 'white';
        // 编辑笔记时显示或隐藏置顶横幅
        if (pinnedBanner) {
          pinnedBanner.style.display = note.pinned ? 'block' : 'none';
        }
        // 设置分类选择器为笔记的分类
        if (categorySelect) {
          categorySelect.value = note.category || 'default';
        }
        // 编辑笔记时，根据笔记的分类加载对应的标签
        const noteCategory = note.category || 'default';
        const currentCategoryNotes = this.notes.filter(n => n.category === noteCategory);
        this.availableTags = [...new Set(currentCategoryNotes.flatMap(n => n.tags))];
    } else {
      title.textContent = '新建笔记';
      document.getElementById('noteTitle').value = '';
      document.getElementById('noteContent').value = '';
      document.getElementById('noteImageUrl').value = '';
       // 新建笔记时隐藏置顶横幅
       if (pinnedBanner) {
         pinnedBanner.style.display = 'none';
       }
       // 设置新建笔记的默认颜色为白色
       this.currentColor = 'white';
       // 设置分类选择器为当前分类
       if (categorySelect) {
         categorySelect.value = this.currentCategory;
       }
       // 新建笔记时，根据当前选中的分类加载对应标签
       this.updateAvailableTagsForCurrentCategory();
     }

       this.renderTagsWrapper();
       modal.style.display = 'block';
       this.applyColorToEditor();
     }

  hideNoteModal() {
    document.getElementById('noteModal').style.display = 'none';
  }

   updateAvailableTagsForCurrentCategory() {
     // 根据当前选中的分类获取标签
     const currentCategoryNotes = this.notes.filter(note => note.category === this.currentCategory);
     this.availableTags = [...new Set(currentCategoryNotes.flatMap(note => note.tags))];
   }

   renderTagsWrapper() {
     const wrapper = document.getElementById('tagsWrapper');

     // 保留添加标签按钮，移除其他标签
     const addBtn = document.getElementById('addTagBtn');
     wrapper.innerHTML = '';
     wrapper.appendChild(addBtn);

     // 渲染所有可用标签
     this.availableTags.forEach(tag => {
       const tagEl = document.createElement('div');
       tagEl.className = 'tag' + (this.selectedTags.includes(tag) ? ' selected' : '');

       // 创建标签文本节点
       const tagText = document.createElement('span');
       tagText.textContent = tag;
       tagEl.appendChild(tagText);

       // 为所有标签添加删除按钮
       const deleteBtn = document.createElement('span');
       deleteBtn.className = 'tag-delete';
       deleteBtn.textContent = '×';
       deleteBtn.title = '删除标签';
       deleteBtn.addEventListener('click', async (e) => {
         e.stopPropagation();
         e.preventDefault();
         await this.deleteTag(tag);
       });
       tagEl.appendChild(deleteBtn);

       tagEl.addEventListener('click', (e) => {
         // 如果点击的是删除按钮，不触发切换
         if (e.target.classList.contains('tag-delete')) {
           return;
         }
         this.toggleTag(tag);
       });
       wrapper.appendChild(tagEl);
     });
   }

  bindTagInputEvents() {
    // 添加标签按钮
    const addTagBtn = document.getElementById('addTagBtn');
    addTagBtn.onclick = () => {
      this.showTagModal();
    };

      // 标签弹窗事件
      const tagModal = document.getElementById('tagModal');
      const newTagInput = document.getElementById('newTagInput');

      // 关闭按钮 - 使用统一的关闭触发器
      document.querySelectorAll('.modal-close-trigger[data-target="tagModal"]').forEach(el => {
        el.addEventListener('click', () => {
          this.hideTagModal();
        });
      });

      // 标签弹窗右上角 X 按钮关闭
      document.querySelector('#tagModal .close').addEventListener('click', () => {
        this.hideTagModal();
      });

     // 取消按钮
     document.getElementById('cancelAddTag').addEventListener('click', () => {
       this.hideTagModal();
     });

    // 确认添加按钮
    document.getElementById('confirmAddTag').onclick = () => {
      this.createNewTag();
    };

    // 输入框回车
    newTagInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.createNewTag();
      }
    };
  }

  showTagModal() {
    const modal = document.getElementById('tagModal');
    document.getElementById('newTagInput').value = '';
    modal.style.display = 'block';
    document.getElementById('newTagInput').focus();
  }

  hideTagModal() {
    document.getElementById('tagModal').style.display = 'none';
  }

  bindCategoryModalEvents() {
    // 关闭按钮 - X 按钮
    document.querySelector('#categoryModal .close').addEventListener('click', () => {
      this.hideCategoryModal();
    });

    // 取消按钮
    document.getElementById('cancelAddCategory').addEventListener('click', () => {
      this.hideCategoryModal();
    });

    // 确认添加按钮
    document.getElementById('confirmAddCategory').onclick = () => {
      this.createNewCategory();
    };

    // 输入框回车
    document.getElementById('newCategoryInput').onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.createNewCategory();
      }
    };
  }

  showCategoryModal() {
    const modal = document.getElementById('categoryModal');
    document.getElementById('newCategoryInput').value = '';
    modal.style.display = 'block';
    document.getElementById('newCategoryInput').focus();
  }

  hideCategoryModal() {
    document.getElementById('categoryModal').style.display = 'none';
  }

  bindCategoryContextMenu() {
    this.contextMenuCategory = null;

    // 点击任意处关闭菜单
    document.addEventListener('click', () => {
      this.hideCategoryContextMenu();
    });

    // 右键菜单项
    document.getElementById('renameCategoryItem').addEventListener('click', (e) => {
      e.stopPropagation();
      const cat = this.contextMenuCategory;
      this.hideCategoryContextMenu();
      if (cat) this.showRenameCategoryModal(cat);
    });

    document.getElementById('deleteCategoryItem').addEventListener('click', async (e) => {
      e.stopPropagation();
      const cat = this.contextMenuCategory;
      this.hideCategoryContextMenu();
      if (!cat) return;

      const notesCount = this.notes.filter(note => note.category === cat).length;
      const message = notesCount > 0
        ? `分类"${cat}"下有 ${notesCount} 个笔记，删除分类将同时删除这些笔记。确定继续吗？`
        : `确定要删除分类"${cat}"吗？`;

      if (await this.showConfirm('删除分类', message)) {
        await this.deleteCategory(cat);
      }
    });
  }

  showCategoryContextMenu(e, category) {
    const menu = document.getElementById('categoryContextMenu');
    menu.style.display = 'block';
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';
    this.contextMenuCategory = category;
  }

  hideCategoryContextMenu() {
    const menu = document.getElementById('categoryContextMenu');
    if (menu) menu.style.display = 'none';
    this.contextMenuCategory = null;
  }

  bindRenameCategoryModal() {
    document.getElementById('closeRenameCategory').addEventListener('click', () => {
      this.hideRenameCategoryModal();
    });
    document.getElementById('cancelRenameCategory').addEventListener('click', () => {
      this.hideRenameCategoryModal();
    });
    document.getElementById('confirmRenameCategory').addEventListener('click', () => {
      this.confirmRenameCategory();
    });
    document.getElementById('renameCategoryInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.confirmRenameCategory();
      }
    });
  }

  showRenameCategoryModal(category) {
    this.renameTargetCategory = category;
    document.getElementById('renameCategoryInput').value = category;
    document.getElementById('renameCategoryModal').style.display = 'block';
    document.getElementById('renameCategoryInput').focus();
    document.getElementById('renameCategoryInput').select();
  }

  hideRenameCategoryModal() {
    document.getElementById('renameCategoryModal').style.display = 'none';
    this.renameTargetCategory = null;
  }

  confirmRenameCategory() {
    const newName = document.getElementById('renameCategoryInput').value.trim();
    if (!newName) {
      this.showToast('分类名称不能为空');
      return;
    }
    if (newName === this.renameTargetCategory) {
      this.hideRenameCategoryModal();
      return;
    }
    if (Object.hasOwn(this.categories, newName)) {
      this.showToast('分类名称已存在');
      return;
    }
    this.renameCategory(this.renameTargetCategory, newName);
    this.hideRenameCategoryModal();
  }

  renameCategory(oldName, newName) {
    if (oldName === 'default' || !Object.hasOwn(this.categories, oldName) || Object.hasOwn(this.categories, newName)) return;

    // 更新分类键名
    Object.defineProperty(this.categories, newName, { value: this.categories[oldName], enumerable: true, writable: true, configurable: true });
    delete this.categories[oldName];

    // 更新该分类下所有笔记的 category 字段
    this.notes.forEach(note => {
      if (note.category === oldName) {
        note.category = newName;
      }
    });

    // 更新当前分类
    if (this.currentCategory === oldName) {
      this.currentCategory = newName;
    }

    this.saveNotes();
    this.saveLastCategory();
    this.renderCategories();
    this.filterNotes();
    this.showToast('分类已重命名');
  }

  bindConfirmModalEvents() {
    document.querySelector('#confirmModal .close').addEventListener('click', () => {
      this.hideConfirmModal();
      this._resolveConfirm(false);
    });
    document.getElementById('confirmNoBtn').addEventListener('click', () => {
      this.hideConfirmModal();
      this._resolveConfirm(false);
    });
    document.getElementById('confirmYesBtn').addEventListener('click', () => {
      this.hideConfirmModal();
      this._resolveConfirm(true);
    });
  }

  showConfirm(title, message) {
    return new Promise((resolve) => {
      this._resolveConfirm = resolve;
      document.getElementById('confirmModalTitle').textContent = title;
      document.getElementById('confirmModalMessage').textContent = message;
      document.getElementById('confirmModal').style.display = 'block';
      document.getElementById('confirmYesBtn').focus();
    });
  }

  hideConfirmModal() {
    document.getElementById('confirmModal').style.display = 'none';
  }

  bindAlertModalEvents() {
    document.querySelector('#alertModal .close').addEventListener('click', () => {
      this.hideAlertModal();
      this._resolveAlert();
    });
    document.getElementById('alertOkBtn').addEventListener('click', () => {
      this.hideAlertModal();
      this._resolveAlert();
    });
  }

  showAlert(title, message) {
    return new Promise((resolve) => {
      this._resolveAlert = resolve;
      document.getElementById('alertModalTitle').textContent = title;
      document.getElementById('alertModalMessage').textContent = message;
      document.getElementById('alertModal').style.display = 'block';
      document.getElementById('alertOkBtn').focus();
    });
  }

  hideAlertModal() {
    document.getElementById('alertModal').style.display = 'none';
  }

  createNewCategory() {
    const input = document.getElementById('newCategoryInput');
    const categoryName = input.value.trim();

    if (!categoryName) {
      this.showToast('请输入分类名称');
      return;
    }

    if (this.addCategory(categoryName)) {
      this.showToast(`分类"${categoryName}"已添加`);
      this.hideCategoryModal();
    } else {
      this.showToast('分类已存在或名称无效');
    }
  }

  createNewTag() {
    const input = document.getElementById('newTagInput');
    const tagName = input.value.trim();

    if (!tagName) {
      this.showToast('请输入标签名称');
      return;
    }

    if (this.selectedTags.includes(tagName)) {
      this.showToast('该标签已被选中');
      return;
    }

    // 添加到可用标签列表
    if (!this.availableTags.includes(tagName)) {
      this.availableTags.push(tagName);
    }

    this.addTag(tagName);
    this.hideTagModal();
  }

  toggleTag(tag) {
    const index = this.selectedTags.indexOf(tag);
    if (index > -1) {
      this.selectedTags.splice(index, 1);
    } else {
      this.selectedTags.push(tag);
    }
    this.renderTagsWrapper();
  }

  addTag(tag) {
    if (!this.selectedTags.includes(tag)) {
      this.selectedTags.push(tag);
      this.renderTagsWrapper();
    }
  }

   async deleteTag(tag) {
      // 统计有多少笔记包含这个标签
      const notesWithTag = this.notes.filter(note => note.tags.includes(tag));

      if (await this.showConfirm('删除标签', `确定要删除标签"${tag}"吗？删除后将从所有笔记中移除此标签。`)) {
        // 从所有笔记中移除此标签
        if (notesWithTag.length > 0) {
          this.notes.forEach(note => {
            if (note.tags.includes(tag)) {
              const tagIndex = note.tags.indexOf(tag);
              note.tags.splice(tagIndex, 1);
            }
          });
        }

        // 从当前选中的标签中移除
        const selectedIndex = this.selectedTags.indexOf(tag);
        if (selectedIndex > -1) {
          this.selectedTags.splice(selectedIndex, 1);
        }

        // 从可用标签列表中移除
        const availableIndex = this.availableTags.indexOf(tag);
        if (availableIndex > -1) {
          this.availableTags.splice(availableIndex, 1);
        }

        // 从当前过滤器中移除该标签
        const filterIndex = this.currentFilter.tags.indexOf(tag);
        if (filterIndex > -1) {
          this.currentFilter.tags.splice(filterIndex, 1);
        }

        this.saveNotes();

        // 立即重新渲染标签相关组件
        this.renderTagsWrapper();
        this.renderTags();
        this.filterNotes();
        this.renderCalendar();

        this.showToast(`标签"${tag}"已删除，已从相关笔记中移除`);
      }
    }

   saveNote() {
      const title = document.getElementById('noteTitle').value.trim();
      const content = document.getElementById('noteContent').value.trim();
      const imageUrl = document.getElementById('noteImageUrl').value.trim();
      const tags = [...this.selectedTags];
      const category = document.getElementById('noteCategorySelect').value || 'default';

      if (this.editingIndex !== null) {
        // 编辑现有笔记，保留原有的 createdAt
        const existingNote = this.notes[this.editingIndex];
        this.notes[this.editingIndex] = {
          ...existingNote,
          title,
          content,
          imageUrl,
          tags,
          category,
          updatedAt: new Date().toISOString()
        };
      } else {
        // 新建笔记，使用选择的分类
        const note = {
          id: crypto.randomUUID(),
          title,
          content,
          imageUrl,
          tags,
          color: this.currentColor,
          category: category,
          pinned: false,
          archived: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        this.notes.unshift(note);
      }

       this.saveNotes();
       this.filterNotes();
       this.renderTags();
       this.renderCalendar();
       this.hideNoteModal();
     }

   async exportNotes() {
     const result = await chrome.storage.local.get(['cos_enabled']);
     const syncEnabled = result.cos_enabled === true;
     if (syncEnabled) {
       // 云端上传
       this.uploadToCloud();
     } else {
       // 本地导出 - 同时导出笔记和分类数据
       const dataStr = JSON.stringify(this.getDataSnapshot(), null, 2);
       const blob = new Blob([dataStr], { type: 'application/json' });
       const url = URL.createObjectURL(blob);
       const link = document.createElement('a');
       link.href = url;
       link.download = `PasteNote-${new Date().toISOString().split('T')[0]}.json`;
       link.click();
       URL.revokeObjectURL(url);
     }
   }

   async importNotes() {
     const result = await chrome.storage.local.get(['cos_enabled']);
     const syncEnabled = result.cos_enabled === true;
     if (syncEnabled) {
       // 云端下载
       this.downloadFromCloud();
     } else {
       // 本地导入
       const input = document.createElement('input');
       input.type = 'file';
       input.accept = '.json';
       input.onchange = async (e) => {
         const file = e.target.files[0];
         if (file) {
           try {
             const text = await file.text();
             const importedData = JSON.parse(text);
             
             await this.replaceData(importedData);
             this.showToast('导入成功');
           } catch (err) {
             await this.showAlert('导入失败', err.message);
           }
         }
       };
       input.click();
     }
   }

  showImageLightbox(imageUrl) {
    if (this.closeImageLightbox) this.closeImageLightbox();

    const overlay = document.createElement('div');
    overlay.id = 'imageLightbox';
    overlay.style.cssText = `
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0,0,0,0.85);
      z-index: 10002;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: zoom-out;
    `;

    const img = document.createElement('img');
    img.src = imageUrl;
    img.style.cssText = `
      max-width: 90%;
      max-height: 90vh;
      object-fit: contain;
    `;
    img.onerror = () => { img.style.display = 'none'; };
    overlay.appendChild(img);

    document.body.appendChild(overlay);

    // 点击或 ESC 关闭
    const close = () => {
      overlay.remove();
      document.removeEventListener('keydown', escHandler);
      this.closeImageLightbox = null;
    };
    const escHandler = (e) => {
      if (e.key === 'Escape') close();
    };
    this.closeImageLightbox = close;
    overlay.addEventListener('click', close);
    document.addEventListener('keydown', escHandler);
  }

  showToast(message) {
    const toast = document.createElement('div');
    toast.textContent = message;
    toast.style.cssText = `
      position: fixed;
      top: 20px;
      right: 20px;
      background: #000;
      color: #fff;
      padding: 8px 12px;
      font-size: 12px;
      z-index: 10000;
    `;
    document.body.appendChild(toast);
    setTimeout(() => {
      document.body.removeChild(toast);
    }, 2000);
  }

   async addUrlNote() {
     // 使用保存的当前标签页信息
     let url = '';
     let title = '';

     if (this.currentTabInfo && this.currentTabInfo.url) {
       url = this.currentTabInfo.url;
       title = this.currentTabInfo.title || '';
     } else {
       // 如果没有保存的信息，尝试获取
       try {
         const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
         if (tab && tab.url) {
           url = tab.url;
           title = tab.title || '';
         } else {
           this.showToast('无法获取当前页面链接');
           return;
         }
       } catch (error) {
         this.showToast('无法获取当前页面链接');
         return;
       }
     }

     // 统一处理各种连字符和空格格式
     // 先将所有 &nbsp; 替换为普通空格
     title = title.replace(/&nbsp;/gi, ' ');

     // 处理前后带空格的连字符：&nbsp;-&nbsp;、 - 、&nbsp;-、-&nbsp;
     title = title.replace(/\s+-\s+/g, ' - ');

     // 去掉第一个 " - " 及其后面的所有内容
     const dashIndex = title.indexOf(' - ');
     if (dashIndex > -1) {
       title = title.substring(0, dashIndex);
     }
     title = title.trim();

     // 创建新笔记，默认添加到当前分类
     const newNote = {
       id: crypto.randomUUID(),
       title: title,
       content: url,
       tags: ['URL'],
       color: 'white',
       imageUrl: '',
       category: this.currentCategory,
       archived: false,
       createdAt: new Date().toISOString(),
       pinned: false
     };

     // 保存笔记
     this.notes.unshift(newNote);
     await this.saveNotes();
     this.filterNotes();
     this.renderTags();
     this.renderCalendar();
    this.showToast('已添加 URL 笔记');
  }

  async uploadImage(file) {
    const uploadBtn = document.getElementById('uploadImageBtn');
    const imageUrlInput = document.getElementById('noteImageUrl');

    // 验证文件类型
    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      this.showToast('仅支持 JPEG、PNG、GIF、WebP 格式');
      return;
    }

    // 验证文件大小 (5MB)
    if (file.size > 5 * 1024 * 1024) {
      this.showToast('图片不能超过 5MB');
      return;
    }

    uploadBtn.textContent = '...';
    uploadBtn.disabled = true;

    try {
      const response = await fetch(
        `https://p.sda1.dev/api/v1/upload_external_noform?filename=${encodeURIComponent(file.name)}`,
        {
          method: 'POST',
          body: file,
          headers: {
            'Content-Type': 'application/octet-stream'
          }
        }
      );

      if (!response.ok) {
        throw new Error(`上传失败: ${response.status}`);
      }

      const result = await response.json();
      if (result.data && result.data.url) {
        imageUrlInput.value = result.data.url;
        this.showToast('图片上传成功');
      } else {
        throw new Error('未获取到图片链接');
      }
    } catch (err) {
      console.error('Image upload error:', err);
      this.showToast('上传失败: ' + err.message);
    } finally {
      uploadBtn.textContent = '上传';
      uploadBtn.disabled = false;
    }
  }

  async showSyncModal() {
    const modal = document.getElementById('syncModal');
    const enableCheckbox = document.getElementById('enableCloudSync');
    const secretIdInput = document.getElementById('syncSecretId');
    const secretKeyInput = document.getElementById('syncSecretKey');
    const bucketInput = document.getElementById('syncBucket');
    const regionInput = document.getElementById('syncRegion');

    // 加载保存的配置
    const result = await chrome.storage.local.get(['cos_enabled', 'cos_secretId', 'cos_secretKey', 'cos_bucket', 'cos_region']);
    const config = {
      enabled: result.cos_enabled === true,
      secretId: result.cos_secretId || '',
      secretKey: result.cos_secretKey || '',
      bucket: result.cos_bucket || '',
      region: result.cos_region || ''
    };

    enableCheckbox.checked = config.enabled;
    secretIdInput.value = config.secretId;
    secretKeyInput.value = config.secretKey;
    bucketInput.value = config.bucket;
    regionInput.value = config.region;

    document.getElementById('cloudConfigSection').style.display =
      config.enabled ? 'block' : 'none';

    modal.style.display = 'block';
  }

  hideSyncModal() {
    document.getElementById('syncModal').style.display = 'none';
  }

   async saveSyncConfig() {
     const enableCheckbox = document.getElementById('enableCloudSync');
     const secretId = document.getElementById('syncSecretId').value.trim();
     const secretKey = document.getElementById('syncSecretKey').value.trim();
     const bucket = document.getElementById('syncBucket').value.trim();
     const region = document.getElementById('syncRegion').value.trim();

     // 更严格的验证：如果启用云同步，所有字段都必须填写且不能为空
     if (enableCheckbox.checked) {
       if (!secretId) {
         await this.showAlert('提示', '启用云同步时必须填写 SecretId');
         document.getElementById('syncSecretId').focus();
         return;
       }
       if (!secretKey) {
         await this.showAlert('提示', '启用云同步时必须填写 SecretKey');
         document.getElementById('syncSecretKey').focus();
         return;
       }
       if (!bucket) {
         await this.showAlert('提示', '启用云同步时必须填写存储桶名称');
         document.getElementById('syncBucket').focus();
         return;
       }
       if (!region) {
         await this.showAlert('提示', '启用云同步时必须填写地域');
         document.getElementById('syncRegion').focus();
         return;
       }
     }

    const storageData = {
      cos_enabled: enableCheckbox.checked
    };

    if (enableCheckbox.checked) {
      storageData.cos_secretId = secretId;
      storageData.cos_secretKey = secretKey;
      storageData.cos_bucket = bucket;
      storageData.cos_region = region;
      this.showToast('云同步配置已保存');
    } else {
      storageData.cos_secretId = '';
      storageData.cos_secretKey = '';
      storageData.cos_bucket = '';
      storageData.cos_region = '';
      this.showToast('已禁用云同步');
    }

    await chrome.storage.local.set(storageData);
    this.updateSyncButtons();
    this.hideSyncModal();
  }

   async getCloudConfig() {
     const result = await chrome.storage.local.get(['cos_enabled', 'cos_secretId', 'cos_secretKey', 'cos_bucket', 'cos_region']);
     const enabled = result.cos_enabled === true;
     if (!enabled) return null;

     // 检查必要的配置字段是否都存在且不为空
     if (!result.cos_secretId || !result.cos_secretKey || !result.cos_bucket || !result.cos_region) {
       console.warn('云同步配置不完整，已自动禁用');
       // 自动禁用不完整的配置
       await chrome.storage.local.set({ cos_enabled: false });
       return null;
     }

     return {
       secretId: result.cos_secretId,
       secretKey: result.cos_secretKey,
       bucket: result.cos_bucket,
       region: result.cos_region
     };
   }

  async downloadFromCloud() {
    const config = await this.getCloudConfig();
    if (!config) {
      this.showToast('请先启用并配置云同步');
      return;
    }

    if (typeof CloudSync === 'undefined') {
      this.showToast('云同步模块未加载');
      return;
    }

    try {
      const sync = new CloudSync(config);
      const data = await sync.download();
      if (data === null) {
        this.showToast('云端暂无数据');
        return;
      }
      if (await this.showConfirm('下载确认', '下载云端数据将覆盖本地数据，是否继续？')) {
        await this.replaceData(data, { sync: false });
        this.showToast('已从云端下载数据');
      }
    } catch (err) {
      await this.showAlert('下载失败', err.message);
    }
  }

   async uploadToCloud() {
     const config = await this.getCloudConfig();
     if (!config) {
       this.showToast('请先启用并配置云同步');
       return;
     }

     if (typeof CloudSync === 'undefined') {
       this.showToast('云同步模块未加载');
       return;
     }

    try {
      const sync = new CloudSync(config);
      await sync.upload(this.getDataSnapshot());
      this.showToast('已上传到云端');
     } catch (err) {
       console.error('Upload error details:', err);
       await this.showAlert('上传失败', err.message);
     }
   }

  async updateSyncButtons() {
    const importBtn = document.getElementById('importBtn');
    const exportBtn = document.getElementById('exportBtn');
    const result = await chrome.storage.local.get(['cos_enabled']);
    const syncEnabled = result.cos_enabled === true;

    if (syncEnabled) {
      importBtn.textContent = '云端下载';
      exportBtn.textContent = '云端上传';
    } else {
      importBtn.textContent = '导入';
      exportBtn.textContent = '导出';
    }
  }

  bindScrollEvent() {
    // 侧边栏环境中，滚动的是整个 body
    const scrollContainer = window;

    if (!scrollContainer) {
      return;
    }

    scrollContainer.addEventListener('scroll', () => {
      // 如果正在加载或已加载全部，不处理
      if (this.isLoading || this.renderedCount >= this.filteredNotes.length) {
        return;
      }

      // 计算滚动位置
      const scrollTop = window.scrollY || 0;
      const scrollHeight = document.documentElement.scrollHeight || 0;
      const clientHeight = window.innerHeight || 0;

      // 当滚动到距离底部150px时开始加载
      const threshold = 150;
      const distanceToBottom = scrollHeight - scrollTop - clientHeight;

      // 使用更宽松的条件：距离底部小于等于阈值时触发
      if (distanceToBottom <= threshold) {
        this.loadMoreNotes();
      }
    }, { passive: true });
  }

  loadMoreNotes() {
    if (this.isLoading || this.renderedCount >= this.filteredNotes.length) return;
    this.isLoading = true;
    try {
      this.currentPage++;
      this.renderNotes();
    } finally {
      this.isLoading = false;
    }
  }


}

// 云同步模块将在HTML中通过script标签加载
// Initialize app
window.memosPlugin = new MemosPlugin();
