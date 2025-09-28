-- Present & future snapshot of events per user (linked by apple_sub)
CREATE TABLE IF NOT EXISTS shadow_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apple_sub TEXT NOT NULL,              -- link to users.apple_sub
  stable_key TEXT NOT NULL,             -- dedupe per occurrence
  calendar_id TEXT NOT NULL,
  event_identifier TEXT,
  title TEXT,
  notes TEXT,
  start_ts TEXT NOT NULL,               -- ISO8601
  end_ts TEXT NOT NULL,                 -- ISO8601
  is_all_day INTEGER NOT NULL DEFAULT 0,
  is_busy INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (apple_sub) REFERENCES users(apple_sub) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shadow_events_unique
  ON shadow_events(apple_sub, stable_key);
CREATE INDEX IF NOT EXISTS idx_shadow_events_sub_start
  ON shadow_events(apple_sub, start_ts);

CREATE TRIGGER IF NOT EXISTS trg_shadow_events_updated_at
AFTER UPDATE ON shadow_events
FOR EACH ROW
BEGIN
  UPDATE shadow_events SET updated_at = CURRENT_TIMESTAMP WHERE id = OLD.id;
END;

-- Present & future snapshot of reminders per user (linked by apple_sub)
CREATE TABLE IF NOT EXISTS shadow_reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apple_sub TEXT NOT NULL,
  stable_key TEXT NOT NULL,
  reminder_identifier TEXT,
  title TEXT,
  notes TEXT,
  due_ts TEXT,                          -- ISO8601 or NULL
  is_completed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (apple_sub) REFERENCES users(apple_sub) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shadow_reminders_unique
  ON shadow_reminders(apple_sub, stable_key);
CREATE INDEX IF NOT EXISTS idx_shadow_reminders_sub_due
  ON shadow_reminders(apple_sub, due_ts);

CREATE TRIGGER IF NOT EXISTS trg_shadow_reminders_updated_at
AFTER UPDATE ON shadow_reminders
FOR EACH ROW
BEGIN
  UPDATE shadow_reminders SET updated_at = CURRENT_TIMESTAMP WHERE id = OLD.id;
END;
