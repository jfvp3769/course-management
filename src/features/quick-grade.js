/* ===========================================================================
 * QUICK GRADE — FOCUSED SINGLE-ACTIVITY SCORE ENTRY
 * ---------------------------------------------------------------------------
 * Dedicated native <dialog> workflow for entering scores for one activity at
 * a time: keyboard-first navigation, Stack Mode for unsorted papers, live
 * activity KPIs, bulk fill, spreadsheet paste, and one-click undo.
 * ======================================================================== */

const quickGradeState = {
  sectionKey: '',
  subId: '',
  filter: 'all',        // 'all' | 'zero' | 'over'
  sort: 'name',         // 'name' | 'id' | 'score-desc' | 'score-asc'
  search: '',
  stackMode: true,
  undoSnapshot: null,   // { subId, label, entries: [{ student, prevVal }] }
  dialogBound: false,
  suppressNextBlur: false
};

function _getQuickGradeFlattenedActivities(config) {
  const list = [];
  if (!config || !Array.isArray(config.categories)) return list;
  config.categories.forEach(cat => {
    if (Array.isArray(cat.subActivities) && cat.subActivities.length > 0) {
      cat.subActivities.forEach(sub => {
        list.push({
          catId: cat.id,
          catName: cat.name,
          catWeight: parseFloat(cat.weight) || 0,
          subId: sub.id,
          subName: sub.name,
          maxScore: (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100,
          subWeight: parseFloat(sub.weight) || 0,
          cat,
          sub
        });
      });
    }
  });
  return list;
}

function _announceQuickGradeStatus(msg) {
  const live = document.getElementById('quick-grade-live-status');
  if (live) {
    live.textContent = '';
    setTimeout(() => { live.textContent = msg; }, 20);
  }
}

function _bindQuickGradeDialogOnce() {
  if (quickGradeState.dialogBound) return;
  const dialog = document.getElementById('quick-grade-modal');
  if (!dialog) return;
  quickGradeState.dialogBound = true;

  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
    if (typeof renderGradebook === 'function') {
      renderGradebook();
    }
  });

  // Progressive enhancement fallback for browsers without <dialog closedby="any">
  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) {
        closeQuickGradeModal();
      }
      pressedOutside = false;
    });
  }
}

function _getQuickGradeSectionStudents(sectionKey, config) {
  const students = (Array.isArray(studentRoster) ? studentRoster : []).filter(s =>
    typeof matchesGradebookScope === 'function'
      ? matchesGradebookScope(s.section, sectionKey)
      : (!sectionKey || s.section === sectionKey)
  );
  students.forEach(s => {
    if (typeof ensureStudentScores === 'function') ensureStudentScores(s, config);
  });
  return students;
}

