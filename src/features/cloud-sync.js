/* ===========================================================================
 * INSTRUCTOR CLOUD SYNC & ROLLBACK SNAPSHOTS
 * ---------------------------------------------------------------------------
 * Offline-first automatic & manual cloud backup/sync for instructor workspace
 * data via Supabase Postgres + Row-Level Security (Google Workspace SSO).
 *
 * Features:
 *   - Persisted Google Workspace SSO (`@msugensan.edu.ph`, allowlisted faculty)
 *   - Debounced background auto-sync after local saves (3s debounce)
 *   - Automatic offline queue & flush when connection returns (`online` event)
 *   - Optimistic concurrency revision check with interactive Conflict Modal
 *   - Rolling 10-snapshot rollback history with pre-restore safety backup
 * ======================================================================== */

const CLOUD_SYNC_META_KEY = 'FACULTY_CLOUD_SYNC_META_V1';
const CLOUD_SYNC_DEBOUNCE_MS = 3000;
const CLOUD_SYNC_MAX_SNAPSHOTS = 10;

const _cloudSyncState = {
  initialized: false,
  user: null,
  isAllowlisted: false,
  status: 'offline', // 'offline' | 'idle' | 'checking' | 'syncing' | 'synced' | 'pending' | 'conflict' | 'error' | 'unapproved'
  lastError: '',
  cloudMeta: null,   // { revision, updated_at, semester_title, device_label, payload_hash }
  conflictCloud: null, // Full cloud row when conflict needs user resolution
  snapshots: [],     // Metadata list [{ id, semester_title, label, revision, subject_count, student_count, created_at }]
  snapshotsLoading: false,
  isBusy: false,
  debounceTimer: null,
  hasPendingLocalChanges: false,
  initialCheckDone: false
};

function getCloudDeviceLabel() {
  try {
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    let os = 'Desktop';
    if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS';
    else if (/Android/i.test(ua)) os = 'Android';
    else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
    else if (/Linux/i.test(ua)) os = 'Linux';

    let browser = 'Browser';
    if (/Edg\//i.test(ua)) browser = 'Edge';
    else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
    else if (/Firefox\//i.test(ua)) browser = 'Firefox';
    else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

    return `${os} • ${browser}`;
  } catch (_) {
    return 'Web Browser';
  }
}

function loadCloudSyncMeta() {
  try {
    const raw = localStorage.getItem(CLOUD_SYNC_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return Object.assign({
        userId: null,
        email: '',
        lastSyncedRevision: null,
        lastSyncedAt: null,
        lastSyncedHash: '',
        autoSyncEnabled: true
      }, parsed);
    }
  } catch (_) {}
  return {
    userId: null,
    email: '',
    lastSyncedRevision: null,
    lastSyncedAt: null,
    lastSyncedHash: '',
    autoSyncEnabled: true
  };
}

function saveCloudSyncMeta(patch) {
  const next = Object.assign(loadCloudSyncMeta(), patch || {});
  try {
    localStorage.setItem(CLOUD_SYNC_META_KEY, JSON.stringify(next));
  } catch (_) {}
  return next;
}

/**
 * Deterministic fast fingerprint (dual FNV-1a 32-bit hex) over workspace data,
 * excluding volatile timestamps so identical workspaces always produce the same hash.
 */
function computeWorkspaceFingerprint(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const clone = Object.assign({}, payload);
  delete clone.updatedAt;
  delete clone.exportedAt;
  const str = JSON.stringify(clone);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 255);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
}

function formatCloudRelativeTime(isoOrMs) {
  if (!isoOrMs) return 'Never';
  const ts = typeof isoOrMs === 'number' ? isoOrMs : new Date(isoOrMs).getTime();
  if (isNaN(ts) || ts <= 0) return 'Never';
  const diffMs = Date.now() - ts;
  if (diffMs < 45 * 1000) return 'Just now';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch (_) {
    return `${days} days ago`;
  }
}

function formatCloudExactTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit'
    });
  } catch (_) {
    return String(iso);
  }
}

function isCloudSyncActive() {
  return Boolean(_cloudSyncState.user && _cloudSyncState.isAllowlisted);
}

