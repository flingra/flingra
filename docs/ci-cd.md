# CI/CD

The GitHub Actions workflow in `.github/workflows/ci-cd.yml` runs frontend and
backend checks for pull requests targeting `main` and pushes to `main`:

- Frontend: `npm ci`, `npm run lint`, and `npm run build` in `frontend/`.
- Backend: install `backend/.[test]` with Python 3.12 and run
  `python -m pytest -q backend/tests`.

Production deployment hooks are triggered only after the matching checks pass
on a push to `main`. Pull requests and manually dispatched runs do not deploy.
The deployment steps are skipped when their hook secrets are not configured.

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
