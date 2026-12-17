/* ===========================================================================
 * GRADING SCALE EDITOR
 * ---------------------------------------------------------------------------
 * Per-subject, per-section or default numeric-grade threshold configuration.
 * ======================================================================== */

function parseGradingScaleScope(scope) {
  if (!scope || scope === '__default__') {
    return { type: 'default', key: '__default__' };
  }
  if (scope.startsWith('subject:')) {
    return { type: 'subject', key: scope.replace(/^subject:/, '').trim() };
  }
  const secKey = scope.startsWith('section:') ? scope.replace(/^section:/, '').trim() : scope.trim();
  return { type: 'section', key: secKey };
}

function openGradingScaleModal() {
  const secSelect = document.getElementById('gradebook-section-select');
  const selectedSec = secSelect ? secSelect.value : '';

  const subjects = (courseData.subjects || []).map(s => s.code);
  const allSections = [];
  (courseData.subjects || []).forEach(sub => {
    (sub.sections || []).forEach(sec => allSections.push(sub.code + ' - ' + sec));
  });

  const scopeSelect = document.getElementById('grading-scale-scope-select');
  if (scopeSelect) {
    scopeSelect.innerHTML = `
      <option value="__default__">Default Institutional Scale (All Subjects & Sections)</option>
      ${subjects.length > 0 ? `
        <optgroup label="Subjects (Applies to all sections in subject)">
          ${subjects.map(c => `<option value="subject:${escapeHtml(c)}">Subject: ${escapeHtml(c)}</option>`).join('')}
        </optgroup>
      ` : ''}
      ${allSections.length > 0 ? `
        <optgroup label="Specific Sections (Overrides subject & default)">
          ${allSections.map(s => `<option value="section:${escapeHtml(s)}">Section: ${escapeHtml(s)}</option>`).join('')}
        </optgroup>
      ` : ''}
    `;

    if (selectedSec && typeof isGradebookSubjectScope === 'function' && isGradebookSubjectScope(selectedSec)) {
      const subCode = selectedSec.slice('subject:'.length).trim();
      scopeSelect.value = subjects.includes(subCode) ? `subject:${subCode}` : '__default__';
    } else if (selectedSec && allSections.includes(selectedSec)) {
      scopeSelect.value = `section:${selectedSec}`;
    } else {
      scopeSelect.value = '__default__';
    }
  }

  onGradingScaleScopeChange();
  const modal = document.getElementById('grading-scale-modal');
  if (modal) modal.classList.remove('hidden');
}

function closeGradingScaleModal() {
  const modal = document.getElementById('grading-scale-modal');
  if (modal) modal.classList.add('hidden');
}