function updateSaveStatusIndicatorUI() {
  const indicator = document.getElementById('save-status-indicator');
  if (!indicator) return;

  if (!isCloudSyncActive()) {
    indicator.className = 'bg-emerald-950/40 hover:bg-emerald-950/60 text-emerald-300/90 border border-emerald-500/25 text-[10px] font-medium tracking-wide px-2.5 py-0.5 rounded-full flex items-center gap-1.5 shrink-0 transition-all shadow-2xs backdrop-blur-xs select-none cursor-pointer';
    indicator.title = 'Saved locally in browser. Click to enable Cloud Sync or download a backup.';
    indicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0 shadow-[0_0_6px_rgba(52,211,153,0.8)]"></span><span class="tracking-wide">Saved Offline</span>';
    return;
  }

  const meta = loadCloudSyncMeta();
  const baseCls = 'text-[10px] font-medium tracking-wide px-2.5 py-0.5 rounded-full flex items-center gap-1.5 shrink-0 transition-all shadow-2xs backdrop-blur-xs select-none cursor-pointer border ';

  switch (_cloudSyncState.status) {
    case 'checking':
    case 'syncing':
      indicator.className = baseCls + 'bg-sky-950/50 hover:bg-sky-950/70 text-sky-200 border-sky-400/35';
      indicator.title = 'Syncing instructor workspace with cloud...';
      indicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0 animate-pulse shadow-[0_0_6px_rgba(56,189,248,0.9)]"></span><span class="tracking-wide">Syncing Cloud...</span>';
      break;
    case 'synced':
      indicator.className = baseCls + 'bg-emerald-950/45 hover:bg-emerald-950/70 text-emerald-200 border-emerald-400/35';
      indicator.title = `Cloud synced (${meta.email}) • Rev #${meta.lastSyncedRevision || 1} • ${formatCloudRelativeTime(meta.lastSyncedAt)}. Click to manage Cloud Backup & Snapshots.`;
      indicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0 shadow-[0_0_6px_rgba(52,211,153,0.9)]"></span><span class="tracking-wide">Cloud Synced</span>';
      break;
    case 'pending':
      indicator.className = baseCls + 'bg-amber-950/50 hover:bg-amber-950/70 text-amber-200 border-amber-400/35';
      indicator.title = 'Saved locally. Waiting to sync to cloud (offline or queued). Click to sync now.';
      indicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0 animate-pulse shadow-[0_0_6px_rgba(251,191,36,0.9)]"></span><span class="tracking-wide">Pending Sync</span>';
      break;
    case 'conflict':
      indicator.className = baseCls + 'bg-rose-950/60 hover:bg-rose-950/80 text-rose-200 border-rose-400/50';
      indicator.title = 'Another device saved newer changes in the cloud. Click to resolve sync conflict.';
      indicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0 animate-pulse shadow-[0_0_6px_rgba(244,63,94,0.9)]"></span><span class="tracking-wide">Sync Conflict</span>';
      break;
    case 'error':
      indicator.className = baseCls + 'bg-rose-950/50 hover:bg-rose-950/70 text-rose-200 border-rose-400/40';
      indicator.title = `Cloud sync issue: ${_cloudSyncState.lastError || 'Unknown error'}. Local data is safe. Click to retry.`;
      indicator.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0"></span><span class="tracking-wide">Sync Error</span>';
      break;
    default:
      indicator.className = baseCls + 'bg-emerald-950/40 hover:bg-emerald-950/60 text-emerald-300/90 border-emerald-500/25';
      indicator.title = meta.autoSyncEnabled
        ? 'Cloud sync connected. Click to manage backups & snapshots.'
        : 'Signed in (Auto-sync paused). Click to manually save or restore from cloud.';
      indicator.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"></span><span class="tracking-wide">${meta.autoSyncEnabled ? 'Cloud Ready' : 'Cloud (Manual)'}</span>`;
      break;
  }
}

function hasPersistedFacultySession() {
  try {
    const key = (typeof FACULTY_AUTH_STORAGE_KEY === 'string')
      ? FACULTY_AUTH_STORAGE_KEY
      : 'sb-faculty-portal-auth-v1';
    const raw = localStorage.getItem(key);
    if (raw && raw.includes('access_token')) return true;
  } catch (_) {}
  try {
    const search = window.location.search || '';
    const hash = window.location.hash || '';
    if (/[?&]code=/.test(search) || /access_token=/.test(hash)) return true;
  } catch (_) {}
  return false;
}

async function initCloudSync() {
  if (_cloudSyncState.initialized) return;
  _cloudSyncState.initialized = true;

  if (typeof window === 'undefined' || !window.location || window.location.protocol === 'file:') {
    updateSaveStatusIndicatorUI();
    return;
  }

  window.addEventListener('online', () => {
    if (isCloudSyncActive() && _cloudSyncState.hasPendingLocalChanges && _cloudSyncState.status !== 'conflict') {
      pushWorkspaceToCloud({ silent: true });
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && _cloudSyncState.debounceTimer) {
      clearTimeout(_cloudSyncState.debounceTimer);
      _cloudSyncState.debounceTimer = null;
      if (isCloudSyncActive() && loadCloudSyncMeta().autoSyncEnabled && _cloudSyncState.status !== 'conflict') {
        pushWorkspaceToCloud({ silent: true });
      }
    }
  });

  // Stay 100% offline-first with zero network overhead until user has signed in
  if (!hasPersistedFacultySession()) {
    updateSaveStatusIndicatorUI();
    return;
  }

  if (typeof refreshPortalAuthAndStatus === 'function') {
    await refreshPortalAuthAndStatus();
  }
}

async function onCloudSyncAuthRefreshed(portalAuthState) {
  const prevUserId = _cloudSyncState.user ? _cloudSyncState.user.id : null;
  _cloudSyncState.user = portalAuthState && portalAuthState.user ? portalAuthState.user : null;
  _cloudSyncState.isAllowlisted = Boolean(portalAuthState && portalAuthState.isAllowlisted);

  if (!_cloudSyncState.user) {
    _cloudSyncState.status = 'offline';
    _cloudSyncState.cloudMeta = null;
    _cloudSyncState.conflictCloud = null;
    _cloudSyncState.snapshots = [];
    _cloudSyncState.initialCheckDone = false;
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    return;
  }

  if (!_cloudSyncState.isAllowlisted) {
    _cloudSyncState.status = 'unapproved';
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    return;
  }

  // If a different instructor signed in on this browser, reset per-user revision tracking
  const meta = loadCloudSyncMeta();
  if (meta.userId && meta.userId !== _cloudSyncState.user.id) {
    saveCloudSyncMeta({
      userId: _cloudSyncState.user.id,
      email: (_cloudSyncState.user.email || '').toLowerCase(),
      lastSyncedRevision: null,
      lastSyncedAt: null,
      lastSyncedHash: ''
    });
    _cloudSyncState.initialCheckDone = false;
  } else if (!meta.userId) {
    saveCloudSyncMeta({
      userId: _cloudSyncState.user.id,
      email: (_cloudSyncState.user.email || '').toLowerCase()
    });
  }

  if (!_cloudSyncState.initialCheckDone || prevUserId !== _cloudSyncState.user.id) {
    _cloudSyncState.initialCheckDone = true;
    await checkCloudSyncOnSignIn();
  } else {
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
  }
}

