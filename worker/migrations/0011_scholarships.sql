-- Student funding opportunities directory.
-- Records are curated from official provider pages. Deadline dates are nullable
-- because several programmes publish an annual window rather than one fixed
-- date; deadline_text preserves the exact official guidance.
CREATE TABLE IF NOT EXISTS scholarships (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    slug                  TEXT NOT NULL UNIQUE,
    title                 TEXT NOT NULL,
    provider              TEXT NOT NULL,
    provider_type         TEXT NOT NULL,
    host_country          TEXT NOT NULL,
    host_institution      TEXT,
    study_levels          TEXT NOT NULL,       -- comma-separated: bachelor,master,phd,postdoc
    funding_summary       TEXT NOT NULL,
    description           TEXT NOT NULL,
    eligibility_summary   TEXT NOT NULL,
    eligible_nationalities TEXT,
    deadline_date         TEXT,                -- ISO date when a single date is known
    deadline_text         TEXT,                -- exact human-readable deadline guidance
    status                TEXT NOT NULL DEFAULT 'open'
                          CHECK (status IN ('open', 'upcoming', 'rolling', 'closed')),
    official_url          TEXT NOT NULL,
    source_name           TEXT NOT NULL,
    source_url            TEXT NOT NULL,
    verified_at           TEXT NOT NULL,
    language              TEXT,
    is_featured           INTEGER NOT NULL DEFAULT 0,
    is_active             INTEGER NOT NULL DEFAULT 1,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scholarships_status ON scholarships(status, is_active);
CREATE INDEX IF NOT EXISTS idx_scholarships_deadline ON scholarships(deadline_date);
CREATE INDEX IF NOT EXISTS idx_scholarships_country ON scholarships(host_country);