function onGradingScaleScopeChange() {
  const scopeSelect = document.getElementById('grading-scale-scope-select');
  const rawScope = scopeSelect ? scopeSelect.value : '__default__';
  currentEditingScaleScope = rawScope;

  const scopeInfo = parseGradingScaleScope(rawScope);

  const toggleContainer = document.getElementById('grading-scale-section-toggle-container');
  const hintEl = document.getElementById('grading-scale-scope-hint');
  const errorEl = document.getElementById('grading-scale-error-msg');
  const radioDefault = document.getElementById('grading-scale-mode-default');
  const radioCustom = document.getElementById('grading-scale-mode-custom');
  const labelDefault = document.getElementById('grading-scale-mode-default-label');
  const labelCustom = document.getElementById('grading-scale-mode-custom-label');
  const resetBtn = document.getElementById('grading-scale-reset-section-btn');

  if (errorEl) errorEl.classList.add('hidden');

  if (scopeInfo.type === 'default') {
    if (toggleContainer) toggleContainer.classList.add('hidden');
    if (hintEl) hintEl.innerText = 'Configuring global default grading scale. Subjects and sections without custom scales automatically inherit these thresholds.';
    currentEditingScaleMode = 'custom';
    const { scale } = getActiveGradingScale('');
    currentEditingScaleData = JSON.parse(JSON.stringify(scale));
  } else if (scopeInfo.type === 'subject') {
    if (toggleContainer) toggleContainer.classList.remove('hidden');
    const hasCustom = !!(courseData.gradingScales && courseData.gradingScales.subjects && courseData.gradingScales.subjects[scopeInfo.key]);
    currentEditingScaleMode = hasCustom ? 'custom' : 'default';

    if (radioDefault) radioDefault.checked = !hasCustom;
    if (radioCustom) radioCustom.checked = hasCustom;
    if (labelDefault) labelDefault.innerText = 'Use Default Grading Scale';
    if (labelCustom) labelCustom.innerText = `Customize for Subject "${scopeInfo.key}"`;
    if (resetBtn) resetBtn.innerText = '↺ Sync with Default';

    if (hasCustom) {
      if (hintEl) hintEl.innerText = `Subject "${scopeInfo.key}" is currently using a custom scale applied to all sections under it. Click "Sync with Default" to revert.`;
      currentEditingScaleData = JSON.parse(JSON.stringify(courseData.gradingScales.subjects[scopeInfo.key]));
    } else {
      if (hintEl) hintEl.innerText = `Subject "${scopeInfo.key}" currently inherits the default grading scale. Select "Customize for Subject" to set subject-wide thresholds.`;
      const { scale } = getActiveGradingScale('');
      currentEditingScaleData = JSON.parse(JSON.stringify(scale));
    }
  } else {
    // Section scope
    if (toggleContainer) toggleContainer.classList.remove('hidden');
    const hasCustom = !!(courseData.gradingScales && courseData.gradingScales.sections && courseData.gradingScales.sections[scopeInfo.key]);
    currentEditingScaleMode = hasCustom ? 'custom' : 'default';

    const subCode = scopeInfo.key.includes(' - ') ? scopeInfo.key.split(' - ')[0].trim() : scopeInfo.key.trim();
    const subjectHasCustom = !!(courseData.gradingScales && courseData.gradingScales.subjects && courseData.gradingScales.subjects[subCode]);

    if (radioDefault) radioDefault.checked = !hasCustom;
    if (radioCustom) radioCustom.checked = hasCustom;
    if (labelDefault) labelDefault.innerText = subjectHasCustom ? `Inherit Subject Scale (${subCode})` : 'Use Default Grading Scale';
    if (labelCustom) labelCustom.innerText = 'Customize for this Section';
    if (resetBtn) resetBtn.innerText = subjectHasCustom ? `↺ Sync with Subject (${subCode})` : '↺ Sync with Default';

    if (hasCustom) {
      if (hintEl) hintEl.innerText = `Section "${scopeInfo.key}" is currently using a custom grading scale. Click "${subjectHasCustom ? `Sync with Subject (${subCode})` : 'Sync with Default'}" to revert.`;
      currentEditingScaleData = JSON.parse(JSON.stringify(courseData.gradingScales.sections[scopeInfo.key]));
    } else {
      if (hintEl) {
        hintEl.innerText = subjectHasCustom
          ? `Section "${scopeInfo.key}" currently inherits the custom Subject Scale for "${subCode}". Select "Customize for this Section" to override.`
          : `Section "${scopeInfo.key}" currently inherits the default grading scale. Select "Customize for this Section" to create section-specific thresholds.`;
      }
      // Load parent scale (subject scale if present, otherwise default scale)
      const { scale } = getActiveGradingScale(scopeInfo.key);
      currentEditingScaleData = JSON.parse(JSON.stringify(scale));
    }
  }

  renderGradingScaleInputs();
}

function onGradingScaleModeChange(mode) {
  currentEditingScaleMode = mode;
  const scopeInfo = parseGradingScaleScope(currentEditingScaleScope);
  const hintEl = document.getElementById('grading-scale-scope-hint');

  if (mode === 'default') {
    if (scopeInfo.type === 'subject') {
      const { scale } = getActiveGradingScale('');
      currentEditingScaleData = JSON.parse(JSON.stringify(scale));
      if (hintEl) hintEl.innerText = `Subject "${scopeInfo.key}" will inherit the default grading scale.`;
    } else {
      const subCode = scopeInfo.key.includes(' - ') ? scopeInfo.key.split(' - ')[0].trim() : scopeInfo.key.trim();
      const subjectHasCustom = !!(courseData.gradingScales && courseData.gradingScales.subjects && courseData.gradingScales.subjects[subCode]);
      if (subjectHasCustom) {
        currentEditingScaleData = JSON.parse(JSON.stringify(courseData.gradingScales.subjects[subCode]));
        if (hintEl) hintEl.innerText = `Section "${scopeInfo.key}" will inherit the Subject Scale (${subCode}).`;
      } else {
        const { scale } = getActiveGradingScale('');
        currentEditingScaleData = JSON.parse(JSON.stringify(scale));
        if (hintEl) hintEl.innerText = `Section "${scopeInfo.key}" will inherit the default grading scale.`;
      }
    }
  } else {
    if (scopeInfo.type === 'subject') {
      if (hintEl) hintEl.innerText = `Custom scale enabled for Subject "${scopeInfo.key}". Modify threshold values below.`;
    } else {
      if (hintEl) hintEl.innerText = `Custom scale enabled for Section "${scopeInfo.key}". Modify threshold values below.`;
    }
  }
  renderGradingScaleInputs();
}

