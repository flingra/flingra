# CI/CD

The GitHub Actions workflow in `.github/workflows/ci-cd.yml` runs frontend and
backend checks for pull requests targeting `main` or `test` and pushes to either
branch:

- Frontend: `npm ci`, `npm run lint`, and `npm run build` in `frontend/`.
- Backend: install `backend/.[test]` with Python 3.12 and run
  `python -m pytest -q backend/tests`.

Production deployment hooks are triggered only after the matching checks pass
on a push to `main`. Test deployment hooks are triggered only after the matching
checks pass on a push to `test`. Pull requests and manually dispatched runs do
not deploy. Each deployment is skipped when its hook secret is not configured.

## Configure production deployments

Create deploy hooks in the existing provider projects, then add them under
**GitHub repository → Settings → Secrets and variables → Actions**:

| GitHub Actions secret | Provider service |
| --- | --- |
| `VERCEL_DEPLOY_HOOK_URL` | Frontend production project in Vercel |
| `RENDER_API_DEPLOY_HOOK_URL` | Main API service in Render |
| `RENDER_POLLING_DEPLOY_HOOK_URL` | Polling service in Render (optional) |
| `RENDER_WORKER_DEPLOY_HOOK_URL` | Background worker in Render (optional) |

Only configure hooks for services that should deploy from this workflow. If
using these hooks, disable automatic production deploys from the provider's Git
integration to avoid duplicate deployments. Without hooks, the checks still run
but GitHub Actions does not deploy; provider-native deployment settings remain
unchanged.

Deploy hooks are secrets: keep their URLs in GitHub Actions secrets and never
commit them to the repository. A successful hook request means the provider
accepted the deployment request; check Vercel or Render for the final deploy
result and health status.

## Configure test deployments

Create separate test/staging services in Vercel and Render, configured to deploy
the `test` branch and using isolated environment variables, databases, storage,
and provider credentials. Add their deploy hooks under **GitHub repository →
Settings → Secrets and variables → Actions**:

| GitHub Actions secret | Provider service |
| --- | --- |
| `VERCEL_TEST_DEPLOY_HOOK_URL` | Frontend test/staging project in Vercel |
| `RENDER_TEST_API_DEPLOY_HOOK_URL` | Test/staging API service in Render |
| `RENDER_TEST_POLLING_DEPLOY_HOOK_URL` | Test/staging polling service in Render (optional) |
| `RENDER_TEST_WORKER_DEPLOY_HOOK_URL` | Test/staging background worker in Render (optional) |

Do not point these secrets at production services. Disable automatic test-branch
deploys in provider Git integrations when using these hooks to avoid duplicate
deployments. The `main` hooks remain unchanged and are never called for a push
to `test`; production promotion remains a merge to `main` after staging review.