function onCloudSyncSignedOut() {
  clearTimeout(_cloudSyncState.debounceTimer);
  _cloudSyncState.debounceTimer = null;
  _cloudSyncState.user = null;
  _cloudSyncState.isAllowlisted = false;
  _cloudSyncState.status = 'offline';
  _cloudSyncState.cloudMeta = null;
  _cloudSyncState.conflictCloud = null;
  _cloudSyncState.snapshots = [];
  _cloudSyncState.initialCheckDone = false;
  _cloudSyncState.hasPendingLocalChanges = false;
  updateSaveStatusIndicatorUI();
  renderCloudBackupSection();
}

function onLocalStateSavedForCloud(payload) {
  if (!isCloudSyncActive()) return;
  const meta = loadCloudSyncMeta();
  _cloudSyncState.hasPendingLocalChanges = true;

  if (_cloudSyncState.status === 'conflict') {
    updateSaveStatusIndicatorUI();
    return;
  }

  if (!meta.autoSyncEnabled) {
    _cloudSyncState.status = 'pending';
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    return;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    _cloudSyncState.status = 'pending';
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    return;
  }

  _cloudSyncState.status = 'pending';
  updateSaveStatusIndicatorUI();

  clearTimeout(_cloudSyncState.debounceTimer);
  _cloudSyncState.debounceTimer = setTimeout(() => {
    _cloudSyncState.debounceTimer = null;
    pushWorkspaceToCloud({ silent: true });
  }, CLOUD_SYNC_DEBOUNCE_MS);
}

async function fetchCloudWorkspaceRow() {
  const sb = await getPortalSupabaseClient({ scope: 'faculty' });
  const { data, error } = await sb
    .from('faculty_workspaces')
    .select('faculty_user_id, faculty_email, semester_title, payload, payload_hash, revision, device_label, updated_at')
    .eq('faculty_user_id', _cloudSyncState.user.id)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function fetchCloudSnapshotsList() {
  if (!isCloudSyncActive()) return [];
  _cloudSyncState.snapshotsLoading = true;
  renderCloudBackupSection();
  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const { data, error } = await sb
      .from('faculty_workspace_snapshots')
      .select('id, semester_title, label, revision, subject_count, student_count, created_at')
      .eq('faculty_user_id', _cloudSyncState.user.id)
      .order('created_at', { ascending: false })
      .limit(CLOUD_SYNC_MAX_SNAPSHOTS + 5);
    if (error) throw error;
    _cloudSyncState.snapshots = data || [];
    return _cloudSyncState.snapshots;
  } catch (err) {
    console.warn('[CloudSync] Could not load snapshots:', err);
    return _cloudSyncState.snapshots;
  } finally {
    _cloudSyncState.snapshotsLoading = false;
    renderCloudBackupSection();
  }
}

async function pruneExcessSnapshots() {
  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const { data } = await sb
      .from('faculty_workspace_snapshots')
      .select('id')
      .eq('faculty_user_id', _cloudSyncState.user.id)
      .order('created_at', { ascending: false })
      .range(CLOUD_SYNC_MAX_SNAPSHOTS, CLOUD_SYNC_MAX_SNAPSHOTS + 50);

    const staleIds = (data || []).map(r => r.id).filter(Boolean);
    if (staleIds.length > 0) {
      await sb
        .from('faculty_workspace_snapshots')
        .delete()
        .in('id', staleIds);
    }
  } catch (err) {
    console.warn('[CloudSync] Snapshot prune skipped:', err);
  }
}

/**
 * Checks cloud workspace state upon sign-in or page reload:
 * - No cloud workspace yet -> auto-upload if autoSyncEnabled
 * - Hashes match -> mark synced
 * - Cloud newer & local clean (or untouched device) -> auto-pull seamlessly
 * - Cloud newer & local dirty -> open Conflict Resolution modal (never silently overwrite!)
 * - Cloud same revision & local dirty -> auto-push local changes
 */
