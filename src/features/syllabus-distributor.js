/* ===========================================================================
 * SYLLABUS DISTRIBUTOR & BACKLOG MANAGER
 * ---------------------------------------------------------------------------
 * Distributes syllabus lecture outlines and backlog learning outcomes
 * in bulk across scheduled semester meetings, automatically honoring
 * weekly timetable hours and skipping holidays and declared suspensions.
 * ======================================================================== */

let currentSyllabusDistributorTab = 'distribute'; // 'distribute' | 'backlog'

function openSyllabusDistributorModal() {
  const modal = document.getElementById('syllabus-distributor-modal');
  if (!modal) return;

  currentSyllabusDistributorTab = 'distribute';
  populateSyllabusCourseSelect();
  onSyllabusCourseSelectChange();
  renderSyllabusDistributorContent();
  modal.classList.remove('hidden');
}

function closeSyllabusDistributorModal() {
  const modal = document.getElementById('syllabus-distributor-modal');
  if (modal) modal.classList.add('hidden');
}

function switchSyllabusDistributorTab(e, target, data) {
  const tab = (typeof e === 'string') ? e : (data ? data.tab : 'distribute');
  currentSyllabusDistributorTab = tab;
  renderSyllabusDistributorContent();
}

function populateSyllabusCourseSelect() {
  const select = document.getElementById('syllabus-dist-course-select');
  if (!select) return;

  const subjects = (courseData && Array.isArray(courseData.subjects)) ? courseData.subjects : [];
  let html = '';

  subjects.forEach(sub => {
    const sections = Array.isArray(sub.sections) ? sub.sections : [];
    sections.forEach(sec => {
      const val = `${sub.code}__${sec}`;
      html += `<option value="${escapeHtml(val)}">${escapeHtml(sub.code)} - Section ${escapeHtml(sec)} (${escapeHtml(sub.title || 'Course')})</option>`;
    });
  });

  if (!html) {
    html = '<option value="">No course sections found</option>';
  }
  select.innerHTML = html;
}

function onSyllabusCourseSelectChange() {
  const select = document.getElementById('syllabus-dist-course-select');
  const dateSelect = document.getElementById('syllabus-dist-start-date');
  if (!select || !dateSelect) return;

  const val = select.value;
  if (!val) {
    dateSelect.innerHTML = '<option value="">Select course first</option>';
    return;
  }

  const [subject, section] = val.split('__');
  const validDates = (typeof getScheduledDatesForSection === 'function')
    ? getScheduledDatesForSection(subject, section)
    : [];

  let dateHtml = '';
  validDates.forEach((d, idx) => {
    const fullDay = FULL_DAY_NAMES[d.dayOfWeek] || d.dayOfWeek;
    dateHtml += `<option value="${escapeHtml(d.dateKey)}">Mtg #${idx + 1}: ${escapeHtml(d.dateKey)} (${escapeHtml(fullDay)})</option>`;
  });

  if (!dateHtml) {
    dateHtml = '<option value="">No scheduled meetings found in semester</option>';
  }
  dateSelect.innerHTML = dateHtml;
}

function renderSyllabusDistributorContent() {
  const distPanel = document.getElementById('syllabus-panel-distribute');
  const backlogPanel = document.getElementById('syllabus-panel-backlog');
  const tabDistBtn = document.getElementById('syllabus-tab-btn-distribute');
  const tabBacklogBtn = document.getElementById('syllabus-tab-btn-backlog');
  const backlogCountEl = document.getElementById('syllabus-backlog-count-badge');

  const backlog = Array.isArray(syllabusBacklog) ? syllabusBacklog : [];
  if (backlogCountEl) backlogCountEl.innerText = backlog.length;

  if (currentSyllabusDistributorTab === 'distribute') {
    if (distPanel) distPanel.classList.remove('hidden');
    if (backlogPanel) backlogPanel.classList.add('hidden');
    if (tabDistBtn) tabDistBtn.className = 'flex-1 py-1.5 text-xs font-bold rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs transition text-center cursor-pointer';
    if (tabBacklogBtn) tabBacklogBtn.className = 'flex-1 py-1.5 text-xs font-bold rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 transition text-center cursor-pointer';
  } else {
    if (distPanel) distPanel.classList.add('hidden');
    if (backlogPanel) backlogPanel.classList.remove('hidden');
    if (tabDistBtn) tabDistBtn.className = 'flex-1 py-1.5 text-xs font-bold rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 transition text-center cursor-pointer';
    if (tabBacklogBtn) tabBacklogBtn.className = 'flex-1 py-1.5 text-xs font-bold rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xs transition text-center cursor-pointer';
    renderBacklogItemsList();
  }
}

