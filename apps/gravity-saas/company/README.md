# Company workspaces

The company app is a separate entry point under the SaaS preview. Its local
mode uses fictional accounts and a fresh SQLite file. The hosted entry point
requires Fly.io, PostgreSQL and Supabase Auth. Neither loads the daily board's
files, routes, credentials, or fixtures.

## Local review

From `apps/gravity-saas`:

```sh
python -m pip install -r company/requirements.txt
python -B -m company.app demo --db /absolute/scratch/new-company-demo.sqlite
```

Open `http://127.0.0.1:18766` and sign in as `owner@alder.example` or
`owner@birch.example` with the code shown in the page. Accept the owner
invitation, then add `owen@alder.example`, `vera@alder.example`, or
`riley@birch.example` as an operator or viewer. Use separate browser contexts
to keep two sign-ins open. A fresh demo requires a new file name.

### Work board

Open **Work board** in a company. An owner can start a named project or use
a saved product when Product setup is installed. The product ID identifies
the board and its starting name is copied once. No repository settings are
sent to the board. Operators can plan sprints, claim work and run the test
worker. Owners choose the assignment mode and review results. Viewers can read.

Create a sprint and start it under **Manage sprints**. Move open tickets into
it and use the arrows to change their order. Automatic assignment starts the
first eligible open ticket when no worker is running or paused. It rechecks
on each committed change. Manual claims stay with their owner. By default a
dependency needs approval, including requirements inherited from a parent
epic. A ticket can explicitly release dependent work on submission instead.
Sending it back restores holds along the chain and pauses affected workers.

Owners can also assign an eligible ticket to a teammate who has joined as
an operator or owner. **My work** filters the current view by your email.
Only the assignee starts that ticket. An owner can interrupt and release it
if the assignee becomes unavailable.

The simulated worker makes a checklist from the ticket, notes and review
feedback. For a text deliverable, expand **Check a text result** in the
editor and enter up to eight phrases. **Check draft** tests for each phrase
as a substring, ignoring case and extra spaces. The check does not assess
meaning. A returned draft needs a change and a fresh check before review.
The owner can compare the two drafts. Interrupting, resuming and retrying
keep the same conversation and checked drafts. The worker runs locally
without executing the submitted text or calling a model. Reload the page to
see other users’ updates. A stale action never overwrites the latest version.

Other company tabs can read the same queue at
`GET /companies/<company>/work/<project>/tickets`. Use the board's `view`,
`sprint`, `state`, `priority`, `kind`, `owner`, `epic` and `q` filters.
Use the project ID with the ticket ID when linking back to the board through
`?ticket=W-1`. Reading a filtered list never dispatches work. Projects embeds
up to five current sprint, held or review tickets using the shared queue panel.
Each link opens the original ticket in its filtered view.

Run `python -B -m unittest -v` for the route, invitation, role, logout,
cache-header, worker and SQLite restore checks. Set `TEST_GE_POSTGRES` to a
fresh disposable loopback PostgreSQL database named `ge027_*` to rerun the
company and work board tests against real Postgres. The matrix creates
fixture companies and accounts in that database.

## Preview approvals

Run `python -B approval_demo.py --db /absolute/scratch/new-approvals.sqlite`
from `apps/gravity-saas`. Visit `http://127.0.0.1:18767` in separate browser
profiles for each fictional team member. Use the code shown locally. Enter
**Alder Works → Approvals**. This standalone demo seeds disposable product
settings and members. No machine, account, repository or destination is contacted.

1. As `owen@alder.example`, open **Northstar → Staging release**. Choose a file
   and build settings, then **Request approval**. The requester cannot sign.
2. As `iris@alder.example`, open the same release and choose **Approve release**.
   As `owner@alder.example`, check the file, destination and Iris's decision.
   Approve or decline. A release or archive always needs two different reviewers.
3. With both approvals in place, use **What should the worker try?** to change
   the file, settings, destination or project. **Run release check** blocks each
   mismatch. Use the original request once and choose **Test replay**. For a
   fresh approval try **Revoke this request** and **Test revoked access**.