async function checkCloudSyncOnSignIn() {
  if (!isCloudSyncActive()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    _cloudSyncState.status = 'pending';
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    return;
  }

  _cloudSyncState.status = 'checking';
  _cloudSyncState.lastError = '';
  updateSaveStatusIndicatorUI();
  renderCloudBackupSection();

  try {
    const cloudRow = await fetchCloudWorkspaceRow();
    const localPayload = buildAppStatePayload('updatedAt');
    const localHash = computeWorkspaceFingerprint(localPayload);
    const meta = loadCloudSyncMeta();

    if (!cloudRow) {
      _cloudSyncState.cloudMeta = null;
      if (meta.autoSyncEnabled) {
        await pushWorkspaceToCloud({ silent: true, createSnapshot: true, snapshotLabel: 'Initial Cloud Backup' });
      } else {
        _cloudSyncState.status = 'idle';
        updateSaveStatusIndicatorUI();
        renderCloudBackupSection();
      }
      await fetchCloudSnapshotsList();
      return;
    }

    _cloudSyncState.cloudMeta = {
      revision: cloudRow.revision,
      updated_at: cloudRow.updated_at,
      semester_title: cloudRow.semester_title,
      device_label: cloudRow.device_label,
      payload_hash: cloudRow.payload_hash
    };

    const cloudHash = cloudRow.payload_hash || computeWorkspaceFingerprint(cloudRow.payload);

    // Case 1: Local and cloud are byte-for-byte equivalent
    if (cloudHash && cloudHash === localHash) {
      saveCloudSyncMeta({
        userId: _cloudSyncState.user.id,
        email: (_cloudSyncState.user.email || '').toLowerCase(),
        lastSyncedRevision: cloudRow.revision,
        lastSyncedAt: cloudRow.updated_at,
        lastSyncedHash: cloudHash
      });
      _cloudSyncState.hasPendingLocalChanges = false;
      _cloudSyncState.conflictCloud = null;
      _cloudSyncState.status = 'synced';
      updateSaveStatusIndicatorUI();
      await fetchCloudSnapshotsList();
      return;
    }

    // Case 2: Cloud has a newer revision than what this browser last synced
    const hasLocalStorageData = Boolean(localStorage.getItem(STORAGE_KEY));
    const localWasModifiedSinceLastSync = Boolean(
      meta.lastSyncedHash && meta.lastSyncedHash !== localHash
    );
    const isFreshUnsyncedDevice = !meta.lastSyncedRevision;

    if (!meta.lastSyncedRevision || cloudRow.revision > meta.lastSyncedRevision) {
      // If this browser has never saved anything yet, or local hasn't diverged since last sync -> auto-pull!
      if (!hasLocalStorageData || (!isFreshUnsyncedDevice && !localWasModifiedSinceLastSync)) {
        const res = applyAppStatePayload(cloudRow.payload, { skipCloudSync: true });
        if (res.ok) {
          saveCloudSyncMeta({
            userId: _cloudSyncState.user.id,
            email: (_cloudSyncState.user.email || '').toLowerCase(),
            lastSyncedRevision: cloudRow.revision,
            lastSyncedAt: cloudRow.updated_at,
            lastSyncedHash: cloudHash
          });
          _cloudSyncState.hasPendingLocalChanges = false;
          _cloudSyncState.conflictCloud = null;
          _cloudSyncState.status = 'synced';
          updateSaveStatusIndicatorUI();
          showToast(`Workspace synced from cloud (Rev #${cloudRow.revision})`);
        }
      } else {
        // Both local and cloud have distinct data -> ask the instructor!
        _cloudSyncState.conflictCloud = cloudRow;
        _cloudSyncState.status = 'conflict';
        updateSaveStatusIndicatorUI();
        openCloudConflictModal();
      }
      await fetchCloudSnapshotsList();
      return;
    }

    // Case 3: Cloud is still at our lastSyncedRevision, so local has newer offline edits
    if (meta.autoSyncEnabled) {
      await pushWorkspaceToCloud({ silent: true });
    } else {
      _cloudSyncState.hasPendingLocalChanges = true;
      _cloudSyncState.status = 'pending';
      updateSaveStatusIndicatorUI();
    }
    await fetchCloudSnapshotsList();
  } catch (err) {
    console.error('[CloudSync] Sign-in check failed:', err);
    _cloudSyncState.status = 'error';
    _cloudSyncState.lastError = err.message || 'Could not reach cloud sync.';
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
  }
}

async function pushWorkspaceToCloud(options = {}) {
  if (!isCloudSyncActive()) {
    if (!options.silent) showToast('Sign in with your allowlisted @msugensan.edu.ph Google account first.', '⚠️');
    return { ok: false };
  }
  if (_cloudSyncState.isBusy && !options.force) return { ok: false };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    _cloudSyncState.status = 'pending';
    _cloudSyncState.hasPendingLocalChanges = true;
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    if (!options.silent) showToast('You appear to be offline. Changes are saved locally and will sync when back online.', '⚠️');
    return { ok: false };
  }

  clearTimeout(_cloudSyncState.debounceTimer);
  _cloudSyncState.debounceTimer = null;

  _cloudSyncState.isBusy = true;
  _cloudSyncState.status = 'syncing';
  _cloudSyncState.lastError = '';
  updateSaveStatusIndicatorUI();
  renderCloudBackupSection();

  try {
    const sb = await getPortalSupabaseClient({ scope: 'faculty' });
    const payload = buildAppStatePayload('updatedAt');
    const payloadHash = computeWorkspaceFingerprint(payload);
    const meta = loadCloudSyncMeta();
    const semTitle = (semesterConfig && semesterConfig.title) ? String(semesterConfig.title) : 'Current Semester';

    const { data, error } = await sb.rpc('save_faculty_workspace', {
      p_payload: payload,
      p_semester_title: semTitle,
      p_payload_hash: payloadHash,
      p_expected_revision: options.force ? null : meta.lastSyncedRevision,
      p_device_label: getCloudDeviceLabel(),
      p_force: Boolean(options.force),
      p_create_snapshot: Boolean(options.createSnapshot),
      p_snapshot_label: options.snapshotLabel || (options.createSnapshot ? 'Manual Backup' : 'Auto Snapshot')
    });

    if (error) throw error;

    if (data && data.status === 'conflict') {
      const cloudRow = await fetchCloudWorkspaceRow();
      _cloudSyncState.conflictCloud = cloudRow;
      _cloudSyncState.cloudMeta = cloudRow ? {
        revision: cloudRow.revision,
        updated_at: cloudRow.updated_at,
        semester_title: cloudRow.semester_title,
        device_label: cloudRow.device_label,
        payload_hash: cloudRow.payload_hash
      } : null;
      _cloudSyncState.status = 'conflict';
      updateSaveStatusIndicatorUI();
      renderCloudBackupSection();
      openCloudConflictModal();
      return { ok: false, conflict: true };
    }

    const rev = (data && data.revision) ? Number(data.revision) : (meta.lastSyncedRevision || 1);
    const updatedAt = (data && data.updated_at) ? data.updated_at : new Date().toISOString();

    saveCloudSyncMeta({
      userId: _cloudSyncState.user.id,
      email: (_cloudSyncState.user.email || '').toLowerCase(),
      lastSyncedRevision: rev,
      lastSyncedAt: updatedAt,
      lastSyncedHash: payloadHash
    });

    _cloudSyncState.cloudMeta = {
      revision: rev,
      updated_at: updatedAt,
      semester_title: semTitle,
      device_label: getCloudDeviceLabel(),
      payload_hash: payloadHash
    };
    _cloudSyncState.conflictCloud = null;
    _cloudSyncState.hasPendingLocalChanges = false;
    _cloudSyncState.status = 'synced';

    if (typeof recordBackupCompleted === 'function') {
      recordBackupCompleted();
    }

    if (data && data.snapshot_created) {
      await pruneExcessSnapshots();
      await fetchCloudSnapshotsList();
    }

    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();

    if (!options.silent) {
      if (options.createSnapshot) {
        showToast(`Cloud snapshot saved (Rev #${rev})!`);
      } else if (data && data.status === 'unchanged') {
        showToast(`Already up to date with cloud (Rev #${rev}).`);
      } else {
        showToast(`Workspace synced to cloud (Rev #${rev})!`);
      }
    }
    return { ok: true, revision: rev };
  } catch (err) {
    console.error('[CloudSync] Push failed:', err);
    _cloudSyncState.status = 'error';
    _cloudSyncState.lastError = err.message || 'Cloud sync failed.';
    _cloudSyncState.hasPendingLocalChanges = true;
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    if (!options.silent) {
      showToast('Cloud sync failed: ' + (err.message || 'Please try again.'), '⚠️');
    }
    return { ok: false, error: err };
  } finally {
    _cloudSyncState.isBusy = false;
  }
}

