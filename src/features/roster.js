/* ===========================================================================
 * STUDENT ROSTER
 * ---------------------------------------------------------------------------
 * Roster table rendering, filtering, sorting, and student add/import/remove.
 * ======================================================================== */

function getRosterSortIndicator(colKey) {
  const activeCol = (!rosterSortState.col || rosterSortState.col === 'default') ? 'name' : rosterSortState.col;
  if (activeCol !== colKey) {
    return '<span class="text-[10px] text-slate-400 opacity-60 ml-1 inline-block">⇅</span>';
  }
  return rosterSortState.direction === 'desc'
    ? '<span class="text-[11px] app-themed-link font-black ml-1 inline-block">▼</span>'
    : '<span class="text-[11px] app-themed-link font-black ml-1 inline-block">▲</span>';
}

function toggleRosterSort(colKey) {
  saveAppState(true);
  const defaultDir = (colKey === 'date') ? 'desc' : 'asc';
  const secondDir = defaultDir === 'desc' ? 'asc' : 'desc';
  const currentActiveCol = (!rosterSortState.col || rosterSortState.col === 'default') ? 'name' : rosterSortState.col;

  if (currentActiveCol === colKey) {
    if (rosterSortState.direction === defaultDir) {
      rosterSortState.direction = secondDir;
      rosterSortState.col = colKey;
    } else {
      // 3rd click resets back to default sort (Last Name A-Z)
      rosterSortState.col = 'name';
      rosterSortState.direction = 'asc';
    }
  } else {
    rosterSortState.col = colKey;
    rosterSortState.direction = defaultDir;
  }
  renderStudentRoster();
}

let activeEmailMenuTrigger = null;

function closeStudentEmailMenu() {
  const menu = document.getElementById('roster-email-dropdown-menu');
  if (menu) menu.classList.add('hidden');
  activeEmailMenuTrigger = null;
}

function copyStudentEmail(email, name = '') {
  if (!email) {
    showToast("Student does not have an email address recorded.", "⚠️");
    return;
  }
  const cleanEmail = email.trim();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(cleanEmail).then(() => {
      showToast(`Copied ${cleanEmail} to clipboard!`, '📋');
    }).catch(() => {
      _fallbackCopyStudentEmail(cleanEmail);
    });
  } else {
    _fallbackCopyStudentEmail(cleanEmail);
  }
  closeStudentEmailMenu();
}

function _fallbackCopyStudentEmail(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    document.execCommand('copy');
    showToast(`Copied ${text} to clipboard!`, '📋');
  } catch (err) {
    showToast(`Could not copy: ${text}`, '⚠️');
  }
  document.body.removeChild(ta);
}

function toggleStudentEmailMenu(triggerBtn, email, section, first, last) {
  let menu = document.getElementById('roster-email-dropdown-menu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'roster-email-dropdown-menu';
    menu.className = 'fixed z-50 hidden bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-slate-200 dark:border-slate-700 py-1.5 w-48 text-left font-sans text-xs divide-y divide-slate-100 dark:divide-slate-700/60 select-none';
    document.body.appendChild(menu);
  }

  if (!menu.classList.contains('hidden') && activeEmailMenuTrigger === triggerBtn) {
    closeStudentEmailMenu();
    return;
  }

  activeEmailMenuTrigger = triggerBtn;
  const safeEmail = escapeHtml(email || '');
  const safeSec = escapeHtml(section || '');
  const safeFirst = escapeHtml(first || '');
  const safeLast = escapeHtml(last || '');

  menu.innerHTML = `
    <div class="px-3 py-1.5 bg-slate-50 dark:bg-slate-900/40 border-b border-slate-100 dark:border-slate-700/60">
      <div class="text-[9px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">Student Email</div>
      <div class="text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-300 truncate" title="${safeEmail}">${safeEmail || 'None'}</div>
    </div>
    <div class="py-1">
      <button type="button" data-action="copyStudentEmail" data-email="${safeEmail}" data-name="${safeFirst} ${safeLast}"
              class="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition font-semibold text-xs cursor-pointer">
        <svg class="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>
        <span>Copy Email</span>
      </button>
      <button type="button" data-action="sendIndividualStudentEmail" data-email="${safeEmail}" data-section="${safeSec}" data-first="${safeFirst}" data-last="${safeLast}"
              class="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-slate-700 text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 transition font-semibold text-xs cursor-pointer">
        <svg class="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
        <span>Send Email</span>
      </button>
    </div>
  `;

  if (triggerBtn && typeof triggerBtn.getBoundingClientRect === 'function') {
    const rect = triggerBtn.getBoundingClientRect();
    const menuWidth = 192;
    const menuHeight = 90;
    let top = rect.bottom + 4;
    let left = rect.left;

    if (left + menuWidth > window.innerWidth - 8) {
      left = window.innerWidth - menuWidth - 8;
    }
    if (top + menuHeight > window.innerHeight - 8 && rect.top > menuHeight) {
      top = rect.top - menuHeight - 4;
    }

    menu.style.top = `${Math.max(4, Math.round(top))}px`;
    menu.style.left = `${Math.max(4, Math.round(left))}px`;
  }
  menu.classList.remove('hidden');
}

