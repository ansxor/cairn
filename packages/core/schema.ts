import type { Database } from 'bun:sqlite'
import type { Asset } from '../shared'

export interface Migration {
  version: number
  sql: string
  backfill?: (db: Database) => void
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

const canvasGroups = `
CREATE TABLE canvas_groups (
  id            TEXT PRIMARY KEY,
  canvas_id     TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  color         TEXT NOT NULL DEFAULT 'accent',
  x             REAL NOT NULL,
  y             REAL NOT NULL,
  w             REAL NOT NULL,
  h             REAL NOT NULL
);

CREATE INDEX idx_canvas_groups_canvas ON canvas_groups(canvas_id);
`

const indexArtifact = `
  INSERT INTO search_fts(kind, ref, title, body)
  SELECT 'artifact', 'art://' || id, new.name, mime || ' art://' || id || ' ' || new.excerpt
  FROM assets WHERE id = new.asset_id;
`

const artifacts = `
CREATE TABLE artifacts (
  id          TEXT PRIMARY KEY,
  parent_id   TEXT REFERENCES artifacts(id),
  name        TEXT NOT NULL COLLATE NOCASE,
  asset_id    TEXT REFERENCES assets(id) ON DELETE CASCADE CHECK (asset_id = id),
  created_at  INTEGER NOT NULL,
  excerpt     TEXT NOT NULL DEFAULT '',
  UNIQUE(parent_id, name)
);

CREATE UNIQUE INDEX idx_artifacts_root ON artifacts(name) WHERE parent_id IS NULL;

CREATE TRIGGER artifacts_search_ai AFTER INSERT ON artifacts WHEN new.asset_id IS NOT NULL BEGIN
  ${indexArtifact}
END;

CREATE TRIGGER artifacts_search_au AFTER UPDATE OF name, excerpt ON artifacts WHEN new.asset_id IS NOT NULL BEGIN
  DELETE FROM search_fts WHERE kind = 'artifact' AND ref = 'art://' || old.id;
  ${indexArtifact}
END;

CREATE TRIGGER artifacts_search_ad AFTER DELETE ON artifacts WHEN old.asset_id IS NOT NULL BEGIN
  DELETE FROM search_fts WHERE kind = 'artifact' AND ref = 'art://' || old.id;
END;

CREATE TRIGGER assets_artifact_au AFTER UPDATE ON assets
WHEN old.sha256 != new.sha256 OR old.mime != new.mime BEGIN
  UPDATE artifacts SET excerpt = CASE WHEN old.sha256 = new.sha256 THEN excerpt ELSE '' END
  WHERE id = new.id;
END;
`

type CatalogAsset = Pick<Asset, 'id' | 'filename' | 'created_at'>

export function catalogAsset(db: Database, asset: CatalogAsset): void {
  const leaf = asset.filename.split(/[\\/]/).pop()!.replace(/\p{Cc}/gu, '_').trim()
  const base = !leaf || leaf === '.' || leaf === '..' ? 'Untitled' : leaf
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  const taken = db.query('SELECT 1 FROM artifacts WHERE parent_id IS NULL AND name = ?')
  let name = base
  for (let n = 2; taken.get(name); n++) name = `${stem} (${n})${ext}`
  db.query('INSERT INTO artifacts(id, name, asset_id, created_at) VALUES(?, ?, ?, ?)')
    .run(asset.id, name, asset.id, asset.created_at)
}

function backfillArtifacts(db: Database): void {
  const assets = db.query<CatalogAsset, []>('SELECT id, filename, created_at FROM assets ORDER BY created_at, id')
  for (const asset of assets.iterate()) catalogAsset(db, asset)
}

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: coreTables },
  { version: 2, sql: searchAndBacklinks },
  { version: 3, sql: canvasGroups },
  { version: 4, sql: artifacts, backfill: backfillArtifacts },
  { version: 5, sql: `
    ALTER TABLE assets ADD COLUMN transcript INTEGER NOT NULL DEFAULT 0 CHECK (transcript IN (0, 1));
    DROP TRIGGER assets_artifact_au;
    CREATE TRIGGER assets_artifact_au AFTER UPDATE OF sha256, mime ON assets
    WHEN new.transcript = 0 AND (old.sha256 != new.sha256 OR old.mime != new.mime) BEGIN
      UPDATE artifacts SET excerpt = CASE WHEN old.sha256 = new.sha256 THEN excerpt ELSE '' END
      WHERE id = new.id;
    END;
  ` },
  { version: 6, sql: `
    CREATE TABLE agent_sessions (
      workstream_id TEXT PRIMARY KEY REFERENCES workstreams(id) ON DELETE CASCADE,
      driver TEXT NOT NULL,
      role TEXT NOT NULL,
      session_id TEXT,
      transcript_id TEXT NOT NULL
    );
  ` },
]