async function pullLatestFromCloud(options = {}) {
  if (!isCloudSyncActive()) return;

  const doPull = async () => {
    _cloudSyncState.isBusy = true;
    _cloudSyncState.status = 'syncing';
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
    try {
      const cloudRow = await fetchCloudWorkspaceRow();
      if (!cloudRow || !cloudRow.payload) {
        showToast('No cloud backup found for your account yet.', '⚠️');
        _cloudSyncState.status = 'idle';
        return;
      }
      const res = applyAppStatePayload(cloudRow.payload, { skipCloudSync: true });
      if (!res.ok) {
        showToast('Cloud backup payload is invalid: ' + res.error, '⚠️');
        _cloudSyncState.status = 'error';
        return;
      }
      const cloudHash = cloudRow.payload_hash || computeWorkspaceFingerprint(cloudRow.payload);
      saveCloudSyncMeta({
        userId: _cloudSyncState.user.id,
        email: (_cloudSyncState.user.email || '').toLowerCase(),
        lastSyncedRevision: cloudRow.revision,
        lastSyncedAt: cloudRow.updated_at,
        lastSyncedHash: cloudHash
      });
      _cloudSyncState.cloudMeta = {
        revision: cloudRow.revision,
        updated_at: cloudRow.updated_at,
        semester_title: cloudRow.semester_title,
        device_label: cloudRow.device_label,
        payload_hash: cloudHash
      };
      _cloudSyncState.conflictCloud = null;
      _cloudSyncState.hasPendingLocalChanges = false;
      _cloudSyncState.status = 'synced';
      closeCloudConflictModal();
      showToast(`Restored latest cloud workspace (Rev #${cloudRow.revision})!`);
    } catch (err) {
      console.error('[CloudSync] Pull failed:', err);
      _cloudSyncState.status = 'error';
      _cloudSyncState.lastError = err.message || 'Pull failed.';
      showToast('Could not pull from cloud: ' + (err.message || 'Try again.'), '⚠️');
    } finally {
      _cloudSyncState.isBusy = false;
      updateSaveStatusIndicatorUI();
      renderCloudBackupSection();
    }
  };

  if (options.skipConfirm) {
    await doPull();
  } else if (typeof showConfirmation === 'function') {
    showConfirmation(
      'Pull Latest Workspace from Cloud?',
      'This will replace your current local data on this device with the latest cloud copy. Unsynced local edits will be overwritten.',
      doPull
    );
  } else {
    await doPull();
  }
}

async function restoreCloudSnapshot(e, target, data) {
  const snapId = data && data.snapshotId ? data.snapshotId : '';
  const snapLabel = (data && data.snapshotLabel) ? data.snapshotLabel : 'Snapshot';
  if (!snapId || !isCloudSyncActive()) return;

  const doRestore = async () => {
    _cloudSyncState.isBusy = true;
    _cloudSyncState.status = 'syncing';
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();

    try {
      const sb = await getPortalSupabaseClient({ scope: 'faculty' });

      // 1. Save a safety snapshot of the current workspace before rolling back
      const currentPayload = buildAppStatePayload('updatedAt');
      await sb.rpc('save_faculty_workspace', {
        p_payload: currentPayload,
        p_semester_title: (semesterConfig && semesterConfig.title) || 'Current Semester',
        p_payload_hash: computeWorkspaceFingerprint(currentPayload),
        p_expected_revision: null,
        p_device_label: getCloudDeviceLabel(),
        p_force: true,
        p_create_snapshot: true,
        p_snapshot_label: 'Pre-Restore Safety Backup'
      });

      // 2. Fetch the target snapshot's full payload
      const { data: snapRow, error } = await sb
        .from('faculty_workspace_snapshots')
        .select('id, payload, label, revision, created_at')
        .eq('id', snapId)
        .eq('faculty_user_id', _cloudSyncState.user.id)
        .single();
      if (error || !snapRow || !snapRow.payload) {
        throw error || new Error('Snapshot not found.');
      }

      // 3. Apply snapshot locally
      const res = applyAppStatePayload(snapRow.payload, { skipCloudSync: true });
      if (!res.ok) throw new Error('Invalid snapshot data: ' + res.error);

      // 4. Push the restored workspace as the new live cloud revision
      _cloudSyncState.isBusy = false;
      await pushWorkspaceToCloud({
        silent: true,
        force: true,
        createSnapshot: false
      });

      await pruneExcessSnapshots();
      await fetchCloudSnapshotsList();
      showToast(`Restored "${snapLabel}"! A safety backup of your previous state was saved.`);
    } catch (err) {
      console.error('[CloudSync] Restore snapshot failed:', err);
      _cloudSyncState.status = 'error';
      _cloudSyncState.lastError = err.message || 'Restore failed.';
      showToast('Failed to restore snapshot: ' + (err.message || 'Try again.'), '⚠️');
    } finally {
      _cloudSyncState.isBusy = false;
      updateSaveStatusIndicatorUI();
      renderCloudBackupSection();
    }
  };

  if (typeof showConfirmation === 'function') {
    showConfirmation(
      `Restore "${snapLabel}"?`,
      'Your current workspace will be saved as a "Pre-Restore Safety Backup" first, then replaced with this snapshot across your synced devices.',
      doRestore
    );
  } else {
    await doRestore();
  }
}