window.toggleStudentEmailMenu = toggleStudentEmailMenu;
window.copyStudentEmail = copyStudentEmail;
window.closeStudentEmailMenu = closeStudentEmailMenu;
window.toggleRosterSort = toggleRosterSort;
window.getRosterSortIndicator = getRosterSortIndicator;

function renderStudentRoster() {
  if (typeof renderGradebook === 'function') {
    renderGradebook();
  }
  const tbody = document.getElementById('student-table-body');
  const filterSelect = document.getElementById('roster-section-filter');
  if (!tbody) return;

  ['id', 'name', 'date', 'grade'].forEach(k => {
    const el = document.getElementById(`roster-sort-${k}`);
    if (el) el.innerHTML = getRosterSortIndicator(k);
  });

  const allSections = [];
  courseData.subjects.forEach(sub => {
    sub.sections.forEach(sec => allSections.push(sub.code + ' - ' + sec));
  });

  if (filterSelect) {
    const currentVal = filterSelect.value;
    if (allSections.length === 0) {
      filterSelect.innerHTML = '<option value="">No sections added</option>';
    } else {
      filterSelect.innerHTML = allSections.map(s => `
            <option value="${s}" ${(currentVal === s || (!currentVal && s === allSections[0]) || (currentVal === 'all' && s === allSections[0])) ? 'selected' : ''}>${escapeHtml(s)}</option>
          `).join('');

      if (allSections.includes(currentVal)) {
        filterSelect.value = currentVal;
      } else {
        filterSelect.value = allSections[0];
      }
    }
  }

  // Precalculate and attach Final Grades to each student for the Roster
  studentRoster.forEach(s => {
    const cfg = getGradingConfig(s.section);
    ensureStudentScores(s, cfg);
    s._gradeResult = calculateStudentGrade(s, cfg, s.section);
  });

  let sortedStudents = [...studentRoster];
  const isDefaultOrName = (!rosterSortState.col || rosterSortState.col === 'default' || rosterSortState.col === 'name');
  if (isDefaultOrName) {
    const isDesc = (rosterSortState.col === 'name' && rosterSortState.direction === 'desc');
    sortedStudents.sort((a, b) => {
      const cmp = (a.last || '').localeCompare(b.last || '', undefined, { sensitivity: 'base' });
      if (cmp !== 0) return isDesc ? -cmp : cmp;
      const firstCmp = (a.first || '').localeCompare(b.first || '', undefined, { sensitivity: 'base' });
      if (firstCmp !== 0) return isDesc ? -firstCmp : firstCmp;
      const idCmp = (a.id || '').localeCompare(b.id || '', undefined, { numeric: true });
      return isDesc ? -idCmp : idCmp;
    });
  } else if (rosterSortState.col === 'date') {
    sortedStudents.sort((a, b) => {
      const dA = a.dateAdded || '2026-08-10';
      const dB = b.dateAdded || '2026-08-10';
      const cmp = dA.localeCompare(dB);
      if (cmp !== 0) return rosterSortState.direction === 'asc' ? cmp : -cmp;
      const nameCmp = (a.last || '').localeCompare(b.last || '', undefined, { sensitivity: 'base' });
      return rosterSortState.direction === 'asc' ? nameCmp : -nameCmp;
    });
  } else if (rosterSortState.col === 'id') {
    sortedStudents.sort((a, b) => {
      const cmp = (a.id || '').localeCompare(b.id || '', undefined, { numeric: true });
      return rosterSortState.direction === 'asc' ? cmp : -cmp;
    });
  } else if (rosterSortState.col === 'grade') {
    sortedStudents.sort((a, b) => {
      const totalA = a._gradeResult ? a._gradeResult.total : 0;
      const totalB = b._gradeResult ? b._gradeResult.total : 0;
      return rosterSortState.direction === 'asc' ? (totalA - totalB) : (totalB - totalA);
    });
  }

  tbody.innerHTML = sortedStudents.map((s, idx) => {
    const res = s._gradeResult || { total: 0, msu: { grade: '—', class: 'bg-slate-100 text-slate-600', status: 'Pending' } };
    const gradeText = res.msu.grade;
    const gradeBadgeClass = res.msu.class || 'bg-slate-100 text-slate-700 border-slate-300';
    const isEven = (idx % 2 === 0);
    const rowClass = isEven
      ? 'roster-row-even bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100'
      : 'roster-row-odd bg-[#f1f5f9] dark:bg-[#1e293b] text-slate-800 dark:text-slate-100';

    return `
          <tr data-student-id="${escapeHtml(s.id)}" data-section="${escapeHtml(s.section)}" data-grade="${escapeHtml(gradeText)}" data-status="${escapeHtml(res.msu.status || '')}" data-email="${escapeHtml(s.email)}" class="${rowClass} hover:bg-blue-50/60 dark:hover:bg-[#24344d] transition border-b border-slate-200 dark:border-slate-700 group">
            <td class="py-2.5 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-400 font-semibold whitespace-nowrap">${escapeHtml(s.dateAdded || '2026-08-10')}</td>
            <td class="py-2.5 px-4 font-mono font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">${escapeHtml(s.id)}</td>
            <td class="py-2.5 px-4 font-bold text-slate-900 dark:text-slate-100">
              <button type="button" data-action="openStudentProfile" data-student-id="${escapeHtml(s.id)}" class="hover:text-blue-600 dark:hover:text-blue-400 hover:underline cursor-pointer transition text-left font-bold" title="Click to view Student 360° Profile">
                ${escapeHtml(s.last)}
              </button>
            </td>
            <td class="py-2.5 px-4 text-slate-700 dark:text-slate-200 font-medium">
              <button type="button" data-action="openStudentProfile" data-student-id="${escapeHtml(s.id)}" class="hover:text-blue-600 dark:hover:text-blue-400 hover:underline cursor-pointer transition text-left font-medium" title="Click to view Student 360° Profile">
                ${escapeHtml(s.first)}
              </button>
            </td>
            <td class="py-2.5 px-3 text-center whitespace-nowrap">
              <span class="grade-msu-cell inline-block px-2 py-0.5 rounded font-mono font-black text-xs border ${gradeBadgeClass}" title="Weighted Score: ${res.total.toFixed(2)}% • Status: ${escapeHtml(res.msu.status)}">
                ${escapeHtml(gradeText)}
              </span>
            </td>
            <td class="py-2.5 px-4 text-center whitespace-nowrap">
              <div class="flex items-center justify-center gap-2">
                <button type="button" data-action="openStudentProfile" data-student-id="${escapeHtml(s.id)}" class="text-indigo-600 hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-300 font-semibold text-xs hover:underline inline-flex items-center gap-1 cursor-pointer" title="Open Student 360° Profile & Notes">
                  <span>Profile</span>
                </button>
                <span class="text-slate-300 dark:text-slate-600">|</span>
                <button type="button" data-action="toggleStudentEmailMenu" data-email="${escapeHtml(s.email)}" data-section="${escapeHtml(s.section)}" data-first="${escapeHtml(s.first)}" data-last="${escapeHtml(s.last)}" class="roster-email-btn text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 font-semibold text-xs hover:underline inline-flex items-center gap-1 cursor-pointer" title="Email options: Copy or Send email">
                  <svg class="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                  <span>Email</span>
                  <svg class="w-2.5 h-2.5 text-blue-500/80 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clip-rule="evenodd"/></svg>
                </button>
                <span class="text-slate-300 dark:text-slate-600">|</span>
                <button type="button" data-action="removeStudent" data-id="${escapeHtml(s.id)}" data-section="${escapeHtml(s.section)}" class="text-rose-600 hover:text-rose-800 dark:text-rose-400 dark:hover:text-rose-300 font-semibold text-xs hover:underline cursor-pointer">
                  Remove
                </button>
              </div>
            </td>
          </tr>
        `;
  }).join('');

  filterStudentTable();
}