function resetSectionScaleToDefault() {
  const scopeInfo = parseGradingScaleScope(currentEditingScaleScope);
  if (scopeInfo.type === 'default') return;

  currentEditingScaleMode = 'default';
  const radioDefault = document.getElementById('grading-scale-mode-default');
  if (radioDefault) radioDefault.checked = true;

  if (scopeInfo.type === 'subject') {
    const { scale } = getActiveGradingScale('');
    currentEditingScaleData = deepClone(scale);
    showToast(`Reset Subject "${scopeInfo.key}" to default scale.`);
  } else {
    const subCode = scopeInfo.key.includes(' - ') ? scopeInfo.key.split(' - ')[0].trim() : scopeInfo.key.trim();
    const subjectHasCustom = !!(courseData.gradingScales && courseData.gradingScales.subjects && courseData.gradingScales.subjects[subCode]);
    if (subjectHasCustom) {
      currentEditingScaleData = deepClone(courseData.gradingScales.subjects[subCode]);
      showToast(`Reset "${scopeInfo.key}" to Subject (${subCode}) scale.`);
    } else {
      const { scale } = getActiveGradingScale('');
      currentEditingScaleData = deepClone(scale);
      showToast(`Reset "${scopeInfo.key}" to default scale.`);
    }
  }
  renderGradingScaleInputs();
}

function restoreDefaultGradingScale() {
  currentEditingScaleData = deepClone(DEFAULT_GRADING_SCALE || DEFAULT_MSU_SCALE);
  renderGradingScaleInputs();
  showToast("Reset to default institutional grading scale (95.56% - 60.00%).");
}
// Backward-compatibility alias. This MUST be a window property: a top-level
// `const` creates a global *lexical* binding, never a property of `window`, and
// index.html:2246 has data-action="restoreOfficialMsuScale". dispatchAction()
// (src/core/events.js) consults the ActionRegistry and then window[action], so
// the "Reset to Default Scale" button silently did nothing but console.warn.
window.restoreOfficialMsuScale = restoreDefaultGradingScale;

function isAnchorableGrade(grade) {
  return grade !== 'INC' && grade !== '5.00';
}

function getAnchorableScaleItems() {
  return (currentEditingScaleData || []).filter(item => isAnchorableGrade(item.grade));
}

function updateGradingScaleAnchorBar(isReadOnly) {
  const bar = document.getElementById('grading-scale-anchor-bar');
  const statusEl = document.getElementById('grading-scale-anchor-status');
  const clearBtn = document.getElementById('grading-scale-clear-anchors-btn');
  if (!bar) return;

  if (isReadOnly) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');

  const locked = getAnchorableScaleItems().filter(item => !!item.anchored);
  if (locked.length === 0) {
    if (statusEl) {
      statusEl.innerText = 'Lock anchor grades (1.00–3.00) to auto-calculate thresholds in between, or click Auto-Calculate to space evenly from 100% to 3.00.';
    }
    if (clearBtn) clearBtn.classList.add('hidden');
  } else {
    const names = locked.map(i => i.grade).join(', ');
    if (statusEl) {
      statusEl.innerText = `Anchors locked (${names}) — editing a locked grade live-updates the thresholds in between.`;
    }
    if (clearBtn) clearBtn.classList.remove('hidden');
  }
}

function syncUnlockedScaleInputsToDom(excludeGrade) {
  const container = document.getElementById('grading-scale-inputs-container');
  if (!container) return;
  const inputs = container.querySelectorAll('input[data-grade]');
  inputs.forEach(input => {
    const g = input.dataset.grade;
    if (g === excludeGrade) return;
    const item = currentEditingScaleData.find(i => i.grade === g);
    if (item && !item.anchored && typeof item.min === 'number' && !isNaN(item.min)) {
      input.value = item.min;
    }
  });
}