async function deleteCloudSnapshot(e, target, data) {
  const snapId = data && data.snapshotId ? data.snapshotId : '';
  if (!snapId || !isCloudSyncActive()) return;

  const doDelete = async () => {
    try {
      const sb = await getPortalSupabaseClient({ scope: 'faculty' });
      const { error } = await sb
        .from('faculty_workspace_snapshots')
        .delete()
        .eq('id', snapId)
        .eq('faculty_user_id', _cloudSyncState.user.id);
      if (error) throw error;
      _cloudSyncState.snapshots = _cloudSyncState.snapshots.filter(s => s.id !== snapId);
      renderCloudBackupSection();
      showToast('Cloud snapshot deleted.');
    } catch (err) {
      console.error('[CloudSync] Delete snapshot failed:', err);
      showToast('Could not delete snapshot.', '⚠️');
    }
  };

  if (typeof showConfirmation === 'function') {
    showConfirmation('Delete Cloud Snapshot?', 'This removes this historical snapshot from your rollback history. Your live cloud workspace is not affected.', doDelete);
  } else {
    await doDelete();
  }
}

function toggleCloudAutoSync(e, target) {
  const enabled = Boolean(target && target.checked);
  saveCloudSyncMeta({ autoSyncEnabled: enabled });
  if (enabled && isCloudSyncActive() && _cloudSyncState.hasPendingLocalChanges && _cloudSyncState.status !== 'conflict') {
    pushWorkspaceToCloud({ silent: true });
  } else {
    updateSaveStatusIndicatorUI();
    renderCloudBackupSection();
  }
  showToast(enabled ? 'Cloud Auto-Sync enabled.' : 'Cloud Auto-Sync paused (manual sync only).');
}

function triggerManualCloudSync() {
  if (_cloudSyncState.status === 'conflict') {
    openCloudConflictModal();
    return;
  }
  pushWorkspaceToCloud({ silent: false });
}

function triggerManualCloudSnapshot() {
  const input = document.getElementById('cloud-snapshot-label-input');
  const rawLabel = input ? input.value.trim() : '';
  const label = rawLabel || 'Manual Backup';
  if (input) input.value = '';
  pushWorkspaceToCloud({
    silent: false,
    force: false,
    createSnapshot: true,
    snapshotLabel: label
  });
}

function openCloudBackupPanel() {
  if (_cloudSyncState.status === 'conflict') {
    openCloudConflictModal();
    return;
  }
  if (typeof closeTermSettingsModal === 'function') {
    closeTermSettingsModal();
  }
  if (typeof openExportImportModal === 'function') {
    openExportImportModal('backup');
  }
  renderCloudBackupSection();
  if (isCloudSyncActive()) {
    fetchCloudSnapshotsList();
  } else if (typeof refreshPortalAuthAndStatus === 'function' && hasPersistedFacultySession()) {
    refreshPortalAuthAndStatus();
  }
}

function openCloudConflictModal() {
  const modal = document.getElementById('cloud-conflict-modal');
  const body = document.getElementById('cloud-conflict-modal-body');
  if (!modal || !body) return;

  const cloud = _cloudSyncState.conflictCloud;
  if (!cloud) return;

  const localSubjects = (courseData && Array.isArray(courseData.subjects)) ? courseData.subjects.length : 0;
  const localStudents = Array.isArray(studentRoster) ? studentRoster.length : 0;
  const localSem = (semesterConfig && semesterConfig.title) || 'Current Semester';

  const cloudPayload = cloud.payload || {};
  const cloudSubjects = (cloudPayload.courseData && Array.isArray(cloudPayload.courseData.subjects))
    ? cloudPayload.courseData.subjects.length : 0;
  const cloudStudents = Array.isArray(cloudPayload.studentRoster) ? cloudPayload.studentRoster.length : 0;
  const cloudSem = cloud.semester_title || (cloudPayload.semesterConfig && cloudPayload.semesterConfig.title) || 'Current Semester';

  body.innerHTML = `
    <div class="space-y-4">
      <p class="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
        Your cloud workspace was updated on another device while this device also has local changes. Choose which version to keep so nothing is lost unexpectedly.
      </p>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="p-3.5 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/40 space-y-1.5">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">Cloud Version (Rev #${escapeHtml(String(cloud.revision))})</div>
          <div class="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">${escapeHtml(cloudSem)}</div>
          <div class="text-[11px] text-slate-600 dark:text-slate-300">${cloudSubjects} subject(s) • ${cloudStudents} student(s)</div>
          <div class="text-[10px] text-slate-500 dark:text-slate-400">Updated: ${escapeHtml(formatCloudExactTime(cloud.updated_at))}</div>
          ${cloud.device_label ? `<div class="text-[10px] text-slate-500 dark:text-slate-400">Device: ${escapeHtml(cloud.device_label)}</div>` : ''}
        </div>
        <div class="p-3.5 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/30 space-y-1.5">
          <div class="text-[10px] font-extrabold uppercase tracking-wider text-amber-800 dark:text-amber-300">This Device (Local)</div>
          <div class="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">${escapeHtml(localSem)}</div>
          <div class="text-[11px] text-slate-600 dark:text-slate-300">${localSubjects} subject(s) • ${localStudents} student(s)</div>
          <div class="text-[10px] text-slate-500 dark:text-slate-400">Device: ${escapeHtml(getCloudDeviceLabel())}</div>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
        <button type="button" data-action="exportBackupJSON" class="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer">
          Download Local JSON First
        </button>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" data-action="resolveCloudConflictKeepLocal" class="px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white transition cursor-pointer">
            Keep Local & Overwrite Cloud
          </button>
          <button type="button" data-action="resolveCloudConflictUseCloud" class="px-3.5 py-2 rounded-xl text-xs font-bold app-themed-btn-primary text-white transition cursor-pointer">
            Use Cloud Version
          </button>
        </div>
      </div>
    </div>
  `;

  modal.classList.remove('hidden');
}