function renderBacklogItemsList() {
  const container = document.getElementById('syllabus-backlog-items-list');
  if (!container) return;

  const backlog = Array.isArray(syllabusBacklog) ? syllabusBacklog : [];
  if (backlog.length === 0) {
    container.innerHTML = `
      <div class="text-center py-8 border border-dashed border-slate-300 dark:border-slate-800 rounded-xl text-xs text-slate-400 italic">
        Syllabus backlog is empty. Any lessons displaced by calendar suspensions will appear here.
      </div>
    `;
    return;
  }

  container.innerHTML = backlog.map((item, idx) => {
    const entry = item.entry || {};
    const topic = entry.topic || 'Untitled Lesson';
    const type = entry.type || 'Lecture';
    const origSub = item.subject || 'Course';
    const origSec = item.section || '';

    return `
      <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 shadow-2xs space-y-1.5 text-xs">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-2 py-0.5 rounded font-black text-[10px] bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">
              ${escapeHtml(origSub)} (${escapeHtml(origSec)})
            </span>
            <span class="px-2 py-0.5 rounded font-bold text-[10px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              ${escapeHtml(type)}
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <button type="button" data-action="distributeSingleBacklogItem" data-index="${idx}" class="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950 dark:hover:bg-emerald-900 text-emerald-800 dark:text-emerald-200 font-bold text-[11px] rounded-lg border border-emerald-200 dark:border-emerald-800 transition cursor-pointer" title="Auto-place this topic in the next empty meeting">
              Insert Next ➔
            </button>
            <button type="button" data-action="removeBacklogItem" data-index="${idx}" class="text-slate-400 hover:text-rose-600 transition p-1 cursor-pointer" title="Remove from backlog">
              ✕
            </button>
          </div>
        </div>
        <div class="font-bold text-slate-900 dark:text-slate-100">
          ${escapeHtml(topic)}
        </div>
        ${entry.notes ? `<div class="text-[11px] text-slate-500 italic">${escapeHtml(entry.notes)}</div>` : ''}
      </div>
    `;
  }).join('');
}

function distributeSingleBacklogItem(e, target, data) {
  const idx = parseInt(data.index, 10);
  const backlog = Array.isArray(syllabusBacklog) ? syllabusBacklog : [];
  if (isNaN(idx) || !backlog[idx]) return;

  const item = backlog[idx];
  const subject = item.subject;
  const section = item.section;
  const entry = item.entry;

  const scheduled = (typeof getScheduledDatesForSection === 'function')
    ? getScheduledDatesForSection(subject, section)
    : [];

  // Find first scheduled slot that is empty
  let targetSlot = null;
  for (const d of scheduled) {
    const k = `${d.dateKey}__${subject}__${section}`;
    if (!plannerEntries[k]) {
      targetSlot = d;
      break;
    }
  }

  if (!targetSlot) {
    showToast(`No empty scheduled meeting slots found for ${subject} (${section}).`, '⚠️');
    return;
  }

  if (typeof pushPlannerUndo === 'function') {
    pushPlannerUndo(`Insert Backlog: ${entry.topic || 'Lesson'}`);
  }

  const newKey = `${targetSlot.dateKey}__${subject}__${section}`;
  plannerEntries[newKey] = entry;
  backlog.splice(idx, 1);

  saveAppState();
  if (typeof Render !== 'undefined' && Render.views) Render.views('lesson');
  renderBacklogItemsList();
  showToast(`Placed "${entry.topic || 'Lesson'}" into ${targetSlot.dateKey}!`, '✓');
}

function removeBacklogItem(e, target, data) {
  const idx = parseInt(data.index, 10);
  const backlog = Array.isArray(syllabusBacklog) ? syllabusBacklog : [];
  if (isNaN(idx) || !backlog[idx]) return;

  backlog.splice(idx, 1);
  saveAppState();
  renderBacklogItemsList();
  showToast('Removed item from syllabus backlog.');
}

function clearSyllabusBacklog() {
  if (!confirm('Are you sure you want to clear all items from the syllabus backlog?')) return;
  syllabusBacklog = [];
  saveAppState();
  renderBacklogItemsList();
  showToast('Syllabus backlog cleared.');
}

function loadSampleSyllabusOutline() {
  const textarea = document.getElementById('syllabus-dist-topics-input');
  if (!textarea) return;

  const sample = [
    'Unit 1: Course Overview & Engineering Mechanics Fundamentals',
    'Unit 1: Equilibrium of Concurrent Force Systems',
    'Unit 1: Free Body Diagrams & Friction Analysis',
    'Unit 2: Axial Stress and Strain in Structural Components',
    'Quiz #1: Force Systems and Static Equilibrium',
    'Unit 2: Shear Stress and Bearing Stress Mechanics',
    'Unit 2: Thermal Stresses and Indeterminate Members',
    'Lab Exercise #1: Tensile Strength Testing in Universal Machine',
    'Unit 3: Torsion in Circular Shafts and Power Transmission',
    'Midterm Major Examination: Units 1 to 3',
    'Unit 4: Shear and Bending Moment Diagrams in Beams',
    'Unit 4: Stresses in Beams (Flexural and Horizontal Shear)',
    'Lab Exercise #2: Beam Deflection and Strain Gauge Calibration',
    'Unit 5: Beam Deflections via Double Integration Method',
    'Quiz #2: Beam Flexure and Transverse Loading',
    'Unit 6: Combined Stresses & Mohr\'s Circle Analysis',
    'Final Comprehensive Examination Checkpoint'
  ].join('\n');

  textarea.value = sample;
  showToast('Loaded sample engineering syllabus outline!');
}