function interpolateGradingScaleFromAnchors(options) {
  const opts = options || {};
  const live = !!opts.live;
  const editedGrade = opts.editedGrade || null;
  const errorEl = document.getElementById('grading-scale-error-msg');

  const passing = getAnchorableScaleItems();
  if (passing.length < 2) return false;

  const lockedIndices = [];
  for (let i = 0; i < passing.length; i++) {
    if (passing[i].anchored) lockedIndices.push(i);
  }

  if (live && lockedIndices.length === 0) return false;

  const points = [];
  if (!lockedIndices.includes(0)) {
    points.push({ idx: -1, min: 100, label: '100% ceiling' });
  }
  for (const idx of lockedIndices) {
    points.push({ idx, min: passing[idx].min, label: passing[idx].grade });
  }
  const lastIdx = passing.length - 1;
  if (!lockedIndices.includes(lastIdx)) {
    points.push({ idx: lastIdx, min: passing[lastIdx].min, label: passing[lastIdx].grade });
  }

  // Validate all control points are valid numbers in [0, 100] and strictly descending
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (typeof p.min !== 'number' || isNaN(p.min) || p.min < 0 || p.min > 100) {
      if (!live) {
        const msg = `Cannot auto-calculate: ${p.label} must be a valid percentage between 0 and 100.`;
        if (errorEl) {
          errorEl.innerText = msg;
          errorEl.classList.remove('hidden');
        }
        showToast(`Invalid anchor value for ${p.label}.`, '⚠️');
      }
      return false;
    }
    if (i > 0 && points[i - 1].min <= p.min) {
      if (!live) {
        const prev = points[i - 1];
        const msg = `Cannot auto-calculate: ${prev.label} (${prev.min}%) must be strictly higher than ${p.label} (${p.min}%).`;
        if (errorEl) {
          errorEl.innerText = msg;
          errorEl.classList.remove('hidden');
        }
        showToast(`Anchor conflict: ${prev.label} must be higher than ${p.label}.`, '⚠️');
      }
      return false;
    }
  }

  if (errorEl) errorEl.classList.add('hidden');

  let updatedCount = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    const steps = end.idx - start.idx;
    if (steps <= 1) continue;

    for (let k = start.idx + 1; k < end.idx; k++) {
      const raw = start.min - ((k - start.idx) / steps) * (start.min - end.min);
      passing[k].min = Math.round(raw * 100) / 100;
      updatedCount++;
    }
  }

  syncUnlockedScaleInputsToDom(editedGrade);

  if (!live) {
    if (updatedCount === 0) {
      showToast('All passing grades are locked. Unlock at least one grade to auto-calculate.', 'ℹ️');
    } else if (lockedIndices.length === 0) {
      showToast(`Auto-calculated ${updatedCount} thresholds evenly from 100% to 3.00 (${passing[lastIdx].min}%).`);
    } else {
      const names = lockedIndices.map(i => passing[i].grade).join(', ');
      showToast(`Auto-calculated ${updatedCount} thresholds between anchors (${names}).`);
    }
  }

  return true;
}

function toggleGradingScaleAnchor(grade) {
  const isReadOnly = (currentEditingScaleScope !== '__default__' && currentEditingScaleMode === 'default');
  if (isReadOnly || !isAnchorableGrade(grade)) return;

  const item = currentEditingScaleData.find(i => i.grade === grade);
  if (!item) return;

  if (item.anchored) {
    delete item.anchored;
  } else {
    item.anchored = true;
  }

  renderGradingScaleInputs();
}

function clearGradingScaleAnchors() {
  const isReadOnly = (currentEditingScaleScope !== '__default__' && currentEditingScaleMode === 'default');
  if (isReadOnly) return;

  currentEditingScaleData.forEach(item => {
    if (item.anchored) delete item.anchored;
  });
  renderGradingScaleInputs();
  showToast('Unlocked all anchor grades.');
}

function autoCalculateGradingScale() {
  const isReadOnly = (currentEditingScaleScope !== '__default__' && currentEditingScaleMode === 'default');
  if (isReadOnly) return;
  interpolateGradingScaleFromAnchors({ live: false });
}