function closeCloudConflictModal() {
  const modal = document.getElementById('cloud-conflict-modal');
  if (modal) modal.classList.add('hidden');
}

async function resolveCloudConflictUseCloud() {
  await pullLatestFromCloud({ skipConfirm: true });
}

async function resolveCloudConflictKeepLocal() {
  closeCloudConflictModal();
  await pushWorkspaceToCloud({
    silent: false,
    force: true,
    createSnapshot: true,
    snapshotLabel: 'Conflict Resolution (Kept Local)'
  });
}

function renderCloudBackupSection() {
  const container = document.getElementById('ei-cloud-sync-section');
  if (!container) return;

  const isFileProtocol = typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';

  if (!_cloudSyncState.user) {
    container.innerHTML = `
      <div class="p-4 rounded-xl bg-gradient-to-br from-indigo-50/90 to-sky-50/70 dark:from-indigo-950/50 dark:to-slate-900 border border-indigo-200 dark:border-indigo-800/80 space-y-3">
        <div class="flex items-start justify-between gap-3 flex-wrap">
          <div class="space-y-1 min-w-0 flex-1">
            <h4 class="font-extrabold text-indigo-950 dark:text-indigo-100 text-xs flex items-center gap-1.5">
              <span>☁️</span> Cloud Backup & Multi-Device Sync
            </h4>
            <p class="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              Sign in with your <span class="font-mono font-bold">@msugensan.edu.ph</span> Google account to automatically back up your courses, schedules, rosters, and grades to private cloud storage—with 10-version rollback history.
            </p>
          </div>
          ${isFileProtocol
            ? `<div class="text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 px-3 py-1.5 rounded-lg">Open the hosted https:// link to sign in</div>`
            : `<button type="button" data-action="facultyPortalSignInGoogle" class="px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-700 shadow-2xs transition cursor-pointer flex items-center gap-2 shrink-0">
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"/></svg>
                <span>Sign in with Google</span>
              </button>`}
        </div>
      </div>
    `;
    return;
  }

  if (!_cloudSyncState.isAllowlisted) {
    container.innerHTML = `
      <div class="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div class="text-xs font-extrabold text-amber-900 dark:text-amber-200">☁️ Cloud Sync Pending Faculty Approval</div>
          <button type="button" data-action="facultyPortalSignOut" class="text-[11px] font-bold text-amber-800 dark:text-amber-300 hover:underline cursor-pointer">Sign Out</button>
        </div>
        <p class="text-[11px] text-amber-800 dark:text-amber-300">
          Signed in as <span class="font-mono font-bold">${escapeHtml(_cloudSyncState.user.email || '')}</span>. Ask your department admin to activate your faculty account in the allowlist to enable private cloud sync.
        </p>
      </div>
    `;
    return;
  }

  const meta = loadCloudSyncMeta();
  const statusMap = {
    synced: { label: 'Synced', cls: 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200' },
    syncing: { label: 'Syncing...', cls: 'bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200' },
    checking: { label: 'Checking...', cls: 'bg-sky-100 dark:bg-sky-900/60 text-sky-800 dark:text-sky-200' },
    pending: { label: 'Pending Sync', cls: 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200' },
    conflict: { label: 'Conflict Needs Resolution', cls: 'bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200' },
    error: { label: 'Sync Error', cls: 'bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200' },
    idle: { label: 'Connected', cls: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200' }
  };
  const st = statusMap[_cloudSyncState.status] || statusMap.idle;

  const revText = meta.lastSyncedRevision ? `Rev #${meta.lastSyncedRevision}` : 'Not synced yet';
  const lastSyncText = meta.lastSyncedAt ? formatCloudRelativeTime(meta.lastSyncedAt) : 'Never';
  const deviceText = (_cloudSyncState.cloudMeta && _cloudSyncState.cloudMeta.device_label)
    ? ` • ${_cloudSyncState.cloudMeta.device_label}` : '';

  const snapshotsHtml = _cloudSyncState.snapshotsLoading
    ? '<div class="text-[11px] text-slate-500 dark:text-slate-400 py-3 text-center">Loading rollback snapshots...</div>'
    : (_cloudSyncState.snapshots.length === 0
      ? '<div class="text-[11px] text-slate-500 dark:text-slate-400 py-3 text-center">No snapshots yet. Click "Save Snapshot" or edit your workspace to create one.</div>'
      : _cloudSyncState.snapshots.slice(0, CLOUD_SYNC_MAX_SNAPSHOTS).map(snap => `
          <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700/80 text-xs">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="font-bold text-slate-800 dark:text-slate-100 truncate">${escapeHtml(snap.label || 'Auto Snapshot')}</span>
                <span class="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Rev #${escapeHtml(String(snap.revision || 1))}</span>
              </div>
              <div class="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                ${escapeHtml(formatCloudExactTime(snap.created_at))} • ${snap.subject_count || 0} subj, ${snap.student_count || 0} students${snap.semester_title ? ` • ${escapeHtml(snap.semester_title)}` : ''}
              </div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" data-action="restoreCloudSnapshot" data-snapshot-id="${escapeHtml(snap.id)}" data-snapshot-label="${escapeHtml(snap.label || 'Snapshot')}" class="px-2.5 py-1 rounded-md text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 transition cursor-pointer">
                Restore
              </button>
              <button type="button" data-action="deleteCloudSnapshot" data-snapshot-id="${escapeHtml(snap.id)}" class="p-1 rounded-md text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer" title="Delete snapshot">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
              </button>
            </div>
          </div>
        `).join(''));

  container.innerHTML = `
    <div class="p-4 rounded-xl bg-gradient-to-br from-indigo-50/70 to-emerald-50/40 dark:from-indigo-950/40 dark:to-slate-900 border border-indigo-200 dark:border-indigo-800/80 space-y-3.5">
      <div class="flex items-start justify-between gap-2 flex-wrap">
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <h4 class="font-extrabold text-slate-900 dark:text-slate-100 text-xs flex items-center gap-1.5">
              <span>☁️</span> Cloud Backup & Sync
            </h4>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold ${st.cls}">${escapeHtml(st.label)}</span>
          </div>
          <div class="text-[11px] text-slate-600 dark:text-slate-300 mt-1">
            <span class="font-mono font-bold">${escapeHtml(_cloudSyncState.user.email || '')}</span>
            <span class="text-slate-400 mx-1">•</span>
            <span>${escapeHtml(revText)}</span>
            <span class="text-slate-400 mx-1">•</span>
            <span>Last synced: ${escapeHtml(lastSyncText)}${escapeHtml(deviceText)}</span>
          </div>
          ${_cloudSyncState.lastError ? `<div class="text-[11px] font-bold text-rose-600 dark:text-rose-400 mt-1">${escapeHtml(_cloudSyncState.lastError)}</div>` : ''}
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <label class="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer select-none bg-white/80 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700">
            <input type="checkbox" ${meta.autoSyncEnabled ? 'checked' : ''} data-action-change="toggleCloudAutoSync" class="w-3.5 h-3.5 rounded accent-indigo-600 cursor-pointer">
            <span>Auto-Sync</span>
          </label>
          <button type="button" data-action="facultyPortalSignOut" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white/80 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-rose-600 transition cursor-pointer">
            Sign Out
          </button>
        </div>
      </div>

      <!-- Primary Sync Actions -->
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" data-action="triggerManualCloudSync" ${_cloudSyncState.isBusy ? 'disabled' : ''} class="px-3.5 py-2 rounded-lg text-xs font-bold app-themed-btn-primary text-white transition cursor-pointer disabled:opacity-50 flex items-center gap-1.5">
          <span>${_cloudSyncState.status === 'conflict' ? 'Resolve Conflict' : 'Sync Now'}</span>
        </button>
        <button type="button" data-action="pullLatestFromCloud" ${_cloudSyncState.isBusy ? 'disabled' : ''} class="px-3 py-2 rounded-lg text-xs font-bold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer disabled:opacity-50">
          Pull Latest from Cloud
        </button>
        <div class="flex items-center gap-1.5 flex-1 min-w-[200px]">
          <input type="text" id="cloud-snapshot-label-input" placeholder="Optional label (e.g. Pre-Midterms)" maxlength="60" class="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100">
          <button type="button" data-action="triggerManualCloudSnapshot" ${_cloudSyncState.isBusy ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer disabled:opacity-50 shrink-0">
            Save Snapshot
          </button>
        </div>
      </div>

      <!-- Rollback Snapshot History -->
      <div class="pt-2 border-t border-indigo-200/70 dark:border-indigo-800/60 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div class="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
            Rollback History (Latest ${CLOUD_SYNC_MAX_SNAPSHOTS} Snapshots)
          </div>
          <button type="button" data-action="refreshCloudSnapshots" class="text-[11px] font-bold app-themed-link cursor-pointer">
            Refresh
          </button>
        </div>
        <div class="space-y-1.5 max-h-48 overflow-y-auto pr-1">
          ${snapshotsHtml}
        </div>
      </div>
    </div>
  `;
}

