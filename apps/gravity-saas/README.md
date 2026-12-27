# Gravity Engine SaaS preview

Check out `devsaas` and run `python -B apps/gravity-saas/launch.py`. Open
`http://127.0.0.1:18765` alongside your daily board. The launcher uses the
devsaas profile and writes preferences only under `~/.gravity-engine-devsaas`.
It stops if its port is taken. The blank workspace starts empty and the four-project
example uses fixture data.

## Updates and rollback

Pull a reviewed revision from `origin/devsaas` in a dedicated checkout. Stop the
preview with Ctrl+C and relaunch it to pick up the revision. There is no automatic
updater or installer in this profile. To roll the preview back, launch the
previous known-good devsaas revision from a separate checkout. To return to daily
work, close the preview and use your usual board. Its process and data are independent.

## Extension points

Register screens, workspace readers, actions and recipe definitions from
independent modules in the registry. Each extension family has its own namespace.
Screen renderers receive a typed workspace, selected project and preferences.
Fixtures live in a data module. A future customer configuration belongs in an
injected data source. This preview exposes one local preference action.

The native contract at `5697b39321c8b4f6a5e9093157142c1d8898f6af`
defines the film enqueue shape in `packages/contracts/src/galaxy.ts`.
The adapter carries across its pinned after and before revisions and allowlisted
scenario path format. Native shell messages and environment selection are coupled
to daily board capabilities and are outside this preview's route table.

A future film owner supplies the enqueue and lookup routes explicitly. The legacy
queue uses pending, running, done and failed states. A completed job is ready only
if the route supplies an opaque review-artifact reference. Host paths, raw errors
and queue files stay inside the transport. The preview ships the adapter and
fixture tests with zero configured film routes. There are no outside integrations.

## Script Jobs

Open Marketing → Content → Script Jobs in a writable preview, or start with a
company work project. The company view links back to the project’s own tickets.
For legacy IDs that differ, an owner can match a project ticket in Original
review. The source ID stays intact. Editors can reorder, write direction and
review takes. Viewers can inspect them. All takes start in private QA. An owner
can record or revoke clearance on a checked original. No release action exists.

Prepare a **copy** offline. Pass the script and matching reel or Deck manifests
explicitly. The converter keeps the original identifiers and revisions and
replaces paths and URLs with opaque references. It omits raw notes and errors.
Inspect the identifiers before sharing a file. From this directory run

```sh
python -B -m script_jobs.importer --sequence 1 copy.json reel.manifest.json > import.json
```

Choose **Import copy**. Each project accepts one full v1 snapshot series, up to
256 KB per command. Use a higher sequence for a new snapshot with all previous
IDs. Missing IDs, changed pins and mismatched manifests stop the import. A
repeated snapshot preserves edits. The source totals exclude new draft shots.
The sample in `test_script_jobs.sample(1)` uses fictional data. Its second
snapshot, `sample(2)`, has no outstanding original reservations.

**Queue handoff** rehearses control of the copy only. Wait for a fresh snapshot
with no original reservations before transferring. Retry a failed shot or
reserve a batch, then finish each simulated take and transfer back. Stale
commands cannot start another take. The shared FilmTransport fixture returns
simulation receipts only. No worker, asset download or live queue is connected.
A real cutover would require a separately coordinated freeze and reconciliation
at the queue owner. Never use this preview as a live lock.

## Checks

From this directory run:

```sh
python -B -m unittest -v
node --test test_contracts.mjs
```

Install `company/requirements.txt` in a virtual environment before running the
Python suite. The [company workspace runbook](company/README.md) covers the
isolated sign-in preview, automated proof, and Fly.io test setup.