function updateGradingScaleItemMin(grade, val) {
  const item = currentEditingScaleData.find(i => i.grade === grade);
  if (item) {
    const parsed = parseFloat(val);
    item.min = isNaN(parsed) ? NaN : parsed;
    const errorEl = document.getElementById('grading-scale-error-msg');
    if (errorEl) errorEl.classList.add('hidden');

    if (item.anchored && !isNaN(parsed)) {
      interpolateGradingScaleFromAnchors({ live: true, editedGrade: grade });
    }
  }
}

function renderGradingScaleInputs() {
  const container = document.getElementById('grading-scale-inputs-container');
  if (!container) return;
  const isReadOnly = (currentEditingScaleScope !== '__default__' && currentEditingScaleMode === 'default');

  updateGradingScaleAnchorBar(isReadOnly);

  container.innerHTML = currentEditingScaleData.filter(item => item.grade !== '5.00').map(item => {
    const anchorable = isAnchorableGrade(item.grade);
    const isAnchored = anchorable && !!item.anchored;
    const safeId = 'grade-min-' + String(item.grade).replace(/[^a-zA-Z0-9_-]/g, '_');

    const cardClass = item.grade === 'INC'
      ? 'border-orange-200 dark:border-orange-900/60 bg-orange-50/40 dark:bg-orange-950/40'
      : isAnchored
        ? 'border-amber-400 dark:border-amber-500 bg-amber-50/60 dark:bg-amber-950/35 ring-1 ring-amber-300/60 dark:ring-amber-600/40'
        : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-900/60';

    const lockButtonHtml = (anchorable && !isReadOnly) ? `
      <button type="button"
        data-action="toggleGradingScaleAnchor"
        data-grade="${escapeHtml(item.grade)}"
        aria-pressed="${isAnchored ? 'true' : 'false'}"
        aria-label="Lock grade ${escapeHtml(item.grade)} as anchor"
        title="${isAnchored ? 'Anchor locked — click to unlock' : 'Lock as anchor grade'}"
        class="w-6 h-6 shrink-0 flex items-center justify-center rounded-md transition ${isAnchored
          ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-400/70 hover:bg-amber-500/30'
          : 'text-slate-400 dark:text-slate-500 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40'}">
        ${isAnchored
          ? '<svg aria-hidden="true" class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clip-rule="evenodd"/></svg>'
          : '<svg aria-hidden="true" class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z"/></svg>'}
      </button>
    ` : '';

    return `
      <div class="p-2.5 rounded-xl border ${cardClass} space-y-1 transition-colors">
        <div class="flex items-center justify-between gap-1">
          <span class="font-black text-sm ${item.grade === 'INC' ? 'text-orange-700 dark:text-orange-400' : (parseFloat(item.grade) <= 1.75 ? 'text-emerald-700 dark:text-emerald-400' : (parseFloat(item.grade) <= 2.50 ? 'text-blue-700 dark:text-blue-400' : 'text-amber-700 dark:text-amber-400'))}">${item.grade}</span>
          <div class="flex items-center gap-1 shrink-0">
            ${isAnchored
              ? '<span class="text-[9px] font-sans font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-200/80 dark:bg-amber-800/70 text-amber-900 dark:text-amber-200">Anchor</span>'
              : `<span class="text-[10px] text-slate-500 dark:text-slate-400 font-sans font-medium">${escapeHtml(item.desc || item.status || '')}</span>`}
            ${lockButtonHtml}
          </div>
        </div>
        <div class="flex items-center gap-1">
          <label for="${safeId}" class="text-[10px] font-bold text-slate-400 dark:text-slate-500">Min:</label>
          <input id="${safeId}" type="number" min="0" max="100" step="any" ${isReadOnly ? 'disabled' : ''} value="${isNaN(item.min) ? '' : item.min}" data-action-input="updateGradingScaleItemMin" data-grade="${escapeHtml(item.grade)}" class="w-full bg-white dark:bg-slate-950 border ${isAnchored ? 'border-amber-400 dark:border-amber-600' : 'border-slate-300 dark:border-slate-700'} rounded px-2 py-1 text-xs font-mono font-bold text-slate-800 dark:text-slate-100 ${isReadOnly ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 cursor-not-allowed' : 'focus:ring-2 focus:ring-amber-500'}">
          <span class="text-xs font-bold text-slate-500 dark:text-slate-400">%</span>
        </div>
      </div>
    `;
  }).join('') + `
    <div class="p-2.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/40 space-y-1">
      <div class="flex items-center justify-between">
        <span class="font-black text-sm text-rose-700 dark:text-rose-400">5.00</span>
        <span class="text-[10px] text-rose-600 dark:text-rose-400 font-sans font-medium">Failed</span>
      </div>
      <div class="text-[11px] text-slate-500 dark:text-slate-400 font-sans pt-1">
        Automatic for all scores below INC
      </div>
    </div>
  `;
}