function refreshCloudSnapshots() {
  fetchCloudSnapshotsList();
}

window.CloudSync = {
  init: initCloudSync,
  isActive: isCloudSyncActive,
  onAuthRefreshed: onCloudSyncAuthRefreshed,
  onSignedOut: onCloudSyncSignedOut,
  onLocalStateSaved: onLocalStateSavedForCloud,
  push: pushWorkspaceToCloud,
  pull: pullLatestFromCloud,
  renderPanel: renderCloudBackupSection,
  updateStatusPill: updateSaveStatusIndicatorUI
};

window.openCloudBackupPanel = openCloudBackupPanel;
window.triggerManualCloudSync = triggerManualCloudSync;
window.triggerManualCloudSnapshot = triggerManualCloudSnapshot;
window.pullLatestFromCloud = pullLatestFromCloud;
window.restoreCloudSnapshot = restoreCloudSnapshot;
window.deleteCloudSnapshot = deleteCloudSnapshot;
window.toggleCloudAutoSync = toggleCloudAutoSync;
window.refreshCloudSnapshots = refreshCloudSnapshots;
window.closeCloudConflictModal = closeCloudConflictModal;
window.resolveCloudConflictUseCloud = resolveCloudConflictUseCloud;
window.resolveCloudConflictKeepLocal = resolveCloudConflictKeepLocal;
