/* ===========================================================================
 * GLOBAL COMMAND PALETTE (Ctrl + K / Cmd + K)
 * ---------------------------------------------------------------------------
 * Keyboard-first command palette and omnibox providing instant universal
 * search across students, courses, sections, calendar milestones, tabs,
 * and academic workflows from anywhere in the portal.
 * ======================================================================== */

let commandPaletteSelectedIndex = 0;
let commandPaletteCurrentResults = [];

function openCommandPalette() {
  const modal = document.getElementById('command-palette-modal');
  const input = document.getElementById('command-palette-input');
  if (!modal) return;

  commandPaletteSelectedIndex = 0;
  if (input) input.value = '';
  modal.classList.remove('hidden');

  renderCommandPaletteResults('');
  setTimeout(() => {
    if (input) input.focus();
  }, 50);
}

function closeCommandPalette() {
  const modal = document.getElementById('command-palette-modal');
  if (modal) modal.classList.add('hidden');
}

function onCommandPaletteInputChange(e) {
  const query = (e.target ? e.target.value : '').trim();
  commandPaletteSelectedIndex = 0;
  renderCommandPaletteResults(query);
}

function renderCommandPaletteResults(query = '') {
  const container = document.getElementById('command-palette-results');
  if (!container) return;

  const q = query.toLowerCase();
  const results = [];

  // 1. Navigation Targets
  const navItems = [
    { type: 'nav', icon: '🏛️', title: 'Dashboard', desc: 'Faculty Command Center & active flight board', action: () => switchTab('dashboard') },
    { type: 'nav', icon: '📅', title: 'Lesson Planner', desc: 'Semester syllabus schedule, monthly calendar & matrix', action: () => switchTab('planner') },
    { type: 'nav', icon: '⏰', title: 'Weekly Timetable', desc: 'Classroom schedules, load distribution & room conflicts', action: () => switchTab('timetable') },
    { type: 'nav', icon: '📆', title: 'Academic Calendar', desc: 'University holidays, exam schedules & lost instructional days', action: () => switchTab('calendar') },
    { type: 'nav', icon: '📊', title: 'Class Record & Gradebook', desc: 'Weighted grading, institutional scales & assessment matrix', action: () => switchTab('gradebook') }
  ];
  navItems.forEach(item => {
    if (!q || item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)) {
      results.push(item);
    }
  });

  // 2. Quick Actions
  const actionItems = [
    { type: 'action', icon: '📚', title: 'Auto-Distribute Syllabus Topics', desc: 'Batch populate course meetings from syllabus outline', action: () => openSyllabusDistributorModal() },
    { type: 'action', icon: '💾', title: 'Download Portal JSON Backup', desc: 'Safeguard all grades, rosters, and syllabus matrices', action: () => { if (typeof triggerBackupFromDashboard === 'function') triggerBackupFromDashboard(); } },
    { type: 'action', icon: '🎨', title: 'Visual Themes & Color Palettes', desc: 'Personalize header gradients and workspace canvases', action: () => openThemeModal() },
    { type: 'action', icon: '⚙️', title: 'Portal & Semester Settings', desc: 'Configure university title, academic year, and dates', action: () => openTermSettingsModal() },
    { type: 'action', icon: '📖', title: 'Manage Subjects & Sections', desc: 'Add or configure courses, sections, and classroom venues', action: () => openManageCoursesModal() },
    { type: 'action', icon: '🏖️', title: 'Declare No Class / Suspension', desc: 'Mark school suspensions and shift subsequent lessons', action: () => openDeclareNoClassModal() },
    { type: 'action', icon: '📦', title: 'Data Export & Import Hub', desc: 'Google Classroom, ZipGrade, RFC 4180 CSV import/export', action: () => openExportImportModal() },
    { type: 'action', icon: '❓', title: 'User Guide & Documentation', desc: 'Walkthrough and keyboard shortcuts reference', action: () => openUserGuideModal() }
  ];
  actionItems.forEach(item => {
    if (!q || item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)) {
      results.push(item);
    }
  });

  // 3. Course Sections
  const subjects = (courseData && Array.isArray(courseData.subjects)) ? courseData.subjects : [];
  subjects.forEach(sub => {
    const sections = Array.isArray(sub.sections) ? sub.sections : [];
    sections.forEach(sec => {
      const label = `${sub.code} - ${sec}`;
      const desc = `${sub.title || 'Course'} • Section ${sec}`;
      if (!q || label.toLowerCase().includes(q) || (sub.title && sub.title.toLowerCase().includes(q))) {
        results.push({
          type: 'course',
          icon: '🏷️',
          title: label,
          desc,
          action: () => {
            switchTab('gradebook');
            const secSelect = document.getElementById('gradebook-section-select');
            if (secSelect) {
              secSelect.value = label;
              if (typeof renderGradebook === 'function') renderGradebook();
            }
          }
        });
      }
    });
  });

  // 4. Students
  const roster = Array.isArray(studentRoster) ? studentRoster : [];
  let studentMatches = 0;
  for (const s of roster) {
    if (studentMatches >= 15) break; // limit to 15 top student matches
    const nameStr = `${s.first || ''} ${s.last || ''} ${s.last || ''}, ${s.first || ''}`.toLowerCase();
    const idStr = (s.id || '').toLowerCase();
    const secStr = (s.section || '').toLowerCase();
    const emailStr = (s.email || '').toLowerCase();

    if (!q || nameStr.includes(q) || idStr.includes(q) || secStr.includes(q) || emailStr.includes(q)) {
      studentMatches++;
      results.push({
        type: 'student',
        icon: '👤',
        title: `${s.last}, ${s.first}`,
        desc: `ID: ${s.id} • Section: ${s.section || 'N/A'} • ${s.email || ''}`,
        action: () => {
          if (typeof openStudentProfile === 'function') {
            openStudentProfile(s.id);
          }
        }
      });
    }
  }

  // 5. Calendar Events
  if (Array.isArray(msuCalendarEvents)) {
    let calMatches = 0;
    for (let i = 0; i < msuCalendarEvents.length; i++) {
      if (calMatches >= 8) break;
      const ev = msuCalendarEvents[i];
      const title = (ev.activity || ev.title || '').trim();
      const dateKey = ev.dateKey || '';
      if (q && (title.toLowerCase().includes(q) || dateKey.toLowerCase().includes(q))) {
        calMatches++;
        results.push({
          type: 'calendar',
          icon: ev.isNoClass ? '🏖️' : '📝',
          title,
          desc: `${dateKey} • ${ev.type || 'Event'}`,
          action: () => {
            switchTab('calendar');
            if (typeof jumpToCalendarEvent === 'function') {
              jumpToCalendarEvent(i);
            }
          }
        });
      }
    }
  }

  commandPaletteCurrentResults = results;
  if (commandPaletteSelectedIndex >= results.length) {
    commandPaletteSelectedIndex = Math.max(0, results.length - 1);
  }

  if (results.length === 0) {
    container.innerHTML = `
      <div class="text-center py-10 px-4 text-xs text-slate-400 italic">
        No matching actions, students, courses, or events found for "${escapeHtml(query)}".
      </div>
    `;
    return;
  }

  // Group and render results
  container.innerHTML = results.map((item, idx) => {
    const isSelected = (idx === commandPaletteSelectedIndex);
    const selectedClass = isSelected
      ? 'bg-indigo-50 dark:bg-indigo-950/70 border-indigo-300 dark:border-indigo-700 text-indigo-950 dark:text-indigo-100 ring-1 ring-indigo-400'
      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/80';

    let typeBadge = '';
    if (item.type === 'student') typeBadge = '<span class="text-[9.5px] font-extrabold px-1.5 py-0.2 rounded bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300">STUDENT</span>';
    else if (item.type === 'course') typeBadge = '<span class="text-[9.5px] font-extrabold px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">SECTION</span>';
    else if (item.type === 'action') typeBadge = '<span class="text-[9.5px] font-extrabold px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">ACTION</span>';
    else if (item.type === 'calendar') typeBadge = '<span class="text-[9.5px] font-extrabold px-1.5 py-0.2 rounded bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300">CALENDAR</span>';
    else if (item.type === 'nav') typeBadge = '<span class="text-[9.5px] font-extrabold px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">NAV</span>';

    return `
      <div data-action="executeCommandPaletteResult" data-index="${idx}" class="p-2.5 rounded-xl border transition flex items-center justify-between gap-3 cursor-pointer ${selectedClass}">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="text-base shrink-0">${item.icon}</span>
          <div class="min-w-0">
            <div class="font-bold text-xs flex items-center gap-2 truncate">
              <span class="truncate">${escapeHtml(item.title)}</span>
              ${typeBadge}
            </div>
            <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              ${escapeHtml(item.desc)}
            </div>
          </div>
        </div>
        <div class="text-[10px] text-slate-400 font-mono shrink-0">
          ${isSelected ? '↵ Select' : ''}
        </div>
      </div>
    `;
  }).join('');

  // Scroll active item into view
  const activeEl = container.children[commandPaletteSelectedIndex];
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block: 'nearest' });
  }
}