function saveGradingScaleModal() {
  const errorEl = document.getElementById('grading-scale-error-msg');
  if (errorEl) errorEl.classList.add('hidden');

  const scopeInfo = parseGradingScaleScope(currentEditingScaleScope);

  // Monotonic validation: ensure thresholds are valid numbers and strictly descending
  if (scopeInfo.type === 'default' || currentEditingScaleMode === 'custom') {
    // 1. Check all entries are numbers in 0-100 range
    for (let i = 0; i < currentEditingScaleData.length; i++) {
      const item = currentEditingScaleData[i];
      if (item.grade === '5.00') continue; // 5.00 is always 0.00
      if (typeof item.min !== 'number' || isNaN(item.min) || item.min < 0 || item.min > 100) {
        if (errorEl) {
          errorEl.innerText = `Invalid percentage for grade ${item.grade}: must be a number between 0 and 100.`;
          errorEl.classList.remove('hidden');
        }
        showToast(`Invalid threshold for grade ${item.grade}.`, '⚠️');
        return;
      }
    }

    // 2. Check monotonic descending order (1.00 > 1.25 > 1.50 > ... > 3.00 > INC > 0)
    for (let i = 0; i < currentEditingScaleData.length - 1; i++) {
      const higher = currentEditingScaleData[i];
      const lower = currentEditingScaleData[i + 1];
      if (lower.grade === '5.00') {
        if (higher.min <= 0) {
          if (errorEl) {
            errorEl.innerText = `Threshold for ${higher.grade} (${higher.min}%) must be strictly greater than 0%.`;
            errorEl.classList.remove('hidden');
          }
          showToast(`Threshold for ${higher.grade} must be > 0%.`, '⚠️');
          return;
        }
      } else if (higher.min <= lower.min) {
        if (errorEl) {
          errorEl.innerText = `Inconsistent grading scale: threshold for ${higher.grade} (${higher.min}%) must be strictly higher than ${lower.grade} (${lower.min}%).`;
          errorEl.classList.remove('hidden');
        }
        showToast(`Scale error: ${higher.grade} must be higher than ${lower.grade}.`, '⚠️');
        return;
      }
    }
  }

  if (!courseData.gradingScales) {
    courseData.gradingScales = { default: JSON.parse(JSON.stringify(DEFAULT_GRADING_SCALE || DEFAULT_MSU_SCALE)), subjects: {}, sections: {} };
  }
  if (!courseData.gradingScales.subjects) courseData.gradingScales.subjects = {};
  if (!courseData.gradingScales.sections) courseData.gradingScales.sections = {};

  if (scopeInfo.type === 'default') {
    courseData.gradingScales.default = JSON.parse(JSON.stringify(currentEditingScaleData));
    showToast("Default grading scale saved!");
  } else if (scopeInfo.type === 'subject') {
    if (currentEditingScaleMode === 'default') {
      delete courseData.gradingScales.subjects[scopeInfo.key];
      showToast(`Subject "${scopeInfo.key}" set to use default scale.`);
    } else {
      courseData.gradingScales.subjects[scopeInfo.key] = JSON.parse(JSON.stringify(currentEditingScaleData));
      showToast(`Custom grading scale saved for Subject "${scopeInfo.key}"!`);
    }
  } else {
    // Section scope
    if (currentEditingScaleMode === 'default') {
      delete courseData.gradingScales.sections[scopeInfo.key];
      showToast(`Section "${scopeInfo.key}" set to inherit scale.`);
    } else {
      courseData.gradingScales.sections[scopeInfo.key] = JSON.parse(JSON.stringify(currentEditingScaleData));
      showToast(`Custom grading scale saved for "${scopeInfo.key}"!`);
    }
  }

  saveAppState();
  closeGradingScaleModal();
  renderGradebook();
}