function filterStudentTable() {
  if (typeof renderGradebook === 'function') {
    renderGradebook();
  }
  const term = (document.getElementById('roster-search')?.value || '').toLowerCase().trim();
  const secFilter = document.getElementById('roster-section-filter')?.value || '';
  const gradeFilter = document.getElementById('roster-grade-filter')?.value || 'all';
  const statusFilter = document.getElementById('roster-status-filter')?.value || 'all';

  const rosterClassroomContainer = document.getElementById('roster-classroom-btn-container');
  if (rosterClassroomContainer) {
    if (secFilter) {
      const parts = secFilter.split(' - ');
      const code = parts[0];
      const sec = parts[1];
      const link = getClassroomLink(code, sec);
      if (link) {
        rosterClassroomContainer.innerHTML = `
              <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="p-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-bold flex items-center justify-center transition shrink-0 group shadow-2xs" title="Open Google Classroom for ${escapeHtml(secFilter)} in new tab (${escapeHtml(link)})">
                <svg class="w-4 h-4 text-emerald-700 group-hover:scale-110 transition" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3L1 9l4 2.18v6L12 21l7-3.82v-6l2-1.09V17h2V9L12 3zm6.82 6L12 12.72 5.18 9 12 5.28 18.82 9zM17 15.99l-5 2.73-5-2.73v-3.72L12 15l5-2.73v3.72z"/></svg>
              </a>
            `;
      } else {
        rosterClassroomContainer.innerHTML = `
              <button type="button" data-action="openClassroomModal" data-course="${escapeHtml(code)}" data-section="${escapeHtml(sec)}" class="p-1.5 bg-slate-50 hover:bg-emerald-50 text-slate-500 hover:text-emerald-700 border border-dashed border-slate-300 hover:border-emerald-300 rounded-lg text-xs flex items-center justify-center transition shrink-0 group" title="Link Google Classroom for ${escapeHtml(secFilter)}">
                <svg class="w-4 h-4 text-slate-500 group-hover:text-emerald-600 transition" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3L1 9l4 2.18v6L12 21l7-3.82v-6l2-1.09V17h2V9L12 3zm6.82 6L12 12.72 5.18 9 12 5.28 18.82 9zM17 15.99l-5 2.73-5-2.73v-3.72L12 15l5-2.73v3.72z"/></svg>
              </button>
            `;
      }
    } else {
      rosterClassroomContainer.innerHTML = '';
    }
  }

  const rows = document.querySelectorAll('#student-table-body tr');
  let visibleCount = 0;
  let totalForSection = 0;

  rows.forEach(r => {
    const text = r.textContent.toLowerCase();
    const rowEmail = (r.getAttribute('data-email') || '').toLowerCase();
    const matchesTerm = !term || text.includes(term) || rowEmail.includes(term);
    const rowSec = r.getAttribute('data-section') || '';
    const rowGrade = r.getAttribute('data-grade') || '';
    const rowStatus = (r.getAttribute('data-status') || '').toLowerCase();
    const matchesSec = secFilter ? (rowSec === secFilter || secFilter.endsWith(' - ' + rowSec) || (rowSec && secFilter.includes(rowSec))) : true;
    const matchesGrade = (gradeFilter === 'all') || (rowGrade === gradeFilter);
    const matchesStatus = (statusFilter === 'all') || (rowStatus === statusFilter.toLowerCase());

    if (matchesSec) totalForSection++;
    const isVisible = matchesTerm && matchesSec && matchesGrade && matchesStatus;
    r.style.display = isVisible ? '' : 'none';
    if (isVisible) {
      const isEven = (visibleCount % 2 === 0);
      r.classList.toggle('roster-row-even', isEven);
      r.classList.toggle('roster-row-odd', !isEven);
      visibleCount++;
    }
  });

  const countBadge = document.getElementById('roster-count-badge');
  if (countBadge) {
    if (gradeFilter !== 'all' || term) {
      countBadge.innerText = `Showing: ${visibleCount} of ${totalForSection} Students${gradeFilter !== 'all' ? ` (${gradeFilter})` : ''}`;
    } else {
      countBadge.innerText = `Section Count: ${totalForSection} Students`;
    }
  }

  const removeAllBtn = document.getElementById('roster-remove-all-btn');
  if (removeAllBtn) {
    removeAllBtn.disabled = (totalForSection === 0);
    if (totalForSection === 0) {
      removeAllBtn.classList.add('opacity-50', 'cursor-not-allowed');
    } else {
      removeAllBtn.classList.remove('opacity-50', 'cursor-not-allowed');
    }
  }

  const emailFilteredBtn = document.getElementById('roster-email-filtered-btn');
  if (emailFilteredBtn) {
    emailFilteredBtn.disabled = (visibleCount === 0);
    if (visibleCount === 0) {
      emailFilteredBtn.classList.add('opacity-50', 'cursor-not-allowed');
    } else {
      emailFilteredBtn.classList.remove('opacity-50', 'cursor-not-allowed');
    }
  }

  if (typeof updateRosterSidebar === 'function') {
    updateRosterSidebar();
  }
}