function executeAutoDistributeSyllabus() {
  const courseSelect = document.getElementById('syllabus-dist-course-select');
  const dateSelect = document.getElementById('syllabus-dist-start-date');
  const textarea = document.getElementById('syllabus-dist-topics-input');
  const modeSelect = document.getElementById('syllabus-dist-mode');

  if (!courseSelect || !courseSelect.value) {
    showToast('Please select a course and section.', '⚠️');
    return;
  }
  if (!textarea || !textarea.value.trim()) {
    showToast('Please enter or paste syllabus topics.', '⚠️');
    return;
  }

  const [subject, section] = courseSelect.value.split('__');
  const rawText = textarea.value.trim();
  const topics = rawText.split('\n').map(t => t.trim()).filter(t => t.length > 0);

  if (topics.length === 0) {
    showToast('No valid lecture topics found in input.', '⚠️');
    return;
  }

  const scheduledDates = (typeof getScheduledDatesForSection === 'function')
    ? getScheduledDatesForSection(subject, section)
    : [];

  if (scheduledDates.length === 0) {
    showToast(`No scheduled meetings found on timetable for ${subject} (${section}).`, '⚠️');
    return;
  }

  const startDateKey = dateSelect ? dateSelect.value : scheduledDates[0].dateKey;
  let startIdx = scheduledDates.findIndex(d => d.dateKey === startDateKey);
  if (startIdx === -1) startIdx = 0;

  const mode = modeSelect ? modeSelect.value : 'empty_only'; // 'empty_only' | 'overwrite'

  if (typeof pushPlannerUndo === 'function') {
    pushPlannerUndo(`Auto-Distribute ${topics.length} Syllabus Topics`);
  }

  let assignedCount = 0;
  let currentMeetingIdx = startIdx;
  let topicIdx = 0;
  const surplusTopics = [];

  while (topicIdx < topics.length && currentMeetingIdx < scheduledDates.length) {
    const d = scheduledDates[currentMeetingIdx];
    const cellKey = `${d.dateKey}__${subject}__${section}`;
    const existing = plannerEntries[cellKey];

    if (mode === 'empty_only' && existing && existing.topic && existing.topic.trim()) {
      // Slot already has an activity, skip to next meeting
      currentMeetingIdx++;
      continue;
    }

    const topicStr = topics[topicIdx];
    let detectedType = 'Lecture';
    const lower = topicStr.toLowerCase();
    if (lower.includes('exam') || lower.includes('prelim') || lower.includes('midterm') || lower.includes('finals')) {
      detectedType = 'Exam';
    } else if (lower.includes('quiz') || lower.includes('evaluation')) {
      detectedType = 'Quiz';
    } else if (lower.includes('lab') || lower.includes('experiment') || lower.includes('hands-on')) {
      detectedType = 'Laboratory';
    } else if (lower.includes('seatwork') || lower.includes('recitation')) {
      detectedType = 'Seatwork';
    }

    plannerEntries[cellKey] = {
      topic: topicStr,
      activity: `${detectedType} session`,
      type: detectedType,
      status: 'Planned',
      notes: ''
    };

    assignedCount++;
    topicIdx++;
    currentMeetingIdx++;
  }

  // Any remaining topics beyond term capacity are pushed to syllabusBacklog
  if (topicIdx < topics.length) {
    if (!Array.isArray(syllabusBacklog)) syllabusBacklog = [];
    for (let i = topicIdx; i < topics.length; i++) {
      syllabusBacklog.push({
        subject,
        section,
        entry: {
          topic: topics[i],
          activity: 'Lecture',
          type: 'Lecture',
          status: 'Planned',
          notes: 'Queued from Syllabus Distributor'
        },
        displacedDate: 'End of Term'
      });
      surplusTopics.push(topics[i]);
    }
  }

  saveAppState();
  if (typeof Render !== 'undefined' && Render.views) Render.views('lesson');
  closeSyllabusDistributorModal();

  let msg = `Successfully distributed ${assignedCount} topics to ${subject} (${section})!`;
  if (surplusTopics.length > 0) {
    msg += ` (${surplusTopics.length} surplus topics saved to Backlog).`;
  }
  showToast(msg, '🎉');
}

// Global exposures
if (typeof window !== 'undefined') {
  window.openSyllabusDistributorModal = openSyllabusDistributorModal;
  window.closeSyllabusDistributorModal = closeSyllabusDistributorModal;
  window.switchSyllabusDistributorTab = switchSyllabusDistributorTab;
  window.onSyllabusCourseSelectChange = onSyllabusCourseSelectChange;
  window.distributeSingleBacklogItem = distributeSingleBacklogItem;
  window.removeBacklogItem = removeBacklogItem;
  window.clearSyllabusBacklog = clearSyllabusBacklog;
  window.loadSampleSyllabusOutline = loadSampleSyllabusOutline;
  window.executeAutoDistributeSyllabus = executeAutoDistributeSyllabus;
}
