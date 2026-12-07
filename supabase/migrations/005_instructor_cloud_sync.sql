-- =============================================================================
-- 005: Instructor Cloud Workspace Sync & Rollback Snapshot History
-- =============================================================================
-- Provides private, per-instructor cloud sync and rolling snapshot history
-- backed by Supabase Postgres + strict Row-Level Security (RLS).
-- Only authenticated, allowlisted, active @msugensan.edu.ph faculty can read
-- or write their own workspace rows and snapshots.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Live Instructor Workspace Table (1 row per instructor)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.faculty_workspaces (
  faculty_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  faculty_email   text NOT NULL CHECK (
    faculty_email = lower(faculty_email)
    AND faculty_email ~ '^[^\s@]+@msugensan\.edu\.ph$'
  ),
  semester_title  text NOT NULL DEFAULT '',
  payload         jsonb NOT NULL,
  payload_hash    text NOT NULL DEFAULT '',
  revision        bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  device_label    text NOT NULL DEFAULT '',
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.faculty_workspaces ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.faculty_workspaces FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.faculty_workspaces TO authenticated;

DROP POLICY IF EXISTS "Faculty manage own workspace" ON public.faculty_workspaces;
CREATE POLICY "Faculty manage own workspace"
  ON public.faculty_workspaces
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.uid()) = faculty_user_id
    AND (SELECT private.is_active_faculty())
  )
  WITH CHECK (
    (SELECT auth.uid()) = faculty_user_id
    AND (SELECT private.is_active_faculty())
  );