function removeStudent(studentId, section = null) {
  const confirmMsg = section
    ? `Remove student ID ${studentId} from section ${section}?`
    : `Remove student ID ${studentId} from the class roster and records?`;

  showConfirmation(
    "Remove Student?",
    confirmMsg,
    () => {
      if (section) {
        studentRoster = studentRoster.filter(s => !(s.id === studentId && s.section === section));
      } else {
        studentRoster = studentRoster.filter(s => s.id !== studentId);
      }
      Render.after('enrollment');
      showToast('Student ' + studentId + (section ? ' removed from ' + section + '.' : ' removed.'));
    }
  );
}

function removeAllStudentsFromSection() {
  const filterSelect = document.getElementById('gradebook-section-select') || document.getElementById('roster-section-filter');
  const sec = filterSelect ? filterSelect.value : '';
  if (!sec) {
    showToast("Please select a section first.", "⚠️");
    return;
  }

  const scopeInfo = (typeof getGradebookScopeInfo === 'function') ? getGradebookScopeInfo(sec) : { isSubject: false, label: sec };
  const matchesTarget = (s) => (typeof matchesGradebookScope === 'function' && scopeInfo.isSubject)
    ? matchesGradebookScope(s.section, sec)
    : (s.section === sec || sec.endsWith(' - ' + s.section) || (s.section && sec.includes(s.section)));

  const count = studentRoster.filter(matchesTarget).length;
  if (count === 0) {
    showToast(`No enrolled students in ${scopeInfo.label || sec} to remove.`, "ℹ️");
    return;
  }

  showConfirmation(
    `Remove All Students in ${scopeInfo.label || sec}?`,
    `Are you sure you want to remove all ${count} enrolled student(s) from ${scopeInfo.label || sec}? This action cannot be undone.`,
    () => {
      studentRoster = studentRoster.filter(s => !matchesTarget(s));
      Render.after('enrollment');
      showToast(`Removed all ${count} student(s) from ${scopeInfo.label || sec}.`);
    }
  );
}

