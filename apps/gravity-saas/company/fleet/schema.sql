CREATE TABLE IF NOT EXISTS fleet_machines (
    company TEXT NOT NULL REFERENCES companies(id),
    id TEXT NOT NULL,
    name_key TEXT NOT NULL,
    revision INTEGER NOT NULL,
    settings TEXT NOT NULL,
    PRIMARY KEY (company, id),
    UNIQUE (company, name_key)
);
CREATE TABLE IF NOT EXISTS fleet_requests (
    company TEXT NOT NULL REFERENCES companies(id),
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    spec TEXT NOT NULL,
    closed TEXT CHECK (closed IN ('finished', 'cancelled')),
    PRIMARY KEY (company, id),
    UNIQUE (company, position)
);
CREATE TABLE IF NOT EXISTS fleet_leases (
    company TEXT NOT NULL,
    token TEXT NOT NULL,
    request_id TEXT NOT NULL,
    machine TEXT NOT NULL,
    machine_name TEXT NOT NULL,
    placement TEXT NOT NULL,
    slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 64),
    camera INTEGER NOT NULL CHECK (camera IN (0, 1)),
    expires BIGINT NOT NULL,
    outcome TEXT CHECK (outcome IN ('finished', 'expired')),
    ended BIGINT,
    PRIMARY KEY (company, token),
    FOREIGN KEY (company, request_id) REFERENCES fleet_requests(company, id),
    FOREIGN KEY (company, machine) REFERENCES fleet_machines(company, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS fleet_live_slot
    ON fleet_leases(company, machine, slot) WHERE outcome IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fleet_live_request
    ON fleet_leases(company, request_id) WHERE outcome IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fleet_live_camera
    ON fleet_leases(company, machine) WHERE outcome IS NULL AND camera=1;
CREATE INDEX IF NOT EXISTS fleet_waiting
    ON fleet_requests(company, position) WHERE closed IS NULL;
CREATE INDEX IF NOT EXISTS fleet_history
    ON fleet_leases(company, ended) WHERE outcome IS NOT NULL;