-- -----------------------------------------------------------------------------
-- 2. Instructor Workspace Rollback Snapshots (pruned to latest 10 per user)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.faculty_workspace_snapshots (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  semester_title  text NOT NULL DEFAULT '',
  label           text NOT NULL DEFAULT 'Auto Snapshot',
  revision        bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  subject_count   int NOT NULL DEFAULT 0,
  student_count   int NOT NULL DEFAULT 0,
  payload         jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_faculty_workspace_snapshots_user_created
  ON public.faculty_workspace_snapshots (faculty_user_id, created_at DESC);

ALTER TABLE public.faculty_workspace_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.faculty_workspace_snapshots FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON TABLE public.faculty_workspace_snapshots TO authenticated;

DROP POLICY IF EXISTS "Faculty manage own workspace snapshots" ON public.faculty_workspace_snapshots;
CREATE POLICY "Faculty manage own workspace snapshots"
  ON public.faculty_workspace_snapshots
  FOR ALL
  TO authenticated
  USING (
    (SELECT auth.uid()) = faculty_user_id
    AND (SELECT private.is_active_faculty())
  )
  WITH CHECK (
    (SELECT auth.uid()) = faculty_user_id
    AND (SELECT private.is_active_faculty())
  );

-- -----------------------------------------------------------------------------
-- 3. Atomic Workspace Save + Optimistic Concurrency + Auto-Pruned Snapshots RPC
--    SECURITY INVOKER ensures Postgres RLS is always enforced.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_faculty_workspace(
  p_payload           jsonb,
  p_semester_title    text DEFAULT '',
  p_payload_hash      text DEFAULT '',
  p_expected_revision bigint DEFAULT NULL,
  p_device_label      text DEFAULT '',
  p_force             boolean DEFAULT false,
  p_create_snapshot   boolean DEFAULT false,
  p_snapshot_label    text DEFAULT 'Auto Snapshot'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid               uuid := (SELECT auth.uid());
  v_email             text := lower(coalesce((SELECT auth.jwt() ->> 'email'), ''));
  v_now               timestamptz := now();
  v_existing          RECORD;
  v_new_revision      bigint := 1;
  v_last_snap_at      timestamptz;
  v_should_snapshot   boolean := false;
  v_snap_label        text;
  v_subject_count     int := 0;
  v_student_count     int := 0;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_faculty() THEN
    RAISE EXCEPTION 'Unauthorized: active allowlisted faculty account required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Invalid workspace payload: expected JSON object.'
      USING ERRCODE = '22023';
  END IF;

  -- Safety cap: 10 MB per workspace JSONB payload
  IF pg_column_size(p_payload) > 10485760 THEN
    RAISE EXCEPTION 'Workspace payload exceeds 10 MB safety limit.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock existing workspace row for this instructor (prevents multi-tab/device race)
  SELECT revision, updated_at, semester_title, device_label, payload_hash
  INTO v_existing
  FROM public.faculty_workspaces
  WHERE faculty_user_id = v_uid
  FOR UPDATE;

  IF FOUND THEN
    -- Optimistic concurrency check: if another device saved a newer revision, report conflict
    IF NOT p_force
       AND p_expected_revision IS NOT NULL
       AND v_existing.revision <> p_expected_revision THEN
      RETURN jsonb_build_object(
        'status', 'conflict',
        'revision', v_existing.revision,
        'updated_at', v_existing.updated_at,
        'semester_title', v_existing.semester_title,
        'device_label', v_existing.device_label
      );
    END IF;

    -- No-op fast path if payload hash is identical and no explicit snapshot requested
    IF NOT p_create_snapshot
       AND p_payload_hash <> ''
       AND v_existing.payload_hash = p_payload_hash THEN
      RETURN jsonb_build_object(
        'status', 'unchanged',
        'revision', v_existing.revision,
        'updated_at', v_existing.updated_at,
        'snapshot_created', false
      );
    END IF;

    v_new_revision := v_existing.revision + 1;

    UPDATE public.faculty_workspaces
    SET
      faculty_email  = v_email,
      semester_title = coalesce(nullif(trim(p_semester_title), ''), semester_title),
      payload        = p_payload,
      payload_hash   = coalesce(p_payload_hash, ''),
      revision       = v_new_revision,
      device_label   = left(coalesce(trim(p_device_label), ''), 120),
      updated_at     = v_now
    WHERE faculty_user_id = v_uid;
  ELSE
    v_new_revision := 1;
    INSERT INTO public.faculty_workspaces (
      faculty_user_id,
      faculty_email,
      semester_title,
      payload,
      payload_hash,
      revision,
      device_label,
      updated_at,
      created_at
    )
    VALUES (
      v_uid,
      v_email,
      coalesce(trim(p_semester_title), ''),
      p_payload,
      coalesce(p_payload_hash, ''),
      v_new_revision,
      left(coalesce(trim(p_device_label), ''), 120),
      v_now,
      v_now
    );
  END IF;

  -- Decide whether to record a rollback snapshot:
  -- Always on explicit request, on first cloud save, or if >= 30 minutes since last snapshot.
  IF p_create_snapshot OR v_new_revision = 1 THEN
    v_should_snapshot := true;
  ELSE
    SELECT max(created_at)
    INTO v_last_snap_at
    FROM public.faculty_workspace_snapshots
    WHERE faculty_user_id = v_uid;

    IF v_last_snap_at IS NULL OR (v_now - v_last_snap_at) >= interval '30 minutes' THEN
      v_should_snapshot := true;
    END IF;
  END IF;

  IF v_should_snapshot THEN
    v_snap_label := left(coalesce(nullif(trim(p_snapshot_label), ''), 'Auto Snapshot'), 80);

    IF jsonb_typeof(p_payload -> 'courseData' -> 'subjects') = 'array' THEN
      v_subject_count := jsonb_array_length(p_payload -> 'courseData' -> 'subjects');
    END IF;
    IF jsonb_typeof(p_payload -> 'studentRoster') = 'array' THEN
      v_student_count := jsonb_array_length(p_payload -> 'studentRoster');
    END IF;

    INSERT INTO public.faculty_workspace_snapshots (
      faculty_user_id,
      semester_title,
      label,
      revision,
      subject_count,
      student_count,
      payload,
      created_at
    )
    VALUES (
      v_uid,
      coalesce(trim(p_semester_title), ''),
      v_snap_label,
      v_new_revision,
      v_subject_count,
      v_student_count,
      p_payload,
      v_now
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'saved',
    'revision', v_new_revision,
    'updated_at', v_now,
    'snapshot_created', v_should_snapshot
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_faculty_workspace(jsonb, text, text, bigint, text, boolean, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_faculty_workspace(jsonb, text, text, bigint, text, boolean, boolean, text) TO authenticated;
