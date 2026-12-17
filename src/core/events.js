/* =============================================================================
 * src/core/events.js
 * Centralized Event Delegation & Action Registry for Faculty Course & Lesson Manager
 * -----------------------------------------------------------------------------
 * Eliminates inline on* handlers from HTML and template strings.
 * Dispatches UI interactions via data-action attributes on document level.
 * Provides seamless fallback to global functions for zero regressions.
 * ========================================================================== */

(function () {
  'use strict';

  const ActionRegistry = new Map();
  let isInitialized = false;

  /**
   * Register one or multiple actions in the registry.
   *
   * Overloads:
   *   registerActions('namespace', { actionName: (e, target, data) => {} })
   *   registerActions({ actionName: (e, target, data) => {} })
   *
   * @param {string|Object} namespaceOrMap
   * @param {Object} [actionMap]
   */
  function registerActions(namespaceOrMap, actionMap) {
    const map = (typeof namespaceOrMap === 'string') ? actionMap : namespaceOrMap;
    if (!map || typeof map !== 'object') return;

    for (const [name, fn] of Object.entries(map)) {
      if (typeof fn === 'function') {
        ActionRegistry.set(name, fn);
      }
    }
  }

  /**
   * Dispatch an action by name.
   *
   * @param {string} actionName
   * @param {Event} e
   * @param {HTMLElement} target
   * @param {string} eventType
   * @returns {boolean} Whether an action was executed
   */
  function dispatchAction(actionName, e, target, eventType) {
    if (!actionName) return false;

    if (target.dataset.stopPropagation === 'true') {
      e.stopPropagation();
    }
    if (target.dataset.preventDefault === 'true' || eventType === 'submit') {
      e.preventDefault();
    }

    // Auto-close any parent gradebook dropdown menu upon selecting an option (except the toggles themselves)
    if (!actionName.startsWith('toggleGradebook')) {
      const parentMenu = target.closest('#gradebook-enroll-menu, #gradebook-more-menu, #gradebook-comms-menu');
      if (parentMenu) parentMenu.classList.add('hidden');
    }

    if (document.documentElement.getAttribute('data-faculty-locked') === 'true') {
      return false;
    }

    // 1. Check ActionRegistry first
    const handler = ActionRegistry.get(actionName);
    if (typeof handler === 'function') {
      handler(e, target, target.dataset);
      return true;
    }

    // 2. Hardened fallback to own global app function (blocks native/dangerous globals)
    const BLOCKED_GLOBALS = new Set([
      'eval', 'Function', 'fetch', 'open', 'close', 'alert', 'confirm', 'prompt',
      'setTimeout', 'setInterval', 'requestAnimationFrame', 'postMessage', 'print',
      'stop', 'focus', 'blur', 'scroll', 'scrollTo', 'scrollBy', 'atob', 'btoa'
    ]);
    if (!BLOCKED_GLOBALS.has(actionName) &&
        Object.prototype.hasOwnProperty.call(window, actionName) &&
        typeof window[actionName] === 'function') {
      window[actionName](e, target, target.dataset);
      return true;
    }

    console.warn(`[AppEvents] Unhandled action "${actionName}" for event "${eventType}"`, target);
    return false;
  }

  /**
   * Initialize delegated event listeners on the document.
   * Safe to call multiple times (idempotent).
   */
  function initEventDelegation() {
    if (isInitialized) return;
    isInitialized = true;

    // 1. Click events
    document.addEventListener('click', (e) => {
      if (typeof window.closeStudentEmailMenu === 'function') {
        const emailMenu = document.getElementById('roster-email-dropdown-menu');
        if (emailMenu && !emailMenu.classList.contains('hidden')) {
          if (!emailMenu.contains(e.target) && !e.target.closest('[data-action="toggleStudentEmailMenu"]')) {
            window.closeStudentEmailMenu();
          }
        }
      }

      // Close gradebook dropdown menus if clicking outside their wrappers
      ['gradebook-enroll-menu-wrap', 'gradebook-more-menu-wrap', 'gradebook-comms-menu-wrap'].forEach(wrapId => {
        const wrap = document.getElementById(wrapId);
        if (wrap && !wrap.contains(e.target)) {
          const menu = wrap.querySelector('#gradebook-enroll-menu, #gradebook-more-menu, #gradebook-comms-menu');
          if (menu && !menu.classList.contains('hidden')) menu.classList.add('hidden');
        }
      });

      const target = e.target.closest('[data-action]');
      if (!target) return;
      dispatchAction(target.dataset.action, e, target, 'click');
    });

    // 2. Change events (selects, checkboxes, file inputs)
    document.addEventListener('change', (e) => {
      const target = e.target.closest('[data-action-change], select[data-action], input[data-action]');
      if (!target) return;
      const action = target.dataset.actionChange || target.dataset.action;
      dispatchAction(action, e, target, 'change');
    });

    // 3. Input events (live search, dynamic score entries)
    document.addEventListener('input', (e) => {
      const target = e.target.closest('[data-action-input]');
      if (!target) return;
      dispatchAction(target.dataset.actionInput, e, target, 'input');
    });

    // 4. Submit events (forms)
    document.addEventListener('submit', (e) => {
      const target = e.target.closest('form[data-action-submit], form[data-action]');
      if (!target) return;
      const action = target.dataset.actionSubmit || target.dataset.action;
      dispatchAction(action, e, target, 'submit');
    });

    // 5. Keydown events (grid navigation)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (typeof window.closeStudentEmailMenu === 'function') {
          window.closeStudentEmailMenu();
        }
        if (typeof window.closeGradebookMenus === 'function') {
          window.closeGradebookMenus();
        }
      }
      const target = e.target.closest('[data-action-keydown]');
      if (!target) return;
      dispatchAction(target.dataset.actionKeydown, e, target, 'keydown');
    });

    // 6. Drag & drop events (gradebook column drag reordering)
    document.addEventListener('dragstart', (e) => {
      const target = e.target.closest('[data-action-dragstart]');
      if (target) dispatchAction(target.dataset.actionDragstart, e, target, 'dragstart');
    });
    document.addEventListener('dragover', (e) => {
      const target = e.target.closest('[data-action-dragover]');
      if (target) dispatchAction(target.dataset.actionDragover, e, target, 'dragover');
    });
    document.addEventListener('dragleave', (e) => {
      const target = e.target.closest('[data-action-dragleave]');
      if (target) dispatchAction(target.dataset.actionDragleave, e, target, 'dragleave');
    });
    document.addEventListener('drop', (e) => {
      const target = e.target.closest('[data-action-drop]');
      if (target) dispatchAction(target.dataset.actionDrop, e, target, 'drop');
    });
    document.addEventListener('dragend', (e) => {
      const target = e.target.closest('[data-action-dragend]');
      if (target) dispatchAction(target.dataset.actionDragend, e, target, 'dragend');
      if (typeof window.handleMatrixCardDragEnd === 'function') {
        window.handleMatrixCardDragEnd(e);
      }
    });

    // 7. Mousedown events (e.g. column resizers)
    document.addEventListener('mousedown', (e) => {
      const target = e.target.closest('[data-action-mousedown]');
      if (!target) return;
      dispatchAction(target.dataset.actionMousedown, e, target, 'mousedown');
    });

    // 8. Focus & Blur events (using bubbling focusin/focusout)
    document.addEventListener('focusin', (e) => {
      const target = e.target.closest('[data-action-focus]');
      if (!target) return;
      dispatchAction(target.dataset.actionFocus, e, target, 'focus');
    });
    document.addEventListener('focusout', (e) => {
      const target = e.target.closest('[data-action-blur]');
      if (!target) return;
      dispatchAction(target.dataset.actionBlur, e, target, 'blur');
    });
  }

  const AppEvents = {
    registerActions,
    dispatchAction,
    initEventDelegation,
    registry: ActionRegistry
  };

  // Export globally
  window.AppEvents = {
    registerActions,
    dispatchAction,
    initEventDelegation,
    registry: ActionRegistry
  };

  // Shortcut alias
  window.registerActions = registerActions;

  // Built-in common action adapters for shell and modals
  registerActions('core', {
    clickTarget: (e, target, data) => {
      if (!data.target) return;
      const el = document.getElementById(data.target);
      if (el) el.click();
    },
    switchTab: (e, target, data) => {
      if (typeof window.switchTab === 'function') window.switchTab(data.tab);
    },
    toggleMeetingCompletedFromDashboard: (e, target, data) => {
      if (typeof window.toggleMeetingCompletedFromDashboard === 'function') {
        window.toggleMeetingCompletedFromDashboard(e, target, data);
      }
    },
    jumpToLessonFromDashboard: (e, target, data) => {
      if (typeof window.jumpToLessonFromDashboard === 'function') {
        window.jumpToLessonFromDashboard(e, target, data);
      }
    },
    jumpToSectionGradebook: (e, target, data) => {
      if (typeof window.jumpToSectionGradebook === 'function') {
        window.jumpToSectionGradebook(e, target, data);
      }
    },
    jumpToCalendarFromDashboard: (e, target, data) => {
      if (typeof window.jumpToCalendarFromDashboard === 'function') {
        window.jumpToCalendarFromDashboard(e, target, data);
      }
    },
    triggerBackupFromDashboard: (e, target, data) => {
      if (typeof window.triggerBackupFromDashboard === 'function') {
        window.triggerBackupFromDashboard(e, target, data);
      }
    },
    executeDashboardActionItem: (e, target, data) => {
      if (typeof window.executeDashboardActionItem === 'function') {
        window.executeDashboardActionItem(e, target, data);
      }
    },
    toggleTabSidebar: (e, target, data) => {
      if (typeof window.toggleTabSidebar === 'function') window.toggleTabSidebar(data.tab);
    },
    navigateWeek: (e, target, data) => {
      if (typeof window.navigateWeek === 'function') window.navigateWeek(parseInt(data.delta, 10) || 0);
    },
    setPlannerViewMode: (e, target, data) => {
      const mode = data.mode || (target ? target.getAttribute('data-mode') : 'month');
      if (typeof window.setPlannerViewMode === 'function') window.setPlannerViewMode(mode);
    },
    navigatePlannerMonth: (e, target, data) => {
      const delta = parseInt(data.delta, 10) || 0;
      if (typeof window.navigatePlannerMonth === 'function') window.navigatePlannerMonth(delta);
    },
    onPlannerMonthSelectChange: (e, target, data) => {
      if (typeof window.onPlannerMonthSelectChange === 'function') window.onPlannerMonthSelectChange(e, target, data);
    },
    openPlannerDayInspector: (e, target, data) => {
      const dateKey = data.date || (target ? target.getAttribute('data-date') : '');
      if (typeof window.openPlannerDayInspector === 'function') window.openPlannerDayInspector(dateKey);
    },
    closePlannerDayInspector: () => {
      if (typeof window.closePlannerDayInspector === 'function') window.closePlannerDayInspector();
    },
    openAddActivityModal: (e, target, data) => {
      const dateKey = data.date || (target ? target.getAttribute('data-date') : '');
      const startTime = data.startTime || (target ? target.getAttribute('data-start-time') : '');
      const endTime = data.endTime || (target ? target.getAttribute('data-end-time') : '');
      const period = data.period || (target ? target.getAttribute('data-period') : '');
      const unit = data.unit || (target ? target.getAttribute('data-unit') : '');
      if (typeof window.openAddActivityModal === 'function') {
        window.openAddActivityModal({ dateKey, startTime, endTime, period, unit });
      }
    },
    closeAddActivityModal: () => {
      if (typeof window.closeAddActivityModal === 'function') window.closeAddActivityModal();
    },
    onSubjectScopeRadioChange: (e, target) => {
      if (typeof window.onSubjectScopeRadioChange === 'function') window.onSubjectScopeRadioChange(e, target);
    },
    onAddActivitySubjectSelectChange: (e, target) => {
      if (typeof window.onAddActivitySubjectSelectChange === 'function') window.onAddActivitySubjectSelectChange(e, target);
    },
    validateAddActivityTimeLive: () => {
      if (typeof window.validateAddActivityTimeLive === 'function') window.validateAddActivityTimeLive();
    },
    saveAddActivityModal: () => {
      if (typeof window.saveAddActivityModal === 'function') window.saveAddActivityModal();
    },
    setRadarFilter: (e, target, data) => {
      if (typeof window.setRadarFilter === 'function') window.setRadarFilter(data.filter);
    },
    setCalendarTypeFilter: (e, target, data) => {
      if (typeof window.setCalendarTypeFilter === 'function') window.setCalendarTypeFilter(data.filter);
    },
    toggleCalendarTypeDropdown: (e) => {
      if (typeof window.toggleCalendarTypeDropdown === 'function') window.toggleCalendarTypeDropdown(e);
    },
    setGradeDistScaleMode: (e, target, data) => {
      if (typeof window.setGradeDistScaleMode === 'function') window.setGradeDistScaleMode(data.mode);
    },
    refreshStudentPortalViews: () => {
      if (typeof window.refreshStudentPortalViews === 'function') window.refreshStudentPortalViews(true);
    },
    setPortalAccessListMode: (e, target, data) => {
      if (typeof window.setPortalAccessListMode === 'function') window.setPortalAccessListMode(data.mode);
    },
    setNoClassMode: (e, target, data) => {
      if (typeof window.setNoClassMode === 'function') window.setNoClassMode(data.mode);
    },
    switchExportImportTab: (e, target, data) => {
      if (typeof window.switchExportImportTab === 'function') window.switchExportImportTab(data.tab);
    },
    openUserGuideModal: (e, target, data) => {
      if (typeof window.openUserGuideModal === 'function') window.openUserGuideModal(data?.tab || 'setup');
    },
    closeUserGuideModal: () => {
      if (typeof window.closeUserGuideModal === 'function') window.closeUserGuideModal();
    },
    toggleGuideMinimize: () => {
      if (typeof window.toggleGuideMinimize === 'function') window.toggleGuideMinimize();
    },
    switchGuideTab: (e, target) => {
      if (typeof window.switchGuideTab === 'function') window.switchGuideTab(target.value);
    },
    navigateGuideStep: (e, target, data) => {
      if (typeof window.navigateGuideStep === 'function') window.navigateGuideStep(parseInt(data.step, 10) || 0);
    },
    filterVaultTips: (e, target, data) => {
      if (typeof window.filterVaultTips === 'function') window.filterVaultTips(data.category);
    },
    updateEventTermInputs: (e, target, data) => {
      if (typeof window.updateEventTermInputs === 'function') window.updateEventTermInputs(data.term || target.value);
    },
    onGradingScaleScopeChange: (e, target, data) => {
      if (typeof window.onGradingScaleScopeChange === 'function') window.onGradingScaleScopeChange();
    },
    onGradingScaleModeChange: (e, target, data) => {
      if (typeof window.onGradingScaleModeChange === 'function') window.onGradingScaleModeChange(data.mode || target.value);
    },
    snoozeBackupReminder: (e, target, data) => {
      if (typeof window.snoozeBackupReminder === 'function') window.snoozeBackupReminder(parseInt(data.days, 10) || 3);
    },
    dismissBackupReminderBanner: (e, target, data) => {
      if (typeof window.dismissBackupReminderBanner === 'function') window.dismissBackupReminderBanner(data.remember === 'true');
    },
    toggleRosterSort: (e, target, data) => {
      if (typeof window.toggleRosterSort === 'function') window.toggleRosterSort(data.col);
    },
    closeModalOnBackdrop: (e, target, data) => {
      if (e.target !== target) return;
      const modalId = data.modal;
      if (!modalId) return;
      if (modalId === 'lost-days-modal' && typeof window.closeLostDaysModal === 'function') window.closeLostDaysModal();
      else if (modalId === 'feedback-modal' && typeof window.closeFeedbackModal === 'function') window.closeFeedbackModal();
      else if (modalId === 'tips-modal' && typeof window.closeTipsModal === 'function') window.closeTipsModal();
      else if (modalId === 'easter-egg-modal' && typeof window.closeEasterEggModal === 'function') window.closeEasterEggModal();
      else if (modalId === 'theme-settings-modal' && typeof window.closeThemeModal === 'function') window.closeThemeModal();
      else {
        const el = document.getElementById(modalId);
        if (el) el.classList.add('hidden');
      }
    },
    closeAndOpen: (e, target, data) => {
      if (data.close) {
        const el = document.getElementById(data.close);
        if (el) el.classList.add('hidden');
      }
      if (data.open) {
        if (data.open === 'bulk-import-modal' && typeof window.openBulkImportModal === 'function') window.openBulkImportModal();
        else if (data.open === 'user-guide-modal' && typeof window.openUserGuideModal === 'function') window.openUserGuideModal();
        else {
          const el = document.getElementById(data.open);
          if (el) el.classList.remove('hidden');
        }
      }
    },
    importBackupAndClose: (e) => {
      if (typeof window.importBackupJSON === 'function') window.importBackupJSON(e);
      if (typeof window.closeExportImportModal === 'function') window.closeExportImportModal();
    },
    noop: () => {},
    // Courses
    moveSubjectOrder: (e, target, data) => {
      if (typeof window.moveSubjectOrder === 'function') window.moveSubjectOrder(parseInt(data.subIdx, 10), parseInt(data.dir, 10));
    },
    openEditSubjectModal: (e, target, data) => {
      if (typeof window.openEditSubjectModal === 'function') window.openEditSubjectModal(data.code);
    },
    requestRemoveSubject: (e, target, data) => {
      if (typeof window.requestRemoveSubject === 'function') window.requestRemoveSubject(data.code);
    },
    openAddSectionModal: (e, target, data) => {
      if (typeof window.openAddSectionModal === 'function') window.openAddSectionModal(data.code);
    },
    moveSectionOrder: (e, target, data) => {
      if (typeof window.moveSectionOrder === 'function') window.moveSectionOrder(parseInt(data.subIdx, 10), parseInt(data.secIdx, 10), parseInt(data.dir, 10));
    },
    openEditSectionModal: (e, target, data) => {
      if (typeof window.openEditSectionModal === 'function') window.openEditSectionModal(data.code, data.sec);
    },
    requestRemoveSection: (e, target, data) => {
      if (typeof window.requestRemoveSection === 'function') window.requestRemoveSection(data.code, data.sec);
    },
    // Grading Criteria & Scale
    updateGradingCategoryField: (e, target, data) => {
      if (typeof window.updateGradingCategoryField === 'function') window.updateGradingCategoryField(parseInt(data.catIdx, 10), data.field, target.value);
    },
    removeGradingCategory: (e, target, data) => {
      if (typeof window.removeGradingCategory === 'function') window.removeGradingCategory(parseInt(data.catIdx, 10));
    },
    autoBalanceCategorySubActivities: (e, target, data) => {
      if (typeof window.autoBalanceCategorySubActivities === 'function') window.autoBalanceCategorySubActivities(parseInt(data.catIdx, 10));
    },
    addGradingSubActivity: (e, target, data) => {
      if (typeof window.addGradingSubActivity === 'function') window.addGradingSubActivity(parseInt(data.catIdx, 10));
    },
    updateGradingSubActivityField: (e, target, data) => {
      if (typeof window.updateGradingSubActivityField === 'function') window.updateGradingSubActivityField(parseInt(data.catIdx, 10), parseInt(data.subIdx, 10), data.field, target.value);
    },
    removeGradingSubActivity: (e, target, data) => {
      if (typeof window.removeGradingSubActivity === 'function') window.removeGradingSubActivity(parseInt(data.catIdx, 10), parseInt(data.subIdx, 10));
    },
    updateGradingScaleItemMin: (e, target, data) => {
      if (typeof window.updateGradingScaleItemMin === 'function') window.updateGradingScaleItemMin(data.grade, target.value);
    },
    toggleGradingScaleAnchor: (e, target, data) => {
      if (typeof window.toggleGradingScaleAnchor === 'function') window.toggleGradingScaleAnchor(data.grade);
    },
    autoCalculateGradingScale: () => {
      if (typeof window.autoCalculateGradingScale === 'function') window.autoCalculateGradingScale();
    },
    clearGradingScaleAnchors: () => {
      if (typeof window.clearGradingScaleAnchors === 'function') window.clearGradingScaleAnchors();
    },
    // No-Class
    removeNoClassDay: (e, target, data) => {
      if (typeof window.removeNoClassDay === 'function') window.removeNoClassDay(data.date);
    },
    // Calendar
    openEditCalendarEvent: (e, target, data) => {
      if (typeof window.openEditCalendarEvent === 'function') window.openEditCalendarEvent(parseInt(data.idx, 10));
    },
    deleteCalendarEventByIndex: (e, target, data) => {
      if (typeof window.deleteCalendarEventByIndex === 'function') window.deleteCalendarEventByIndex(parseInt(data.idx, 10));
    },
    jumpToCalendarEvent: (e, target, data) => {
      if (typeof window.jumpToCalendarEvent === 'function') window.jumpToCalendarEvent(parseInt(data.idx, 10));
    },
    openLostDaysModal: (e, target, data) => {
      if (typeof window.openLostDaysModal === 'function') window.openLostDaysModal(data.course, data.section);
    },
    // Classroom
    openClassroomModal: (e, target, data) => {
      if (typeof window.openClassroomModal === 'function') window.openClassroomModal(data.course, data.section);
    },
    closeClassroomScoresModal: () => {
      if (typeof window.closeClassroomScoresModal === 'function') window.closeClassroomScoresModal();
    },
    confirmClassroomScoresImport: () => {
      if (typeof window.confirmClassroomScoresImport === 'function') window.confirmClassroomScoresImport();
    },
    onClassroomTargetSectionChange: (e, target) => {
      if (typeof window.onClassroomTargetSectionChange === 'function') window.onClassroomTargetSectionChange(target.value);
    },
    triggerGradebookImportScores: () => {
      if (typeof window.triggerGradebookImportScores === 'function') window.triggerGradebookImportScores();
    },
    importGradebookScoresCSV: (e) => {
      if (typeof window.importGradebookScoresCSV === 'function') window.importGradebookScoresCSV(e);
    },
    // Roster
    toggleStudentEmailMenu: (e, target, data) => {
      if (e) e.stopPropagation();
      if (typeof window.toggleStudentEmailMenu === 'function') window.toggleStudentEmailMenu(target, data.email, data.section, data.first, data.last);
    },
    copyStudentEmail: (e, target, data) => {
      if (e) e.stopPropagation();
      if (typeof window.copyStudentEmail === 'function') window.copyStudentEmail(data.email, data.name);
    },
    sendIndividualStudentEmail: (e, target, data) => {
      if (typeof window.closeStudentEmailMenu === 'function') window.closeStudentEmailMenu();
      if (typeof window.sendIndividualStudentEmail === 'function') window.sendIndividualStudentEmail(data.email, data.section, data.first, data.last);
    },
    removeStudent: (e, target, data) => {
      if (typeof window.removeStudent === 'function') window.removeStudent(data.id, data.section);
    },
    selectRosterSection: (e, target, data) => {
      if (typeof window.selectRosterSection === 'function') window.selectRosterSection(data.section);
    },
    // Lesson Planner Modal Actions
    closeLessonModal: () => {
      if (typeof window.closeLessonModal === 'function') window.closeLessonModal();
    },
    saveLessonModalData: () => {
      if (typeof window.saveLessonModalData === 'function') window.saveLessonModalData();
    },
    clearLessonModalData: () => {
      if (typeof window.clearLessonModalData === 'function') window.clearLessonModalData();
    },
    removeNoClassFromModal: () => {
      if (typeof window.removeNoClassFromModal === 'function') window.removeNoClassFromModal();
    },
    markMeetingAsNoClassAndShift: () => {
      if (typeof window.markMeetingAsNoClassAndShift === 'function') window.markMeetingAsNoClassAndShift();
    },
    pullBackScheduleFromModal: () => {
      if (typeof window.pullBackScheduleFromModal === 'function') window.pullBackScheduleFromModal();
    },
    moveToNextViableSlotFromModal: () => {
      if (typeof window.moveToNextViableSlotFromModal === 'function') window.moveToNextViableSlotFromModal();
    },
    // Planner Matrix
    initColumnResize: (e, target, data) => {
      if (typeof window.initColumnResize === 'function') window.initColumnResize(e, data.col);
    },
    openLessonModal: (e, target, data) => {
      if (typeof isDraggingMatrixCard !== 'undefined' && isDraggingMatrixCard) return;
      if (typeof window.openLessonModal === 'function') window.openLessonModal(data.date, data.course, data.section, data.weekend === 'true');
    },
    handleMatrixCardDragStart: (e, target, data) => {
      if (typeof window.handleMatrixCardDragStart === 'function') window.handleMatrixCardDragStart(e, target, data);
    },
    handleMatrixCardDragEnd: (e, target, data) => {
      if (typeof window.handleMatrixCardDragEnd === 'function') window.handleMatrixCardDragEnd(e, target, data);
    },
    handleMatrixCellDragOver: (e, target, data) => {
      if (typeof window.handleMatrixCellDragOver === 'function') window.handleMatrixCellDragOver(e, target, data);
    },
    handleMatrixCellDragLeave: (e, target, data) => {
      if (typeof window.handleMatrixCellDragLeave === 'function') window.handleMatrixCellDragLeave(e, target, data);
    },
    handleMatrixCellDrop: (e, target, data) => {
      if (typeof window.handleMatrixCellDrop === 'function') window.handleMatrixCellDrop(e, target, data);
    },
    copyMatrixActivity: (e, target, data) => {
      if (typeof window.copyMatrixActivity === 'function') window.copyMatrixActivity(data.date, data.course, data.section, e);
    },
    pasteMatrixActivity: (e, target, data) => {
      if (typeof window.pasteMatrixActivity === 'function') window.pasteMatrixActivity(data.date, data.course, data.section, e);
    },
    openEventEditorModal: (e, target, data) => {
      if (typeof window.openEventEditorModal === 'function') window.openEventEditorModal(data.date);
    },
    jumpToMatrixDate: (e, target, data) => {
      if (typeof window.jumpToMatrixDate === 'function') window.jumpToMatrixDate(data.date, data.course || '', data.section || '', data.isSchool === 'true');
    },
    // Gradebook Menus & Action Toggles
    toggleGradebookEnrollMenu: (e) => {
      if (typeof window.toggleGradebookEnrollMenu === 'function') window.toggleGradebookEnrollMenu(e);
    },
    toggleGradebookMoreMenu: (e) => {
      if (typeof window.toggleGradebookMoreMenu === 'function') window.toggleGradebookMoreMenu(e);
    },
    toggleGradebookCommsMenu: (e) => {
      if (typeof window.toggleGradebookCommsMenu === 'function') window.toggleGradebookCommsMenu(e);
    },
    highlightDuplicateStudentInGradebook: (e, target, data) => {
      if (typeof window.highlightDuplicateStudentInGradebook === 'function') {
        window.highlightDuplicateStudentInGradebook(e, target, data);
      }
    },
    // Gradebook Table & Sorting
    toggleGradebookSort: (e, target, data) => {
      if (typeof window.toggleGradebookSort === 'function') window.toggleGradebookSort(data.sort);
    },
    toggleGradebookCategoryCollapse: (e, target, data) => {
      if (typeof window.toggleGradebookCategoryCollapse === 'function') window.toggleGradebookCategoryCollapse(data.catId);
    },
    handleCategoryDragStart: (e, target, data) => {
      if (typeof window.handleCategoryDragStart === 'function') window.handleCategoryDragStart(e, parseInt(data.catIdx, 10));
    },
    handleCategoryDragOver: (e, target) => {
      e.preventDefault();
      target.classList.add('grade-cat-drag-over');
    },
    handleCategoryDragLeave: (e, target) => {
      target.classList.remove('grade-cat-drag-over');
    },
    handleCategoryDrop: (e, target, data) => {
      if (typeof window.handleCategoryDrop === 'function') window.handleCategoryDrop(e, parseInt(data.catIdx, 10));
    },
    selectOnFocus: (e, target) => {
      if (typeof target.select === 'function') target.select();
    },
    handleGradeGridKey: (e, target, data) => {
      if (typeof window.handleGradeGridKey === 'function') window.handleGradeGridKey(e, parseInt(data.row, 10), parseInt(data.col, 10));
    },
    updateDynamicScore: (e, target, data) => {
      if (typeof window.updateDynamicScore === 'function') window.updateDynamicScore(data.student, data.sub, target.value, false, data.section || '');
    },
    updateDynamicScoreCommit: (e, target, data) => {
      if (typeof window.updateDynamicScore === 'function') window.updateDynamicScore(data.student, data.sub, target.value, true, data.section || '');
    },
    updateGradeStatusOverride: (e, target, data) => {
      if (typeof window.updateGradeStatusOverride === 'function') window.updateGradeStatusOverride(data.student, target.value, data.section);
    },
    resetGradebookFilters: () => {
      if (typeof window.resetGradebookFilters === 'function') window.resetGradebookFilters();
    },
    // Gradebook Sidebar
    highlightStudentScoreError: (e, target, data) => {
      if (typeof window.highlightStudentScoreError === 'function') window.highlightStudentScoreError(data.studentId, data.subId, data.section);
    },
    highlightStudentInGradebook: (e, target, data) => {
      if (typeof window.highlightStudentInGradebook === 'function') window.highlightStudentInGradebook(data.studentId, data.section);
    },
    filterGradebookByCohort: (e, target, data) => {
      if (typeof window.filterGradebookByCohort === 'function') {
        const ids = data.studentIds ? data.studentIds.split(',').filter(Boolean) : [];
        window.filterGradebookByCohort(ids, data.cohortLabel);
      }
    },
    // Timetable Sidebar
    setAgendaDay: (e, target, data) => {
      if (typeof window.setAgendaDay === 'function') window.setAgendaDay(data.day);
    },
    highlightTimetableClass: (e, target, data) => {
      if (typeof window.highlightTimetableClass === 'function') window.highlightTimetableClass(data.course, data.section, data.day);
    },
    // UI Theme & Easter Egg
    selectColorTheme: (e, target, data) => {
      if (typeof window.selectColorTheme === 'function') window.selectColorTheme(data.mode, data.theme);
    },
    selectHeaderTheme: (e, target, data) => {
      if (typeof window.selectHeaderTheme === 'function') window.selectHeaderTheme(data.theme || target.dataset.theme);
    },
    selectWindowTheme: (e, target, data) => {
      if (typeof window.selectWindowTheme === 'function') window.selectWindowTheme(data.theme || target.dataset.theme);
    },
    onCustomHeaderColorInput: (e, target, data) => {
      if (typeof window.onCustomHeaderColorInput === 'function') window.onCustomHeaderColorInput(data.type, target.value);
    },
    onCustomWindowColorInput: (e, target, data) => {
      if (typeof window.onCustomWindowColorInput === 'function') window.onCustomWindowColorInput(data.type, target.value);
    },
    resetThemePalettes: () => {
      if (typeof window.resetThemePalettes === 'function') window.resetThemePalettes();
    },
    openThemeModal: () => {
      if (typeof window.openThemeModal === 'function') window.openThemeModal();
    },
    closeThemeModal: () => {
      if (typeof window.closeThemeModal === 'function') window.closeThemeModal();
    },
    saveThemeSettings: () => {
      if (typeof window.saveThemeSettings === 'function') window.saveThemeSettings();
    },
    setThemeMode: (e, target, data) => {
      if (typeof window.setThemeMode === 'function') window.setThemeMode(data.mode || target.dataset.mode);
    },
    clearVaultSearch: () => {
      const input = document.getElementById('vault-search-input');
      if (input) input.value = '';
      if (typeof window.searchVaultTips === 'function') window.searchVaultTips();
    },

    // Student 360 Profile & Consultation Drawer
    openStudentProfile: (e, target, data) => {
      if (typeof window.openStudentProfile === 'function') window.openStudentProfile(e, target, data);
    },
    closeStudentProfile: () => {
      if (typeof window.closeStudentProfile === 'function') window.closeStudentProfile();
    },
    switchStudentProfileTab: (e, target, data) => {
      if (typeof window.switchStudentProfileTab === 'function') window.switchStudentProfileTab(e, target, data);
    },
    navigateStudentProfile: (e, target, data) => {
      if (typeof window.navigateStudentProfile === 'function') window.navigateStudentProfile(e, target, data);
    },
    updateWhatIfScoreInput: (e, target, data) => {
      if (typeof window.updateWhatIfScoreInput === 'function') window.updateWhatIfScoreInput(e, target, data);
    },
    updateWhatIfScoreSlider: (e, target, data) => {
      if (typeof window.updateWhatIfScoreSlider === 'function') window.updateWhatIfScoreSlider(e, target, data);
    },
    updateWhatIfSubScoreInput: (e, target, data) => {
      if (typeof window.updateWhatIfSubScoreInput === 'function') window.updateWhatIfSubScoreInput(e, target, data);
    },
    updateWhatIfSubScoreSlider: (e, target, data) => {
      if (typeof window.updateWhatIfSubScoreSlider === 'function') window.updateWhatIfSubScoreSlider(e, target, data);
    },
    setWhatIfCategoryPreset: (e, target, data) => {
      if (typeof window.setWhatIfCategoryPreset === 'function') window.setWhatIfCategoryPreset(e, target, data);
    },
    setWhatIfSubScorePreset: (e, target, data) => {
      if (typeof window.setWhatIfSubScorePreset === 'function') window.setWhatIfSubScorePreset(e, target, data);
    },
    resetWhatIfSimulation: () => {
      if (typeof window.resetWhatIfSimulation === 'function') window.resetWhatIfSimulation();
    },
    saveNewConsultationNote: () => {
      if (typeof window.saveNewConsultationNote === 'function') window.saveNewConsultationNote();
    },
    deleteConsultationNote: (e, target, data) => {
      if (typeof window.deleteConsultationNote === 'function') window.deleteConsultationNote(e, target, data);
    },
    copyAllStudentNotes: () => {
      if (typeof window.copyAllStudentNotes === 'function') window.copyAllStudentNotes();
    },

    // Syllabus Distributor & Backlog Manager
    openSyllabusDistributorModal: () => {
      if (typeof window.openSyllabusDistributorModal === 'function') window.openSyllabusDistributorModal();
    },
    closeSyllabusDistributorModal: () => {
      if (typeof window.closeSyllabusDistributorModal === 'function') window.closeSyllabusDistributorModal();
    },
    switchSyllabusDistributorTab: (e, target, data) => {
      if (typeof window.switchSyllabusDistributorTab === 'function') window.switchSyllabusDistributorTab(e, target, data);
    },
    onSyllabusCourseSelectChange: () => {
      if (typeof window.onSyllabusCourseSelectChange === 'function') window.onSyllabusCourseSelectChange();
    },
    distributeSingleBacklogItem: (e, target, data) => {
      if (typeof window.distributeSingleBacklogItem === 'function') window.distributeSingleBacklogItem(e, target, data);
    },
    removeBacklogItem: (e, target, data) => {
      if (typeof window.removeBacklogItem === 'function') window.removeBacklogItem(e, target, data);
    },
    clearSyllabusBacklog: () => {
      if (typeof window.clearSyllabusBacklog === 'function') window.clearSyllabusBacklog();
    },
    loadSampleSyllabusOutline: () => {
      if (typeof window.loadSampleSyllabusOutline === 'function') window.loadSampleSyllabusOutline();
    },
    executeAutoDistributeSyllabus: () => {
      if (typeof window.executeAutoDistributeSyllabus === 'function') window.executeAutoDistributeSyllabus();
    },

    // Global Command Palette
    openCommandPalette: () => {
      if (typeof window.openCommandPalette === 'function') window.openCommandPalette();
    },
    closeCommandPalette: () => {
      if (typeof window.closeCommandPalette === 'function') window.closeCommandPalette();
    },
    onCommandPaletteInputChange: (e) => {
      if (typeof window.onCommandPaletteInputChange === 'function') window.onCommandPaletteInputChange(e);
    },
    executeCommandPaletteResult: (e, target, data) => {
      if (typeof window.executeCommandPaletteResult === 'function') window.executeCommandPaletteResult(e, target, data);
    },

    // Lesson Planner Assessment Linking
    onLessonModalTypeChange: () => {
      if (typeof window.onLessonModalTypeChange === 'function') window.onLessonModalTypeChange();
    },
    toggleLessonAssessmentLinkFields: () => {
      if (typeof window.toggleLessonAssessmentLinkFields === 'function') window.toggleLessonAssessmentLinkFields();
    },

    // Quick Grade Single-Activity Score Entry
    openQuickGradeModal: (e, target, data) => {
      if (typeof window.openQuickGradeModal === 'function') window.openQuickGradeModal(data.subId || '');
    },
    closeQuickGradeModal: () => {
      if (typeof window.closeQuickGradeModal === 'function') window.closeQuickGradeModal();
    },
    onQuickGradeActivityChange: (e, target) => {
      if (typeof window.onQuickGradeActivityChange === 'function') window.onQuickGradeActivityChange(target.value);
    },
    navigateQuickGradeActivity: (e, target, data) => {
      if (typeof window.navigateQuickGradeActivity === 'function') window.navigateQuickGradeActivity(parseInt(data.delta, 10) || 0);
    },
    onQuickGradeSearchInput: (e, target) => {
      if (typeof window.onQuickGradeSearchInput === 'function') window.onQuickGradeSearchInput(target.value);
    },
    handleQuickGradeSearchKey: (e) => {
      if (typeof window.handleQuickGradeSearchKey === 'function') window.handleQuickGradeSearchKey(e);
    },
    onQuickGradeStackModeChange: (e, target) => {
      if (typeof window.onQuickGradeStackModeChange === 'function') window.onQuickGradeStackModeChange(target.checked);
    },
    setQuickGradeFilter: (e, target, data) => {
      if (typeof window.setQuickGradeFilter === 'function') window.setQuickGradeFilter(data.filter);
    },
    resetQuickGradeViewFilter: () => {
      if (typeof window.resetQuickGradeViewFilter === 'function') window.resetQuickGradeViewFilter();
    },
    onQuickGradeSortChange: (e, target) => {
      if (typeof window.onQuickGradeSortChange === 'function') window.onQuickGradeSortChange(target.value);
    },
    toggleQuickGradeBulkBar: () => {
      if (typeof window.toggleQuickGradeBulkBar === 'function') window.toggleQuickGradeBulkBar();
    },
    onQuickGradeScoreInput: (e, target, data) => {
      if (typeof window.onQuickGradeScoreInput === 'function') window.onQuickGradeScoreInput(target, data);
    },
    onQuickGradeScoreBlur: (e, target, data) => {
      if (typeof window.onQuickGradeScoreBlur === 'function') window.onQuickGradeScoreBlur(target, data);
    },
    quickGradeSetRowScore: (e, target, data) => {
      if (typeof window.quickGradeSetRowScore === 'function') {
        window.quickGradeSetRowScore(data.student, data.section || '', parseFloat(data.score) || 0, parseInt(data.rowIdx, 10));
      }
    },
    handleQuickGradeScoreKey: (e, target, data) => {
      if (typeof window.handleQuickGradeScoreKey === 'function') window.handleQuickGradeScoreKey(e, target, data);
    },
    quickGradeFillScores: (e, target, data) => {
      if (typeof window.quickGradeFillScores === 'function') window.quickGradeFillScores(data.mode);
    },
    applyQuickGradePaste: () => {
      if (typeof window.applyQuickGradePaste === 'function') window.applyQuickGradePaste();
    },
    undoQuickGradeBulk: () => {
      if (typeof window.undoQuickGradeBulk === 'function') window.undoQuickGradeBulk();
    },

    // Student Portal Publisher & Multi-Instructor Admin
    openStudentPortalPublishModal: () => {
      if (typeof window.openStudentPortalPublishModal === 'function') window.openStudentPortalPublishModal();
    },
    closeStudentPortalPublishModal: () => {
      if (typeof window.closeStudentPortalPublishModal === 'function') window.closeStudentPortalPublishModal();
    },
    togglePortalSectionSelection: (e, target, data) => {
      if (typeof window.togglePortalSectionSelection === 'function') window.togglePortalSectionSelection(e, target, data);
    },
    selectAllPortalSections: (e, target, data) => {
      if (typeof window.selectAllPortalSections === 'function') window.selectAllPortalSections(e, target, data);
    },
    onPortalPrivacyPrefChange: () => {
      if (typeof window.onPortalPrivacyPrefChange === 'function') window.onPortalPrivacyPrefChange();
    },
    copyStudentPortalLink: () => {
      if (typeof window.copyStudentPortalLink === 'function') window.copyStudentPortalLink();
    },
    facultyPortalSignInGoogle: () => {
      if (typeof window.facultyPortalSignInGoogle === 'function') window.facultyPortalSignInGoogle();
    },
    facultyPortalSignOut: () => {
      if (typeof window.facultyPortalSignOut === 'function') window.facultyPortalSignOut();
    },
    toggleAdminFacultyPanel: () => {
      if (typeof window.toggleAdminFacultyPanel === 'function') window.toggleAdminFacultyPanel();
    },
    adminAddFacultyAccount: () => {
      if (typeof window.adminAddFacultyAccount === 'function') window.adminAddFacultyAccount();
    },
    adminToggleFacultyActive: (e, target, data) => {
      if (typeof window.adminToggleFacultyActive === 'function') window.adminToggleFacultyActive(e, target, data);
    },
    publishSelectedSectionsToPortal: () => {
      if (typeof window.publishSelectedSectionsToPortal === 'function') window.publishSelectedSectionsToPortal();
    },
    unpublishPortalSection: (e, target, data) => {
      if (typeof window.unpublishPortalSection === 'function') window.unpublishPortalSection(e, target, data);
    },
    startFreshWorkspace: () => {
      if (typeof window.startFreshWorkspace === 'function') window.startFreshWorkspace();
    },
    dismissOnboardingBanner: () => {
      if (typeof window.dismissOnboardingBanner === 'function') window.dismissOnboardingBanner();
    }
  });

  // Auto-initialize as soon as DOM is interactive or ready
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initEventDelegation);
    } else {
      initEventDelegation();
    }
  }
})();