function executeCommandPaletteResult(e, target, data) {
  const idx = (data && data.index !== undefined) ? parseInt(data.index, 10) : commandPaletteSelectedIndex;
  if (commandPaletteCurrentResults[idx] && typeof commandPaletteCurrentResults[idx].action === 'function') {
    closeCommandPalette();
    commandPaletteCurrentResults[idx].action();
  }
}

// Global Keyboard Listener for Ctrl + K / Cmd + K
window.addEventListener('keydown', (e) => {
  if (document.documentElement.getAttribute('data-faculty-locked') === 'true') return;
  const isCmdOrCtrl = e.ctrlKey || e.metaKey;
  if (isCmdOrCtrl && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const modal = document.getElementById('command-palette-modal');
    if (modal && !modal.classList.contains('hidden')) {
      closeCommandPalette();
    } else {
      openCommandPalette();
    }
    return;
  }

  // Handle Palette Navigation when open
  const modal = document.getElementById('command-palette-modal');
  if (modal && !modal.classList.contains('hidden')) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (commandPaletteSelectedIndex < commandPaletteCurrentResults.length - 1) {
        commandPaletteSelectedIndex++;
        const input = document.getElementById('command-palette-input');
        renderCommandPaletteResults(input ? input.value : '');
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (commandPaletteSelectedIndex > 0) {
        commandPaletteSelectedIndex--;
        const input = document.getElementById('command-palette-input');
        renderCommandPaletteResults(input ? input.value : '');
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeCommandPaletteResult(null, null, { index: commandPaletteSelectedIndex });
    }
  }
});

// Global exposures
if (typeof window !== 'undefined') {
  window.openCommandPalette = openCommandPalette;
  window.closeCommandPalette = closeCommandPalette;
  window.onCommandPaletteInputChange = onCommandPaletteInputChange;
  window.executeCommandPaletteResult = executeCommandPaletteResult;
}
