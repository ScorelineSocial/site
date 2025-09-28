-- ========= USERS: add total_points =========
ALTER TABLE users ADD COLUMN total_points INTEGER NOT NULL DEFAULT 0;

-- Keep existing triggers as-is; they’ll continue updating updated_at.

-- ========= PLANS =========
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apple_sub TEXT NOT NULL,
  goal TEXT NOT NULL,
  timeframe_start TEXT,                    -- yyyy-MM-dd (nullable)
  timeframe_end TEXT,                      -- yyyy-MM-dd (nullable)
  smart_specific TEXT,
  smart_measurable TEXT,
  smart_achievable TEXT,
  smart_relevant TEXT,
  smart_time_bound TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,    -- multiple plans allowed; app decides which is active
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (apple_sub) REFERENCES users(apple_sub) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_plans_user_active
  ON plans(apple_sub, is_active);
CREATE INDEX IF NOT EXISTS idx_plans_user_created
  ON plans(apple_sub, created_at);

CREATE TRIGGER IF NOT EXISTS trg_plans_updated_at
AFTER UPDATE ON plans
FOR EACH ROW
BEGIN
  UPDATE plans SET updated_at = CURRENT_TIMESTAMP WHERE id = OLD.id;
END;

-- ========= MILESTONES =========
CREATE TABLE IF NOT EXISTS milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apple_sub TEXT NOT NULL,
  plan_id INTEGER NOT NULL,
  stable_key TEXT NOT NULL,
  title TEXT NOT NULL,
  notes TEXT,
  due_ts TEXT,                               -- ISO8601 or NULL
  importance_points INTEGER NOT NULL DEFAULT 0,
  is_completed INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,                          -- ISO8601 or NULL
  completed_source TEXT,                      -- 'scoreline' | 'reminders' | 'server'
  reminder_identifier TEXT,
  reminder_external_identifier TEXT,
  last_synced_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (apple_sub) REFERENCES users(apple_sub) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES plans(id) ON DELETE CASCADE
);

-- Uniqueness: de-dup within a plan
CREATE UNIQUE INDEX IF NOT EXISTS idx_milestones_plan_stable
  ON milestones(plan_id, stable_key);

CREATE INDEX IF NOT EXISTS idx_milestones_user_completed_due
  ON milestones(apple_sub, is_completed, COALESCE(due_ts, '9999-12-31T23:59:59Z'));

CREATE INDEX IF NOT EXISTS idx_milestones_plan_due
  ON milestones(plan_id, COALESCE(due_ts, '9999-12-31T23:59:59Z'));

CREATE INDEX IF NOT EXISTS idx_milestones_reminder_identifier
  ON milestones(reminder_identifier);

CREATE INDEX IF NOT EXISTS idx_milestones_reminder_external_identifier
  ON milestones(reminder_external_identifier);

CREATE TRIGGER IF NOT EXISTS trg_milestones_updated_at
AFTER UPDATE ON milestones
FOR EACH ROW
BEGIN
  UPDATE milestones SET updated_at = CURRENT_TIMESTAMP WHERE id = OLD.id;
END;