4. Open **Edit rules** to set requester roles, machine, simulated account
   reference, review order and expiry. Pausing releases cancels earlier
   permissions for that action. Resuming requires a new request.
5. **Sandbox build** can run a check without a reviewer. Choose **Preview build**
   then **Run build check**. **Meridian** starts blocked. **Reset to deny all**
   restores that starting rule. On narrow screens expand **Approvals** to
   switch actions. Viewers can inspect decisions. Owners can download all audit
   events from **Audit trail**. A single row on screen can cover both the
   machine check and the user's action. The export keeps both event numbers.

Outside this lab, the company module reads code products from product setup
(GE-126), including environment overrides. Without ready bindings it denies
access. After a setup change an owner must review the rule and issue a new
reference. Use `python -B -m unittest -v test_approvals` for the failure,
rollback and concurrency cases. The product-route case runs when GE-126 is
installed.

## Hosted test setup

Use an existing, explicitly authorized test Fly app and dedicated Managed
Postgres database. The infrastructure owner must confirm the organization,
app, cluster and scope before any deployment. The Fly config is a template.
Copy it and replace the health check Host with the exact test app hostname.
Set the origin to the same HTTPS host with no trailing slash.

- Use a dedicated Supabase Auth project. Disable public signup and anonymous
  sign-in, enable email confirmation, configure SMTP and use `{{ .Token }}`
  in the Magic Link email template. The app uses email codes and requires a
  confirmed provider identity. The operator provisions verified test identities
  in Supabase. A company's owner controls its membership invitations in
  Gravity Engine. For a new recipient, the test operator first provisions the
  provider account after verifying the address through the approved onboarding
  process. The workspace invitation appears after the recipient signs in.
- Supply `DATABASE_URL`, `GE_COMPANY_ORIGIN`, `GE_COMPANY_SESSION_KEY`,
  `GE_SUPABASE_URL` and `GE_SUPABASE_KEY` as test app settings and secrets.
  Generate a separate random session key. Use the Supabase publishable key and
  the dedicated project's standard HTTPS URL. Keep credentials and provider
  tokens out of receipts. Clerk's backend SDK and Organizations offer another
  managed identity option. This module uses Supabase for identity and checks
  company membership itself on every request.
- From `apps/gravity-saas`, deploy with
  `fly deploy --app <verified-test-app> --config <rendered-config>`.
  The release command applies the schema. Check `/health` and both process
  groups. In the verified test app, run
  `python -m company.app provision "Alder Works" owner@example.test`
  for each test company, using addresses owned by the test team.
- In separate sessions, accept both owner invitations, invite teammates, and
  check role restrictions, file access, activity and completed file counts.
  A worker locks its next job and writes the result and activity in the same
  transaction. A failed transaction leaves the job pending for retry. Files
  are stored in PostgreSQL with their owning company. Browser responses use
  private, no-store, and there is no shared application cache.
- Verify a backup restore into a separate authorized test database or cluster.
  Fly Managed Postgres restore can create a separately billed cluster. Obtain
  that approval before running it. Point only an isolated test app at the
  restored database and give it a new session key. Confirm both companies can
  sign in again and check that memberships, files, activity, and completed
  jobs are present and private. Record application revision, deploy receipt,
  health checks, backup/restore IDs and the test results. The app backup
  contains company data and sessions but Supabase account recovery is separate.
  For a logical test backup, exclude session rows with
  `pg_dump --format=custom --exclude-table-data=sessions`. Test the dump using
  `pg_restore --exit-on-error` against a fresh database.

Supabase's [invite-only settings](https://supabase.com/docs/guides/auth/general-configuration),
[email sign-in instructions](https://supabase.com/docs/guides/auth/auth-email-passwordless),
and Fly's [deployment](https://fly.io/docs/reference/fly-launch/) and
[managed restore](https://docs.fly.io/flyctl/cmd/fly_mpg_restore/) references
describe the hosted prerequisites.