function openBulkImportModal() {
  const secSelect = document.getElementById('bulk-target-section');
  const allSections = [];
  courseData.subjects.forEach(sub => {
    sub.sections.forEach(sec => allSections.push(sub.code + ' - ' + sec));
  });

  const rawSelected = document.getElementById('gradebook-section-select')?.value || document.getElementById('roster-section-filter')?.value;
  const scopeInfo = (typeof getGradebookScopeInfo === 'function' && rawSelected) ? getGradebookScopeInfo(rawSelected) : null;
  const currentSelectedSection = (scopeInfo && scopeInfo.isSubject) ? (scopeInfo.sections[0] || '') : rawSelected;

  secSelect.innerHTML = allSections.map(s => `
        <option value="${s}" ${s === currentSelectedSection ? 'selected' : ''}>${escapeHtml(s)}</option>
      `).join('');

  if (currentSelectedSection && allSections.includes(currentSelectedSection)) {
    secSelect.value = currentSelectedSection;
  } else if (allSections.length > 0) {
    secSelect.value = allSections[0];
  }

  document.getElementById('bulk-paste-area').value = '';
  document.getElementById('bulk-preview-summary').innerText = 'Ready to parse clipboard data.';
  parsedBulkStudents = [];
  document.getElementById('bulk-import-modal').classList.remove('hidden');
}

