CREATE TABLE IF NOT EXISTS companies (
    id TEXT PRIMARY KEY, name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
    company TEXT NOT NULL REFERENCES companies(id),
    subject TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner','operator','viewer')),
    PRIMARY KEY (company, subject), UNIQUE (company, email)
);
CREATE TABLE IF NOT EXISTS invitations (
    company TEXT NOT NULL REFERENCES companies(id),
    id TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner','operator','viewer')),
    expires BIGINT NOT NULL,
    accepted BIGINT,
    PRIMARY KEY (company, id), UNIQUE (company, email)
);
CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY, subject TEXT NOT NULL, email TEXT NOT NULL, expires BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
    company TEXT NOT NULL REFERENCES companies(id),
    id TEXT NOT NULL, name TEXT NOT NULL, data BYTEA NOT NULL,
    PRIMARY KEY (company, id)
);
CREATE TABLE IF NOT EXISTS events (
    company TEXT NOT NULL REFERENCES companies(id),
    id TEXT NOT NULL, message TEXT NOT NULL, created BIGINT NOT NULL,
    PRIMARY KEY (company, id)
);
CREATE TABLE IF NOT EXISTS jobs (
    company TEXT NOT NULL REFERENCES companies(id),
    id TEXT NOT NULL, requested_by TEXT NOT NULL, created BIGINT NOT NULL,
    file_count INTEGER, completed BIGINT,
    PRIMARY KEY (company, id),
    FOREIGN KEY (company, requested_by) REFERENCES members(company, subject)
);
CREATE INDEX IF NOT EXISTS invitations_inbox ON invitations(email, expires);
CREATE INDEX IF NOT EXISTS members_subject ON members(subject);
CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires);
CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(created) WHERE completed IS NULL;

CREATE TABLE IF NOT EXISTS work_projects (
    company TEXT NOT NULL REFERENCES companies(id),
    id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL, board TEXT NOT NULL,
    PRIMARY KEY (company, id), UNIQUE (company, name)
);
CREATE TABLE IF NOT EXISTS work_history (
    company TEXT NOT NULL, project TEXT NOT NULL, ticket TEXT NOT NULL,
    revision INTEGER NOT NULL, position INTEGER NOT NULL, created BIGINT NOT NULL,
    actor TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL,
    PRIMARY KEY (company, project, revision, position),
    FOREIGN KEY (company, project) REFERENCES work_projects(company, id)
);
CREATE INDEX IF NOT EXISTS work_timeline ON work_history(company, project, ticket, revision, position);

CREATE TABLE IF NOT EXISTS approval_rules (
    company TEXT NOT NULL REFERENCES companies(id),
    project TEXT NOT NULL, environment INTEGER NOT NULL, action TEXT NOT NULL,
    version INTEGER NOT NULL, paused INTEGER NOT NULL, policy TEXT NOT NULL,
    PRIMARY KEY (company, project, environment, action)
);
CREATE TABLE IF NOT EXISTS approval_requests (
    company TEXT NOT NULL REFERENCES companies(id),
    project TEXT NOT NULL, environment INTEGER NOT NULL, action TEXT NOT NULL,
    id TEXT NOT NULL, requester TEXT NOT NULL, created BIGINT NOT NULL,
    payload TEXT NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL,
    PRIMARY KEY (company, project, id)
);
CREATE INDEX IF NOT EXISTS approval_scope
    ON approval_requests(company, project, environment, action, created);
CREATE TABLE IF NOT EXISTS approval_steps (
    company TEXT NOT NULL, project TEXT NOT NULL, receipt TEXT NOT NULL,
    position INTEGER NOT NULL, subject TEXT NOT NULL, fingerprint TEXT NOT NULL,
    PRIMARY KEY (company, project, receipt, position),
    UNIQUE (company, project, receipt, subject),
    FOREIGN KEY (company, project, receipt) REFERENCES approval_requests(company, project, id)
);
CREATE TABLE IF NOT EXISTS approval_audit (
    company TEXT NOT NULL REFERENCES companies(id),
    sequence INTEGER NOT NULL, entry TEXT NOT NULL,
    PRIMARY KEY (company, sequence)
);
