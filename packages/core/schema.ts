export interface Migration {
  version: number
  sql: string
}

const coreTables = `
CREATE TABLE pages (
  id           INTEGER PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'markdown',
  body         TEXT NOT NULL,
  rev          INTEGER NOT NULL DEFAULT 1,
  pinned       INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE page_revisions (
  id           INTEGER PRIMARY KEY,
  page_id      INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  rev          INTEGER NOT NULL,
  author       TEXT NOT NULL,
  summary      TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE(page_id, rev)
);

CREATE TABLE assets (
  id           TEXT PRIMARY KEY,
  sha256       BLOB NOT NULL UNIQUE,
  filename     TEXT NOT NULL,
  mime         TEXT NOT NULL,
  width        INTEGER,
  height       INTEGER,
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE tickets (
  id           INTEGER PRIMARY KEY,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'open',
  priority     INTEGER NOT NULL DEFAULT 2,
  labels_json  TEXT NOT NULL DEFAULT '[]',
  claimed_by   TEXT,
  checkout_id  TEXT,
  acceptance   TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE ticket_deps (
  ticket_id    INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  depends_on   INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, depends_on),
  CHECK (ticket_id != depends_on)
);

CREATE TABLE ticket_comments (
  id           INTEGER PRIMARY KEY,
  ticket_id    INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author       TEXT NOT NULL,
  body         TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE workstreams (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  backend      TEXT NOT NULL,
  path         TEXT NOT NULL,
  branch       TEXT NOT NULL,
  base_rev     TEXT NOT NULL,
  ticket_id    INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  harness_cmd  TEXT,
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   INTEGER NOT NULL
);

CREATE TABLE agent_messages (
  id           INTEGER PRIMARY KEY,
  ts           INTEGER NOT NULL,
  from_ws      TEXT NOT NULL,
  to_target    TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'msg',
  body         TEXT NOT NULL,
  read_at      INTEGER
);

CREATE TABLE timeline_events (
  id           INTEGER PRIMARY KEY,
  ts           INTEGER NOT NULL,
  kind         TEXT NOT NULL,
  actor        TEXT NOT NULL,
  ref_id       TEXT NOT NULL,
  summary      TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE canvases (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE,
  viewport_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"zoom":1.0}'
);

CREATE TABLE tiles (
  id            TEXT PRIMARY KEY,
  canvas_id     TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  target_ref    TEXT NOT NULL,
  x             REAL NOT NULL,
  y             REAL NOT NULL,
  w             REAL NOT NULL,
  h             REAL NOT NULL,
  z_index       INTEGER NOT NULL DEFAULT 0,
  minimized     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_page_revisions_page ON page_revisions(page_id, rev);
CREATE INDEX idx_ticket_deps_depends_on ON ticket_deps(depends_on);
CREATE INDEX idx_ticket_comments_ticket ON ticket_comments(ticket_id);
CREATE INDEX idx_agent_messages_target ON agent_messages(to_target);
CREATE INDEX idx_timeline_events_ts ON timeline_events(ts);
CREATE INDEX idx_tiles_canvas ON tiles(canvas_id);
`

const searchAndBacklinks = `
CREATE TABLE backlinks (
  ref          TEXT NOT NULL,
  source_kind  TEXT NOT NULL,
  source_id    TEXT NOT NULL,
  source_ref   TEXT NOT NULL,
  title        TEXT NOT NULL,
  PRIMARY KEY (ref, source_kind, source_id)
);

CREATE INDEX idx_backlinks_ref ON backlinks(ref);

CREATE VIRTUAL TABLE search_fts USING fts5(
  kind UNINDEXED,
  ref UNINDEXED,
  title,
  body,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER pages_search_ai AFTER INSERT ON pages BEGIN
  INSERT INTO search_fts(kind, ref, title, body)
  VALUES ('page', new.slug, new.title, new.slug || ' ' || new.body);
END;

CREATE TRIGGER pages_search_au AFTER UPDATE ON pages BEGIN
  DELETE FROM search_fts WHERE kind = 'page' AND ref = old.slug;
  INSERT INTO search_fts(kind, ref, title, body)
  VALUES ('page', new.slug, new.title, new.slug || ' ' || new.body);
END;

CREATE TRIGGER pages_search_ad AFTER DELETE ON pages BEGIN
  DELETE FROM search_fts WHERE kind = 'page' AND ref = old.slug;
END;

CREATE TRIGGER tickets_search_ai AFTER INSERT ON tickets BEGIN
  INSERT INTO search_fts(kind, ref, title, body)
  VALUES (
    'ticket',
    '#' || new.id,
    new.title,
    '#' || new.id || ' ' || new.body || ' ' || new.acceptance || ' ' || new.labels_json
  );
END;

CREATE TRIGGER tickets_search_au AFTER UPDATE ON tickets BEGIN
  DELETE FROM search_fts WHERE kind = 'ticket' AND ref = '#' || old.id;
  INSERT INTO search_fts(kind, ref, title, body)
  VALUES (
    'ticket',
    '#' || new.id,
    new.title,
    '#' || new.id || ' ' || new.body || ' ' || new.acceptance || ' ' || new.labels_json
  );
END;

CREATE TRIGGER tickets_search_ad AFTER DELETE ON tickets BEGIN
  DELETE FROM search_fts WHERE kind = 'ticket' AND ref = '#' || old.id;
END;

CREATE TRIGGER tiles_search_ai AFTER INSERT ON tiles BEGIN
  INSERT INTO search_fts(kind, ref, title, body)
  VALUES (
    'tile',
    new.id,
    new.kind || ' ' || new.target_ref,
    new.id || ' ' || new.canvas_id || ' ' || new.kind || ' ' || new.target_ref
  );
END;

CREATE TRIGGER tiles_search_au AFTER UPDATE ON tiles BEGIN
  DELETE FROM search_fts WHERE kind = 'tile' AND ref = old.id;
  INSERT INTO search_fts(kind, ref, title, body)
  VALUES (
    'tile',
    new.id,
    new.kind || ' ' || new.target_ref,
    new.id || ' ' || new.canvas_id || ' ' || new.kind || ' ' || new.target_ref
  );
END;

CREATE TRIGGER tiles_search_ad AFTER DELETE ON tiles BEGIN
  DELETE FROM search_fts WHERE kind = 'tile' AND ref = old.id;
END;

CREATE TRIGGER timeline_search_ai AFTER INSERT ON timeline_events WHEN new.kind = 'commit' BEGIN
  INSERT INTO search_fts(kind, ref, title, body)
  VALUES (
    'commit',
    new.ref_id,
    new.summary,
    new.ref_id || ' ' || new.summary || ' ' || new.payload_json
  );
END;

CREATE TRIGGER timeline_search_ad AFTER DELETE ON timeline_events WHEN old.kind = 'commit' BEGIN
  DELETE FROM search_fts WHERE kind = 'commit' AND ref = old.ref_id;
END;
`

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: coreTables },
  { version: 2, sql: searchAndBacklinks },
]