function closeBulkImportModal() {
  document.getElementById('bulk-import-modal').classList.add('hidden');
}

function previewBulkData() {
  const text = document.getElementById('bulk-paste-area').value.trim();
  const summary = document.getElementById('bulk-preview-summary');
  parsedBulkStudents = [];

  if (!text) {
    summary.innerText = "Ready to parse clipboard data.";
    return;
  }

  const lines = text.split('\n');
  lines.forEach(line => {
    const parts = line.includes('\t') ? line.split('\t') : line.split(',');
    if (parts.length >= 3) {
      const id = parts[0].trim();
      const last = parts[1].trim();
      const first = parts[2].trim();
      const email = parts[3] ? parts[3].trim() : (first.toLowerCase() + '.' + last.toLowerCase() + '@university.edu');

      if (id && last) {
        parsedBulkStudents.push({ id, last, first, email });
      }
    }
  });

  summary.innerHTML = 'Found <strong class="text-emerald-700">' + parsedBulkStudents.length + '</strong> valid student entries ready to enroll.';
}

function commitBulkImport() {
  const targetSec = document.getElementById('bulk-target-section').value;
  if (parsedBulkStudents.length === 0) {
    showToast("No valid student rows found.", "⚠️");
    return;
  }

  const targetCourse = targetSec.includes(' - ') ? targetSec.split(' - ')[0].trim() : targetSec.trim();
  const seenInBatch = new Set();
  const skippedDuplicates = [];
  let enrolledCount = 0;

  parsedBulkStudents.forEach(st => {
    if (!st || !st.id) return;
    if (seenInBatch.has(st.id)) {
      skippedDuplicates.push({ id: st.id, reason: 'Duplicate in pasted rows' });
      return;
    }
    seenInBatch.add(st.id);

    const existingInCourse = (studentRoster || []).find(s => {
      if (s.id !== st.id) return false;
      const sCourse = (s.section || '').includes(' - ') ? (s.section || '').split(' - ')[0].trim() : (s.section || '').trim();
      return sCourse === targetCourse;
    });

    if (existingInCourse) {
      skippedDuplicates.push({ id: st.id, section: existingInCourse.section });
      return;
    }

    studentRoster.push({
      id: st.id,
      last: st.last,
      first: st.first,
      email: st.email,
      section: targetSec,
      dateAdded: new Date().toISOString().slice(0, 10),
      qz: 85,
      lab: 85,
      p1: 85,
      p2: 85,
      fin: 85
    });
    enrolledCount++;
  });

  if (enrolledCount === 0 && skippedDuplicates.length > 0) {
    showToast(`No students enrolled: ${skippedDuplicates.length} student(s) already enrolled in ${targetCourse}.`, "⚠️");
    return;
  }

  sortStudentRosterByName();
  rosterSortState = { col: 'name', direction: 'asc' };
  if (typeof gradebookSortState !== 'undefined') {
    gradebookSortState = { col: 'name', direction: 'asc' };
  }
  saveAppState();
  closeBulkImportModal();
  const filterSelect = document.getElementById('gradebook-section-select') || document.getElementById('roster-section-filter');
  if (filterSelect) {
    filterSelect.value = targetSec;
  }
  Render.views('enrollment');
  if (skippedDuplicates.length > 0) {
    showToast(`Enrolled ${enrolledCount} students into ${targetSec}. Skipped ${skippedDuplicates.length} duplicate(s) already in ${targetCourse}.`, "ℹ️");
  } else {
    showToast(`Enrolled ${enrolledCount} students into ${targetSec}!`);
  }
}

