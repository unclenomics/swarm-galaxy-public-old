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

## Fleet simulation

Start the [local company demo](company/README.md#local-review) with Python 3.12+
and a fresh SQLite file. Accept an owner invitation, open **Fleet** in the
workspace and choose **Load test fleet** or **Add machine**. Fleet only stores
test inventory and simulates placement. It never enrolls a device, opens a
folder, records from a camera or runs vendor tools.

Owners edit machines and availability. Owners and operators can place work,
cancel queued requests, finish or extend a lease and check expired leases.
Viewers can inspect placement and history. The example fleet and **Simulate
expiry** are available only in the loopback demo.

Try turning off a leased slot. Its work keeps its resources until it finishes
or expires. Place another request, disconnect its machine, simulate low RAM
on the remaining PC and try a third placement. The queue explains each
constraint. Restore capacity to retry waiting work. **Check leases** or any
successful Fleet change recovers expired leases and retries eligible requests
in submission order. There is no background timer. Each new lease gets its own
token, so late completion or renewal of an old lease leaves the new one intact.

For work spanning multiple pools, one machine shares its RAM, disk and single
camera across every slot. **Keep idle** reserves that many free enabled slots.
With product setup installed, owners can start a machine draft from the same
company’s saved environment pools (including overrides), the largest matching
pool’s slot count and bound folder aliases. This is a one-time suggestion.
Check the machine limits before saving. Fleet stores no product checkout paths
and works independently when the optional `product_settings` table is absent.
When combining the two extensions, retain both schema entries in
`company/store.py` and both workspace links and styles.

### Repeatable review gallery

From `apps/gravity-saas` with the company requirements installed, use a fresh
output directory outside the checkout. Playwright is only needed for evidence.

```sh
python -m pip install playwright
python -m playwright install chromium
python -B -m evidence.fleet_gallery --out /absolute/scratch/fleet-review --record
```

Omit `--record` for screenshots alone. Use `--channel msedge` or `--channel chrome`
for an installed browser. The script creates and removes its own loopback demo
and database, signs in before recording and checks each result. It saves eight
large PNGs, a compact view and a magnified detail. Recording adds `fleet.webm`
at 1440 × 1000 with 1.8-second holds. Review captures before sharing.

## Checks

From this directory run:

```sh
python -B -m unittest -v
node --test test_contracts.mjs
```

Install `company/requirements.txt` in a virtual environment before running the
Python suite. The [company workspace runbook](company/README.md) covers the
isolated sign-in preview, automated proof, and Fly.io test setup.
