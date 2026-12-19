-- Pending text is never joined to a public view. A reviewer may rewrite it;
-- only the opaque ID survives approval.
CREATE TABLE library_contributions (
  id TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL CHECK (length(text) BETWEEN 8 AND 360),
  consent INTEGER NOT NULL CHECK (consent = 1),
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE library_versions (
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 8 AND 360),
  scope TEXT NOT NULL CHECK (json_type(scope) = 'object'),
  variants TEXT NOT NULL CHECK (json_type(variants) = 'array'),
  relations TEXT NOT NULL CHECK (json_type(relations) = 'array'),
  origins TEXT NOT NULL CHECK (json_type(origins) = 'array'),
  as_of_date TEXT NOT NULL CHECK (date(as_of_date) IS as_of_date),
  expires_on TEXT NOT NULL CHECK (date(expires_on) IS expires_on AND expires_on > as_of_date),
  tier TEXT NOT NULL CHECK (tier IN ('VERIFIED','MOSTLY_TRUE','MIXED','MISLEADING','FALSE','UNVERIFIED')),
  reasoning TEXT NOT NULL,
  sources TEXT NOT NULL CHECK (json_type(sources) = 'array' AND
    (tier = 'UNVERIFIED' OR json_array_length(sources) > 0)),
  archive_permitted INTEGER NOT NULL DEFAULT 0 CHECK (archive_permitted IN (0,1)),
  approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id, version)
);

CREATE TABLE library_withdrawals (
  id TEXT PRIMARY KEY NOT NULL,
  withdrawn_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Private work queue. No draft or provider result goes directly into history.
CREATE TABLE library_drafts (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  candidate TEXT NOT NULL CHECK (json_valid(candidate)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id, version),
  FOREIGN KEY (id, version) REFERENCES library_versions(id, version)
);
CREATE TABLE library_indexed (id TEXT PRIMARY KEY NOT NULL);
CREATE TABLE library_archived (
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  PRIMARY KEY (id, version)
);

CREATE VIEW library_history AS
  SELECT id, version, text, scope, variants, relations, origins, as_of_date,
         expires_on, tier, reasoning, sources, approved_at
  FROM library_versions v
  WHERE NOT EXISTS (SELECT 1 FROM library_withdrawals w WHERE w.id = v.id);

CREATE VIEW library_latest AS
  SELECT * FROM library_history h
  WHERE version = (SELECT max(version) FROM library_versions v WHERE v.id = h.id);

-- Never fall back to an older verdict when the newest one expires.
CREATE VIEW library_current AS
  SELECT * FROM library_latest WHERE expires_on > date('now');

CREATE VIEW library_due AS
  SELECT id, version, text FROM library_latest l
  WHERE expires_on <= date('now') AND NOT EXISTS
    (SELECT 1 FROM library_drafts d WHERE d.id = l.id AND d.version = l.version);

CREATE TRIGGER library_validate BEFORE INSERT ON library_versions BEGIN
  SELECT RAISE(ABORT, 'withdrawn or invalid review date')
    WHERE EXISTS (SELECT 1 FROM library_withdrawals WHERE id = NEW.id)
       OR NEW.as_of_date > date('now') OR NEW.expires_on <= date('now');
  SELECT RAISE(ABORT, 'missing consent')
    WHERE NEW.version = 1 AND NOT EXISTS (
      SELECT 1 FROM library_contributions WHERE id = NEW.id AND consent = 1
    );
  SELECT RAISE(ABORT, 'invalid predecessor or changed claim scope')
    WHERE NEW.version > 1 AND NOT EXISTS (
      SELECT 1 FROM library_versions WHERE id = NEW.id AND version = NEW.version - 1
        AND text = NEW.text AND scope = NEW.scope AND as_of_date <= NEW.as_of_date
    );
  SELECT RAISE(ABORT, 'invalid relation')
    WHERE EXISTS (
      SELECT 1 FROM json_each(NEW.relations) r
      WHERE json_extract(r.value, '$.id') = NEW.id OR NOT EXISTS (
        SELECT 1 FROM library_history h WHERE h.id = json_extract(r.value, '$.id')
      )
    );
END;

CREATE TRIGGER library_consume AFTER INSERT ON library_versions BEGIN
  DELETE FROM library_contributions WHERE id = NEW.id;
  DELETE FROM library_drafts WHERE id = NEW.id;
END;

CREATE TRIGGER library_immutable BEFORE UPDATE ON library_versions BEGIN
  SELECT RAISE(ABORT, 'append a new version instead');
END;
CREATE TRIGGER library_keep_history BEFORE DELETE ON library_versions BEGIN
  SELECT RAISE(ABORT, 'withdraw the claim instead');
END;