function openAddSingleStudentModal() {
  const secSelect = document.getElementById('stud-section');
  const allSections = [];
  courseData.subjects.forEach(sub => {
    sub.sections.forEach(sec => allSections.push(sub.code + ' - ' + sec));
  });

  const rawSelected = document.getElementById('gradebook-section-select')?.value || document.getElementById('roster-section-filter')?.value;
  const scopeInfo = (typeof getGradebookScopeInfo === 'function' && rawSelected) ? getGradebookScopeInfo(rawSelected) : null;
  const currentSelectedSection = (scopeInfo && scopeInfo.isSubject) ? (scopeInfo.sections[0] || '') : rawSelected;

  secSelect.innerHTML = allSections.map(s => `
        <option value="${s}" ${s === currentSelectedSection ? 'selected' : ''}>${escapeHtml(s)}</option>
      `).join('');

  if (currentSelectedSection && allSections.includes(currentSelectedSection)) {
    secSelect.value = currentSelectedSection;
  } else if (allSections.length > 0) {
    secSelect.value = allSections[0];
  }

  document.getElementById('stud-id').value = '';
  document.getElementById('stud-last').value = '';
  document.getElementById('stud-first').value = '';
  document.getElementById('stud-email').value = '';

  document.getElementById('single-student-modal').classList.remove('hidden');
}

function closeSingleStudentModal() {
  document.getElementById('single-student-modal').classList.add('hidden');
}

function saveSingleStudent() {
  const id = document.getElementById('stud-id').value.trim();
  const last = document.getElementById('stud-last').value.trim();
  const first = document.getElementById('stud-first').value.trim();
  const email = document.getElementById('stud-email').value.trim();
  const section = document.getElementById('stud-section').value;

  if (!id || !last || !first || !section) {
    showToast("ID, Last Name, First Name, and Section are required.", "⚠️");
    return;
  }

  // Cross-section duplicate enrollment validation
  const targetCourse = section.includes(' - ') ? section.split(' - ')[0].trim() : section.trim();
  const existingInCourse = (studentRoster || []).find(s => {
    if (s.id !== id) return false;
    const sCourse = (s.section || '').includes(' - ') ? (s.section || '').split(' - ')[0].trim() : (s.section || '').trim();
    return sCourse === targetCourse;
  });

  if (existingInCourse) {
    if (existingInCourse.section === section) {
      showToast(`Student ID ${id} is already enrolled in ${section}.`, "⚠️");
    } else {
      showToast(`Student ID ${id} is already enrolled in ${existingInCourse.section} of ${targetCourse}. Each student can only be enrolled in one section per course.`, "⚠️");
    }
    return;
  }

  studentRoster.push({
    id,
    last,
    first,
    email: email || (first.toLowerCase() + '.' + last.toLowerCase() + '@university.edu'),
    section,
    dateAdded: new Date().toISOString().slice(0, 10),
    qz: 85,
    lab: 85,
    p1: 85,
    p2: 85,
    fin: 85
  });

  sortStudentRosterByName();
  rosterSortState = { col: 'name', direction: 'asc' };
  if (typeof gradebookSortState !== 'undefined') {
    gradebookSortState = { col: 'name', direction: 'asc' };
  }
  saveAppState();
  closeSingleStudentModal();
  const filterSelect = document.getElementById('gradebook-section-select') || document.getElementById('roster-section-filter');
  if (filterSelect && section) {
    filterSelect.value = section;
  }
  Render.views('enrollment');
  showToast('Student ' + first + ' ' + last + ' added.');
}

function sortStudentRosterByName() {
  if (!Array.isArray(studentRoster)) return;
  studentRoster.sort((a, b) => {
    const cmp = (a.last || '').localeCompare(b.last || '', undefined, { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    const firstCmp = (a.first || '').localeCompare(b.first || '', undefined, { sensitivity: 'base' });
    if (firstCmp !== 0) return firstCmp;
    return (a.id || '').localeCompare(b.id || '', undefined, { numeric: true });
  });
}

if (typeof window !== 'undefined') {
  window.sortStudentRosterByName = sortStudentRosterByName;
}

