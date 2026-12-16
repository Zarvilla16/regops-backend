# Obligrid Identity sign-in (backend)

RegOps signs users in through Obligrid Identity (OpenID Connect, authorization code + PKCE). The API is the
backend-for-frontend: it holds the client secret and every token; the browser only holds two HttpOnly cookies.
Without `OIDC_ISSUER` the API keeps the legacy password login, so this can be rolled out and tested alongside it.

## Endpoints

| Method and path | Purpose |
|---|---|
| `GET /auth/sso/status` | `{ enabled }`, so the console knows whether to show the Identity button |
| `POST /auth/sso/login` | Starts sign-in. Returns `{ authorizeUrl }`, sets the `regops_login` cookie |
| `POST /auth/sso/callback` | Body `{ code, state, iss }`. Verifies, binds the organization, sets the `regops_sid` cookie, 204 |
| `GET /auth/sso/session` | The signed-in user, or 401 |
| `POST /auth/sso/logout` | Revokes at Identity, clears the session, returns `{ logoutUrl }` |
| `PATCH /tenants/:id/identity-org` | Super Admin: bind or unbind the Identity organization of a tenant |

Every other route is unchanged. A valid session cookie is resolved in `TenantContextMiddleware` to the same
`AuthUserContext` a Bearer token produces, so guards, role checks and row-level security work as before.
Cookie-authenticated writes require an `X-Requested-With` header and an allowed `Origin` (CORS_ORIGINS).

## Environment (api service)

| Variable | Notes |
|---|---|
| `OIDC_ISSUER` | Identity issuer URL. Unset = Identity sign-in off |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | From the Identity team. Secret is backend only; keep it in Railway variables, never in git |
| `OIDC_AUDIENCE` | `urn:obligrid:monitoring-api` |
| `OIDC_PLATFORM_ORG_ID` | The platform operator's organization (`orgn_...`). `SUPER_ADMIN` is honoured only from this organization, because organization admins grant roles in Identity and a Super Admin can act as any tenant. Unset = no Identity user is a Super Admin |
| `OIDC_REDIRECT_URI` | Defaults to `{FRONTEND_URL}/auth/callback`. Must be registered at Identity exactly |
| `OIDC_POST_LOGOUT_URI` | Defaults to `{FRONTEND_URL}/signed-out`. Must be registered at Identity exactly |
| `SESSION_ENCRYPTION_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`). Encrypts stored tokens, keys the cookie digests |
| `SESSION_COOKIE_SAMESITE` | `lax` (default) when the browser reaches the API through the console's own domain; `none` only for a cross-site setup |
| `SESSION_IDLE_MINUTES` | Idle timeout, default 480. Sessions also end after 24 h |

## Onboarding a customer (hosted multi-tenant)

1. Identity team: enable Monitoring for the customer's organization.
2. Super Admin: create the tenant (`POST /tenants`, optionally with `identityOrgId`) or bind an existing one with
   `PATCH /tenants/:id/identity-org { "identityOrgId": "orgn_..." }`.
3. Users sign in. Roles come from the token (`SUPER_ADMIN`, `TENANT_ADMIN`, `COMPLIANCE_OFFICER`, `INVESTIGATOR`,
   `VIEWER`); unknown roles give no access. A role change, suspension or sign-out at Identity takes effect at the next
   refresh (about 5 minutes).

A token whose organization has no binding is rejected with 403 `ORG_NOT_BOUND` before any tenant database
context is opened. A tenant is never created on login.

## Users

The local `user` row is keyed by Identity's `sub` (unique per tenant). On first sign-in an existing legacy row with the
same verified email in that tenant is adopted; otherwise a row is created. Role and name follow Identity on every sign-in
and refresh. Identity-managed rows get a random password hash so the legacy login can never match them.

## Not done yet

- The console pages (`/auth/callback`, `/signed-out`, sign-in button) and routing its API calls through its own origin.
- Removing the legacy password, MFA, invite and reset flows, and the invite screens, once Identity login is proven.
- Per-action MFA step-up checks (`acr` / `mfa_time`) for sensitive actions.