function _getQuickGradeVisibleStudents(allStudents, activity) {
  const searchTerm = (quickGradeState.search || '').toLowerCase().trim();
  const maxScore = activity.maxScore;

  let filtered = allStudents.filter(s => {
    if (searchTerm) {
      const hay = `${s.id || ''} ${s.last || ''} ${s.first || ''} ${s.section || ''}`.toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    const scoreVal = getStudentScore(s, activity.subId, activity.catId, maxScore);
    if (quickGradeState.filter === 'zero') {
      return !scoreVal || scoreVal === 0;
    }
    if (quickGradeState.filter === 'over') {
      return scoreVal > maxScore;
    }
    return true;
  });

  const sortMode = quickGradeState.sort || 'name';
  filtered.sort((a, b) => {
    if (sortMode === 'id') {
      return (a.id || '').localeCompare(b.id || '', undefined, { numeric: true, sensitivity: 'base' });
    }
    if (sortMode === 'score-desc' || sortMode === 'score-asc') {
      const va = getStudentScore(a, activity.subId, activity.catId, maxScore);
      const vb = getStudentScore(b, activity.subId, activity.catId, maxScore);
      if (va !== vb) return sortMode === 'score-desc' ? (vb - va) : (va - vb);
    }
    const na = `${a.last || ''}, ${a.first || ''}`.trim().toLowerCase();
    const nb = `${b.last || ''}, ${b.first || ''}`.trim().toLowerCase();
    const cmp = na.localeCompare(nb, undefined, { sensitivity: 'base' });
    return cmp !== 0 ? cmp : (a.id || '').localeCompare(b.id || '', undefined, { numeric: true });
  });

  return filtered;
}

function _populateQuickGradeActivitySelect(config, selectedSubId) {
  const select = document.getElementById('quick-grade-activity-select');
  if (!select) return;
  let html = '';
  (config.categories || []).forEach(cat => {
    if (!cat.subActivities || cat.subActivities.length === 0) return;
    html += `<optgroup label="${escapeHtml(cat.name)} (${cat.weight}%)">`;
    cat.subActivities.forEach(sub => {
      const maxPts = (sub.maxScore && sub.maxScore > 0) ? sub.maxScore : 100;
      const sel = sub.id === selectedSubId ? 'selected' : '';
      html += `<option value="${escapeHtml(sub.id)}" ${sel}>${escapeHtml(sub.name)} (${maxPts} pts)</option>`;
    });
    html += '</optgroup>';
  });
  select.innerHTML = html;
  if (selectedSubId) select.value = selectedSubId;
}

function _updateQuickGradeFilterButtons() {
  const modes = ['all', 'zero', 'over'];
  modes.forEach(m => {
    const btn = document.getElementById(`qg-filter-${m}`);
    if (!btn) return;
    const active = quickGradeState.filter === m;
    if (active) {
      btn.className = 'px-2 py-1 rounded-md transition cursor-pointer bg-emerald-600 text-white shadow-2xs';
      btn.setAttribute('aria-pressed', 'true');
    } else {
      btn.className = 'px-2 py-1 rounded-md transition cursor-pointer text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800';
      btn.setAttribute('aria-pressed', 'false');
    }
  });
}

function _updateQuickGradeStats(allStudents, activity) {
  const total = allStudents.length;
  const maxScore = activity.maxScore;
  let entered = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  let overMaxCount = 0;

  allStudents.forEach(s => {
    const val = getStudentScore(s, activity.subId, activity.catId, maxScore);
    if (val > 0) entered++;
    if (val > maxScore) overMaxCount++;
    sum += val;
    if (val < min) min = val;
    if (val > max) max = val;
  });

  const enteredEl = document.getElementById('quick-grade-stat-entered');
  const progressEl = document.getElementById('quick-grade-progress');
  const maxEl = document.getElementById('quick-grade-stat-max');
  const meanEl = document.getElementById('quick-grade-stat-mean');
  const rangeEl = document.getElementById('quick-grade-stat-range');
  const warnEl = document.getElementById('quick-grade-stat-warnings');

  if (enteredEl) enteredEl.textContent = `${entered} / ${total}`;
  if (progressEl) {
    progressEl.max = Math.max(1, total);
    progressEl.value = entered;
  }
  if (maxEl) maxEl.textContent = `${maxScore} pts`;

  if (total > 0) {
    const mean = sum / total;
    const meanPct = maxScore > 0 ? (mean / maxScore) * 100 : 0;
    if (meanEl) meanEl.textContent = `${mean.toFixed(1)} (${meanPct.toFixed(1)}%)`;
    if (rangeEl) rangeEl.textContent = `${min} – ${max}`;
  } else {
    if (meanEl) meanEl.textContent = '—';
    if (rangeEl) rangeEl.textContent = '—';
  }

  if (warnEl) {
    if (overMaxCount > 0) {
      warnEl.textContent = `⚠ ${overMaxCount} Over Max`;
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
  }
}

function _updateQuickGradeUndoButton() {
  const undoBtn = document.getElementById('quick-grade-undo-btn');
  if (!undoBtn) return;
  if (quickGradeState.undoSnapshot && quickGradeState.undoSnapshot.subId === quickGradeState.subId) {
    undoBtn.classList.remove('hidden');
    undoBtn.title = `Undo ${quickGradeState.undoSnapshot.label}`;
  } else {
    undoBtn.classList.add('hidden');
  }
}

function renderQuickGradeList(focusFirstInput = false) {
  const container = document.getElementById('quick-grade-list-container');
  if (!container) return;

  const config = getGradingConfig(quickGradeState.sectionKey);
  const activities = _getQuickGradeFlattenedActivities(config);
  const activity = activities.find(a => a.subId === quickGradeState.subId) || activities[0];

  if (!activity) {
    container.innerHTML = `
      <div class="py-12 px-6 text-center text-slate-500 dark:text-slate-400 text-xs">
        No graded activities configured for this section yet. Open <strong>Grading Criteria</strong> to add activities.
      </div>
    `;
    return;
  }

  quickGradeState.subId = activity.subId;

  const titleEl = document.getElementById('quick-grade-title');
  const subtitleEl = document.getElementById('quick-grade-subtitle');
  const scopeBadgeEl = document.getElementById('quick-grade-scope-badge');
  const scopeInfo = getGradebookScopeInfo(quickGradeState.sectionKey);

  if (titleEl) titleEl.textContent = `${activity.subName}`;
  if (subtitleEl) subtitleEl.textContent = `${activity.catName} (${activity.catWeight}%) • Activity weight: ${activity.subWeight}% • Max: ${activity.maxScore} pts`;
  if (scopeBadgeEl) scopeBadgeEl.textContent = scopeInfo.label || quickGradeState.sectionKey || 'Class';

  const actIdx = activities.findIndex(a => a.subId === activity.subId);
  const prevBtn = document.getElementById('quick-grade-prev-btn');
  const nextBtn = document.getElementById('quick-grade-next-btn');
  if (prevBtn) prevBtn.disabled = actIdx <= 0;
  if (nextBtn) nextBtn.disabled = actIdx < 0 || actIdx >= activities.length - 1;

  const allStudents = _getQuickGradeSectionStudents(quickGradeState.sectionKey, config);
  _updateQuickGradeStats(allStudents, activity);
  _updateQuickGradeFilterButtons();
  _updateQuickGradeUndoButton();

  const visible = _getQuickGradeVisibleStudents(allStudents, activity);

  if (visible.length === 0) {
    container.innerHTML = `
      <div class="py-10 px-6 text-center text-slate-500 dark:text-slate-400 text-xs space-y-2">
        <p class="font-semibold">${allStudents.length === 0 ? 'No students enrolled in this class yet.' : 'No students match your current search or filter.'}</p>
        ${allStudents.length > 0 ? `<button type="button" data-action="resetQuickGradeViewFilter" class="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs transition cursor-pointer">Show All Students</button>` : ''}
      </div>
    `;
    return;
  }

  const maxScore = activity.maxScore;
  const isSubjectScope = scopeInfo.isSubject;

  container.innerHTML = visible.map((s, idx) => {
    const val = getStudentScore(s, activity.subId, activity.catId, maxScore);
    const pct = maxScore > 0 ? (val / maxScore) * 100 : 0;
    const isOverMax = val > maxScore;
    const isZero = !val || val === 0;
    const shortSec = (s.section || '').includes(' - ') ? s.section.split(' - ').slice(1).join(' - ') : (s.section || '');
    const inputId = `qg-input-${idx}`;
    const pctClass = isOverMax
      ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-700'
      : (isZero
        ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
        : (pct >= 75
          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
          : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'));

    const inputBorderClass = isOverMax
      ? 'border-rose-500 dark:border-rose-500 bg-rose-50 dark:bg-rose-950/70 text-rose-800 dark:text-rose-200 ring-2 ring-rose-400/60'
      : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100';

    return `
      <div class="quick-grade-row px-5 py-2.5 flex items-center justify-between gap-3 transition-colors group" data-qg-row="${idx}" data-student-id="${escapeHtml(s.id)}" data-section="${escapeHtml(s.section)}">
        <div class="flex items-center gap-3 min-w-0 flex-1">
          <span class="w-6 text-right font-mono text-[11px] font-bold text-slate-400 dark:text-slate-500 shrink-0">${idx + 1}.</span>
          <div class="min-w-0 flex-1">
            <label for="${inputId}" class="block font-bold text-xs sm:text-sm text-slate-900 dark:text-slate-100 truncate cursor-pointer">
              ${escapeHtml(s.last)}, ${escapeHtml(s.first)}
            </label>
            <div class="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
              <span>${escapeHtml(s.id)}</span>
              ${isSubjectScope ? `<span class="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold border border-slate-200 dark:border-slate-700">${escapeHtml(shortSec)}</span>` : ''}
            </div>
          </div>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <!-- Quick Preset Buttons -->
          <div class="hidden sm:flex items-center gap-1 opacity-60 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
            <button type="button" tabindex="-1" data-action="quickGradeSetRowScore" data-row-idx="${idx}" data-student="${escapeHtml(s.id)}" data-section="${escapeHtml(s.section)}" data-score="${maxScore}" class="h-7 px-2 rounded-md bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-mono text-[10px] font-extrabold transition cursor-pointer" title="Set perfect score (${maxScore})">Max</button>
            <button type="button" tabindex="-1" data-action="quickGradeSetRowScore" data-row-idx="${idx}" data-student="${escapeHtml(s.id)}" data-section="${escapeHtml(s.section)}" data-score="0" class="h-7 px-2 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 font-mono text-[10px] font-bold transition cursor-pointer" title="Set score to 0">0</button>
          </div>

          <div class="flex items-center gap-1.5">
            <input type="text"
              id="${inputId}"
              name="qg_score_${idx}"
              inputmode="decimal"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              enterkeyhint="${idx < visible.length - 1 ? 'next' : 'done'}"
              value="${val}"
              aria-invalid="${isOverMax ? 'true' : 'false'}"
              aria-describedby="qg-pct-${idx}"
              data-qg-index="${idx}"
              data-student="${escapeHtml(s.id)}"
              data-section="${escapeHtml(s.section)}"
              data-action-focus="selectOnFocus"
              data-action-input="onQuickGradeScoreInput"
              data-action-blur="onQuickGradeScoreBlur"
              data-action-keydown="handleQuickGradeScoreKey"
              class="quick-grade-score-input w-20 sm:w-24 text-center font-mono font-black rounded-lg border px-2 py-1 transition ${inputBorderClass}">
            <span class="text-xs font-mono font-bold text-slate-400 dark:text-slate-500 w-10 text-left">/ ${maxScore}</span>
          </div>

          <span id="qg-pct-${idx}" data-qg-pct="${idx}" class="w-16 text-center font-mono text-[11px] font-extrabold px-1.5 py-1 rounded-md border ${pctClass}">
            ${isOverMax ? `⚠ ${Math.round(pct)}%` : `${pct.toFixed(0)}%`}
          </span>
        </div>
      </div>
    `;
  }).join('');

  if (focusFirstInput) {
    const firstInput = container.querySelector('input[data-qg-index="0"]');
    if (firstInput) {
      setTimeout(() => {
        firstInput.focus();
        firstInput.select();
      }, 30);
    }
  }
}

function openQuickGradeModal(subId = '') {
  const dialog = document.getElementById('quick-grade-modal');
  if (!dialog) return;
  _bindQuickGradeDialogOnce();

  const secSelect = document.getElementById('gradebook-section-select');
  const selectedSec = secSelect ? secSelect.value : '';
  const config = getGradingConfig(selectedSec);
  const activities = _getQuickGradeFlattenedActivities(config);

  if (activities.length === 0) {
    if (typeof showToast === 'function') {
      showToast('No activities found. Add activities in Grading Criteria first.', 'ℹ️');
    }
    return;
  }

  quickGradeState.sectionKey = selectedSec;
  quickGradeState.subId = (subId && activities.some(a => a.subId === subId)) ? subId : activities[0].subId;
  quickGradeState.filter = 'all';
  quickGradeState.search = '';
  quickGradeState.undoSnapshot = null;

  const searchInput = document.getElementById('quick-grade-search');
  if (searchInput) searchInput.value = '';
  const sortSelect = document.getElementById('quick-grade-sort');
  if (sortSelect) sortSelect.value = quickGradeState.sort;
  const stackCheckbox = document.getElementById('quick-grade-stack-mode');
  if (stackCheckbox) stackCheckbox.checked = quickGradeState.stackMode;

  const bulkPanel = document.getElementById('quick-grade-bulk-panel');
  const bulkBtn = document.getElementById('quick-grade-bulk-toggle-btn');
  if (bulkPanel) bulkPanel.classList.add('hidden');
  if (bulkBtn) bulkBtn.setAttribute('aria-expanded', 'false');

  _populateQuickGradeActivitySelect(config, quickGradeState.subId);

  if (!dialog.open) {
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  renderQuickGradeList(true);
}

function closeQuickGradeModal() {
  const dialog = document.getElementById('quick-grade-modal');
  if (!dialog) return;
  if (dialog.open) {
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
      if (typeof renderGradebook === 'function') renderGradebook();
    }
  }
}

function onQuickGradeActivityChange(val) {
  if (!val) return;
  quickGradeState.subId = val;
  quickGradeState.undoSnapshot = null;
  renderQuickGradeList(true);
}

function navigateQuickGradeActivity(delta) {
  const config = getGradingConfig(quickGradeState.sectionKey);
  const activities = _getQuickGradeFlattenedActivities(config);
  const idx = activities.findIndex(a => a.subId === quickGradeState.subId);
  if (idx < 0) return;
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= activities.length) return;
  quickGradeState.subId = activities[nextIdx].subId;
  quickGradeState.undoSnapshot = null;
  const select = document.getElementById('quick-grade-activity-select');
  if (select) select.value = quickGradeState.subId;
  renderQuickGradeList(true);
}

function onQuickGradeSearchInput(val) {
  quickGradeState.search = val || '';
  renderQuickGradeList(false);
}

function _isQuickGradeEnterKey(e) {
  return e.key === 'Enter' || e.code === 'NumpadEnter' || e.keyCode === 13;
}

function handleQuickGradeSearchKey(e) {
  if (_isQuickGradeEnterKey(e)) {
    if (e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const firstInput = document.querySelector('#quick-grade-list-container input[data-qg-index="0"]');
    if (firstInput) {
      firstInput.focus();
      firstInput.select();
    }
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    const firstInput = document.querySelector('#quick-grade-list-container input[data-qg-index="0"]');
    if (firstInput) {
      firstInput.focus();
      firstInput.select();
    }
  }
}

function onQuickGradeStackModeChange(checked) {
  quickGradeState.stackMode = !!checked;
  if (quickGradeState.stackMode) {
    const searchInput = document.getElementById('quick-grade-search');
    if (searchInput) searchInput.focus();
  }
}

function setQuickGradeFilter(filterMode) {
  quickGradeState.filter = filterMode || 'all';
  renderQuickGradeList(false);
}

function resetQuickGradeViewFilter() {
  quickGradeState.filter = 'all';
  quickGradeState.search = '';
  const searchInput = document.getElementById('quick-grade-search');
  if (searchInput) searchInput.value = '';
  renderQuickGradeList(true);
}

function onQuickGradeSortChange(sortMode) {
  quickGradeState.sort = sortMode || 'name';
  renderQuickGradeList(false);
}

function toggleQuickGradeBulkBar() {
  const panel = document.getElementById('quick-grade-bulk-panel');
  const btn = document.getElementById('quick-grade-bulk-toggle-btn');
  if (!panel) return;
  const willOpen = panel.classList.contains('hidden');
  panel.classList.toggle('hidden');
  if (btn) btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
}

function _applyQuickGradeSingleScore(studentId, studentSection, rawValue, rowIdx, immediate = false) {
  const config = getGradingConfig(quickGradeState.sectionKey);
  const activities = _getQuickGradeFlattenedActivities(config);
  const activity = activities.find(a => a.subId === quickGradeState.subId);
  if (!activity) return;

  const trimmed = String(rawValue ?? '').trim();
  const parsed = trimmed === '' ? 0 : parseFloat(trimmed);
  const isInvalidNum = trimmed !== '' && (isNaN(parsed) || parsed < 0);
  const numVal = isInvalidNum ? 0 : Math.max(0, parsed);
  const maxScore = activity.maxScore;
  const isOverMax = !isInvalidNum && numVal > maxScore;

  // Update model via existing updateDynamicScore so gradebook row, legacy fields & saveAppState stay in sync
  if (typeof updateDynamicScore === 'function') {
    updateDynamicScore(studentId, activity.subId, numVal, immediate, studentSection);
  }

  // Update row UI in-place without losing focus
  const inputEl = document.querySelector(`#quick-grade-list-container input[data-qg-index="${rowIdx}"]`);
  const pctEl = document.querySelector(`#quick-grade-list-container [data-qg-pct="${rowIdx}"]`);

  if (inputEl) {
    if (isOverMax || (immediate && isInvalidNum)) {
      inputEl.setAttribute('aria-invalid', 'true');
      inputEl.classList.add('border-rose-500', 'dark:border-rose-500', 'bg-rose-50', 'dark:bg-rose-950/70', 'text-rose-800', 'dark:text-rose-200', 'ring-2', 'ring-rose-400/60');
      inputEl.classList.remove('border-slate-300', 'dark:border-slate-600', 'bg-white', 'dark:bg-slate-950');
    } else {
      inputEl.setAttribute('aria-invalid', 'false');
      inputEl.classList.remove('border-rose-500', 'dark:border-rose-500', 'bg-rose-50', 'dark:bg-rose-950/70', 'text-rose-800', 'dark:text-rose-200', 'ring-2', 'ring-rose-400/60');
      inputEl.classList.add('border-slate-300', 'dark:border-slate-600', 'bg-white', 'dark:bg-slate-950');
    }
  }

  if (pctEl) {
    const pct = maxScore > 0 ? (numVal / maxScore) * 100 : 0;
    const isZero = !numVal || numVal === 0;
    pctEl.textContent = isOverMax ? `⚠ ${Math.round(pct)}%` : `${pct.toFixed(0)}%`;
    pctEl.className = 'w-16 text-center font-mono text-[11px] font-extrabold px-1.5 py-1 rounded-md border ' + (
      isOverMax
        ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-700'
        : (isZero
          ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
          : (pct >= 75
            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
            : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'))
    );
  }

  const allStudents = _getQuickGradeSectionStudents(quickGradeState.sectionKey, config);
  _updateQuickGradeStats(allStudents, activity);
}

function onQuickGradeScoreInput(target, data) {
  const rowIdx = parseInt(data.qgIndex, 10);
  _applyQuickGradeSingleScore(data.student, data.section || '', target.value, rowIdx, false);
}

function onQuickGradeScoreBlur(target, data) {
  if (quickGradeState.suppressNextBlur) {
    quickGradeState.suppressNextBlur = false;
    return;
  }
  const rowIdx = parseInt(data.qgIndex, 10);
  const trimmed = String(target.value ?? '').trim();
  const parsed = trimmed === '' ? 0 : parseFloat(trimmed);
  const cleanVal = (isNaN(parsed) || parsed < 0) ? 0 : parsed;
  target.value = String(cleanVal);
  _applyQuickGradeSingleScore(data.student, data.section || '', cleanVal, rowIdx, true);
}

function quickGradeSetRowScore(studentId, studentSection, scoreVal, rowIdx) {
  const inputEl = document.querySelector(`#quick-grade-list-container input[data-qg-index="${rowIdx}"]`);
  if (inputEl) inputEl.value = String(scoreVal);
  _applyQuickGradeSingleScore(studentId, studentSection, scoreVal, rowIdx, true);
  // Advance focus to next row for rapid clicking/entry
  const nextInput = document.querySelector(`#quick-grade-list-container input[data-qg-index="${rowIdx + 1}"]`);
  if (nextInput) {
    nextInput.focus();
    nextInput.select();
  }
}

function handleQuickGradeScoreKey(e, target, data) {
  const rowIdx = parseInt(data.qgIndex, 10);
  if (_isQuickGradeEnterKey(e)) {
    if (e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    onQuickGradeScoreBlur(target, data);

    // Stack Mode: when searching an unsorted stack of papers, Enter commits and resets search for the next paper
    if (quickGradeState.stackMode && quickGradeState.search.trim() !== '') {
      quickGradeState.search = '';
      const searchInput = document.getElementById('quick-grade-search');
      if (searchInput) {
        searchInput.value = '';
        quickGradeState.suppressNextBlur = true;
        renderQuickGradeList(false);
        const container = document.getElementById('quick-grade-list-container');
        if (container) container.scrollTop = 0;
        searchInput.focus();
        searchInput.select();
        quickGradeState.suppressNextBlur = false;
      }
      return;
    }

    const delta = e.shiftKey ? -1 : 1;
    const nextInput = document.querySelector(`#quick-grade-list-container input[data-qg-index="${rowIdx + delta}"]`);
    if (nextInput) {
      quickGradeState.suppressNextBlur = true;
      nextInput.focus();
      nextInput.select();
      quickGradeState.suppressNextBlur = false;
    }
  } else if (e.key === '/') {
    e.preventDefault();
    const searchInput = document.getElementById('quick-grade-search');
    if (searchInput) {
      searchInput.focus();
      searchInput.select();
    }
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    const nextInput = document.querySelector(`#quick-grade-list-container input[data-qg-index="${rowIdx + 1}"]`);
    if (nextInput) {
      nextInput.focus();
      nextInput.select();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (rowIdx === 0) {
      const searchInput = document.getElementById('quick-grade-search');
      if (searchInput) searchInput.focus();
      return;
    }
    const prevInput = document.querySelector(`#quick-grade-list-container input[data-qg-index="${rowIdx - 1}"]`);
    if (prevInput) {
      prevInput.focus();
      prevInput.select();
    }
  }
}

function quickGradeFillScores(mode) {
  const config = getGradingConfig(quickGradeState.sectionKey);
  const activities = _getQuickGradeFlattenedActivities(config);
  const activity = activities.find(a => a.subId === quickGradeState.subId);
  if (!activity) return;

  const allStudents = _getQuickGradeSectionStudents(quickGradeState.sectionKey, config);
  const targets = _getQuickGradeVisibleStudents(allStudents, activity);
  if (targets.length === 0) return;

  let fillValue = activity.maxScore;
  let onlyZeros = false;
  let actionLabel = 'Bulk Fill';

  if (mode === 'perfect-zero') {
    fillValue = activity.maxScore;
    onlyZeros = true;
    actionLabel = `Fill 0s with ${fillValue}`;
  } else if (mode === 'perfect-all') {
    fillValue = activity.maxScore;
    actionLabel = `Fill All with ${fillValue}`;
  } else if (mode === 'clear-all') {
    fillValue = 0;
    actionLabel = 'Reset to 0';
  } else if (mode === 'custom-zero' || mode === 'custom-all') {
    const customInput = document.getElementById('quick-grade-custom-fill-input');
    const parsed = parseFloat(customInput ? customInput.value : '');
    if (isNaN(parsed) || parsed < 0) {
      if (typeof showToast === 'function') showToast('Enter a valid non-negative score first.', '⚠️');
      if (customInput) customInput.focus();
      return;
    }
    fillValue = parsed;
    onlyZeros = (mode === 'custom-zero');
    actionLabel = onlyZeros ? `Fill 0s with ${fillValue}` : `Fill All with ${fillValue}`;
  }

  const snapshot = [];
  let updatedCount = 0;

  targets.forEach(s => {
    const prev = getStudentScore(s, activity.subId, activity.catId, activity.maxScore);
    if (onlyZeros && prev > 0) return;
    snapshot.push({ student: s, prevVal: prev });
    if (!s.scores || typeof s.scores !== 'object') s.scores = {};
    s.scores[activity.subId] = fillValue;
    updatedCount++;
  });

  if (updatedCount === 0) {
    if (typeof showToast === 'function') showToast('No matching students needed updating.', 'ℹ️');
    return;
  }

  quickGradeState.undoSnapshot = {
    subId: activity.subId,
    label: actionLabel,
    entries: snapshot
  };

  if (typeof saveAppState === 'function') saveAppState(true);
  renderQuickGradeList(false);
  const msg = `${actionLabel}: updated ${updatedCount} student${updatedCount === 1 ? '' : 's'}.`;
  _announceQuickGradeStatus(msg);
  if (typeof showToast === 'function') showToast(msg, '✓');
}

function applyQuickGradePaste() {
  const textarea = document.getElementById('quick-grade-paste-textarea');
  if (!textarea) return;
  const raw = textarea.value.trim();
  if (!raw) {
    if (typeof showToast === 'function') showToast('Paste scores first (one per line or ID/Name + tab + score).', 'ℹ️');
    textarea.focus();
    return;
  }

  const config = getGradingConfig(quickGradeState.sectionKey);
  const activities = _getQuickGradeFlattenedActivities(config);
  const activity = activities.find(a => a.subId === quickGradeState.subId);
  if (!activity) return;

  const allStudents = _getQuickGradeSectionStudents(quickGradeState.sectionKey, config);
  const visible = _getQuickGradeVisibleStudents(allStudents, activity);
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  // Detect whether lines are key-value pairs (ID/Name + tab/comma + score) or plain sequential scores
  const isKeyed = lines.some(l => l.includes('\t') || (l.includes(',') && isNaN(parseFloat(l.split(',')[0].trim()))));

  const snapshot = [];
  let updatedCount = 0;

  if (isKeyed) {
    lines.forEach(line => {
      const parts = line.includes('\t') ? line.split('\t') : line.split(',');
      if (parts.length < 2) return;
      const key = parts[0].trim().toLowerCase();
      const scoreNum = parseFloat(parts[parts.length - 1].trim());
      if (isNaN(scoreNum) || scoreNum < 0) return;

      const match = allStudents.find(s => {
        const idNorm = (s.id || '').trim().toLowerCase();
        const full1 = `${s.last || ''}, ${s.first || ''}`.trim().toLowerCase();
        const full2 = `${s.first || ''} ${s.last || ''}`.trim().toLowerCase();
        const lastOnly = (s.last || '').trim().toLowerCase();
        return idNorm === key || full1 === key || full2 === key || (key.length >= 3 && lastOnly === key);
      });
      if (!match) return;

      const prev = getStudentScore(match, activity.subId, activity.catId, activity.maxScore);
      snapshot.push({ student: match, prevVal: prev });
      if (!match.scores || typeof match.scores !== 'object') match.scores = {};
      match.scores[activity.subId] = scoreNum;
      updatedCount++;
    });
  } else {
    const scores = lines.map(l => parseFloat(l)).filter(n => !isNaN(n) && n >= 0);
    const count = Math.min(scores.length, visible.length);
    for (let i = 0; i < count; i++) {
      const s = visible[i];
      const prev = getStudentScore(s, activity.subId, activity.catId, activity.maxScore);
      snapshot.push({ student: s, prevVal: prev });
      if (!s.scores || typeof s.scores !== 'object') s.scores = {};
      s.scores[activity.subId] = scores[i];
      updatedCount++;
    }
  }

  if (updatedCount === 0) {
    if (typeof showToast === 'function') showToast('Could not match any valid scores from pasted text.', '⚠️');
    return;
  }

  quickGradeState.undoSnapshot = {
    subId: activity.subId,
    label: 'Paste Scores',
    entries: snapshot
  };

  textarea.value = '';
  if (typeof saveAppState === 'function') saveAppState(true);
  renderQuickGradeList(false);
  const msg = `Pasted ${updatedCount} score${updatedCount === 1 ? '' : 's'} into ${activity.subName}.`;
  _announceQuickGradeStatus(msg);
  if (typeof showToast === 'function') showToast(msg, '✓');
}

function undoQuickGradeBulk() {
  const snap = quickGradeState.undoSnapshot;
  if (!snap || snap.subId !== quickGradeState.subId) return;

  snap.entries.forEach(({ student, prevVal }) => {
    if (!student.scores || typeof student.scores !== 'object') student.scores = {};
    student.scores[snap.subId] = prevVal;
  });

  const label = snap.label;
  quickGradeState.undoSnapshot = null;
  if (typeof saveAppState === 'function') saveAppState(true);
  renderQuickGradeList(false);
  const msg = `Undid "${label}" (${snap.entries.length} students restored).`;
  _announceQuickGradeStatus(msg);
  if (typeof showToast === 'function') showToast(msg, '↩');
}

window.openQuickGradeModal = openQuickGradeModal;
window.closeQuickGradeModal = closeQuickGradeModal;
window.onQuickGradeActivityChange = onQuickGradeActivityChange;
window.navigateQuickGradeActivity = navigateQuickGradeActivity;
window.onQuickGradeSearchInput = onQuickGradeSearchInput;
window.handleQuickGradeSearchKey = handleQuickGradeSearchKey;
window.onQuickGradeStackModeChange = onQuickGradeStackModeChange;
window.setQuickGradeFilter = setQuickGradeFilter;
window.resetQuickGradeViewFilter = resetQuickGradeViewFilter;
window.onQuickGradeSortChange = onQuickGradeSortChange;
window.toggleQuickGradeBulkBar = toggleQuickGradeBulkBar;
window.onQuickGradeScoreInput = onQuickGradeScoreInput;
window.onQuickGradeScoreBlur = onQuickGradeScoreBlur;
window.quickGradeSetRowScore = quickGradeSetRowScore;
window.handleQuickGradeScoreKey = handleQuickGradeScoreKey;
window.quickGradeFillScores = quickGradeFillScores;
window.applyQuickGradePaste = applyQuickGradePaste;
window.undoQuickGradeBulk = undoQuickGradeBulk;
