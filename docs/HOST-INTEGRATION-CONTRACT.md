# RegOps and Reggraph integration contract (draft for discussion)

Status: proposal from the RegOps side. Items marked **Host to confirm** need an answer before either side builds.
Related document: `ROLES-AND-PERMISSIONS.md` (what each RegOps role can do).

## 1. Goal

Users sign in to Reggraph once and open RegOps from inside it without a second login. Reggraph owns identity,
organisations and which modules each organisation has. RegOps keeps its own tenants, roles enforcement and data, and
trusts Reggraph's signed statements about who the user is and which organisation they belong to.

## 2. Responsibilities

| Concern | Owner |
|---|---|
| Registration, passwords, MFA, account recovery | Reggraph |
| Organisations, users, which modules an organisation has | Reggraph |
| Which roles a user holds | Reggraph (supplied to RegOps at every sign-in) |
| Tenant data (customers, transactions, alerts, cases, reports), audit log, enforcing what each role may do | RegOps |
| Tenant lifecycle inside RegOps (created, active, suspended) | RegOps, driven by Reggraph's module setting |

RegOps will not store or ask for a password for these users.

## 3. Sign-in flow (OAuth 2.0 authorisation code with PKCE)

Reggraph acts as the authorisation server, RegOps as a confidential client.

```mermaid
sequenceDiagram
  participant U as User's browser
  participant R as Reggraph
  participant O as RegOps
  U->>R: Click RegOps in the Reggraph menu (already signed in)
  R->>U: Redirect to RegOps sign-in start
  U->>O: GET /auth/sso/login
  O->>U: Redirect to Reggraph /authorize (state, nonce, PKCE challenge)
  U->>R: Authorise (no prompt, session exists)
  R->>U: Redirect to RegOps callback with one-time code
  U->>O: GET /auth/sso/callback?code=...
  O->>R: POST /token (code, PKCE verifier, client secret)
  R->>O: ID token with identity, organisation and role claims
  O->>O: Verify token, find or create tenant and user, map roles
  O->>U: Session established, redirect to the console
```

Requirements on Reggraph:

- Authorisation code flow with PKCE (S256), state and nonce. The code is single use and expires within 60 seconds.
- Tokens signed with an asymmetric key (RS256 or ES256), with a published JWKS URL and key rotation.
- A registered redirect URI for RegOps. RegOps will accept no other.
- A token endpoint reachable from RegOps's servers. Claims are returned server to server, never in a URL.

## 4. Claims RegOps needs in the ID token

| Claim | Meaning | Rule |
|---|---|---|
| `iss`, `aud`, `exp`, `iat`, `nonce` | Standard OIDC | `aud` is the RegOps client id |
| `sub` | The user's id (for example `user_3728947t82347`) | Stable, unique, never reused |
| `org_id` | The organisation's id | One stable id per organisation (see question 1) |
| `org_name` | Display name | Used for the tenant name |
| `modules` | Modules enabled for the organisation, for example `["regops"]` | RegOps requires `regops` |
| `roles` | The user's roles for RegOps | Strings agreed in section 6 |
| `permissions` | Optional, finer-grained permissions | See `ROLES-AND-PERMISSIONS.md` section 5 |
| `email`, `email_verified` | Contact address | Display and notifications only; not the identity key |
| `name` | Full name | Display |
| `acr` or `amr` | How the user authenticated, including MFA | Lets RegOps skip its own MFA prompt |

RegOps identifies a person by (`iss`, `sub`), never by email, so a changed or reassigned email cannot hand someone
else's account to another person.

## 5. Organisations, modules and tenants

- One Reggraph organisation (`org_id`) is one RegOps tenant.
- A tenant is created the first time Reggraph tells RegOps about an organisation with the `regops` module. Two ways to
  do that, **Host to confirm**:
  1. On first sign-in: RegOps creates the tenant when the first user arrives with `modules` containing `regops`.
  2. Provisioning call: Reggraph calls a RegOps endpoint (proposed `POST /integration/orgs`, authenticated by a shared
     secret or signed request) when the module is switched on, passing `org_id` and `org_name`. RegOps returns the
     tenant id and the secret Reggraph or the bank's system will use to send transactions.
- If the module is switched off or the organisation is suspended, RegOps suspends the tenant. Users are refused at
  sign-in and data is kept. **Host to confirm** how long data is kept after the module is removed.
- The first user of a new tenant with an administrator role becomes its Tenant Admin. RegOps never grants a role the
  host did not send.

## 6. Roles

RegOps has five roles: Super Admin, Tenant Admin, Compliance Officer, Investigator, Viewer.

| Host role (to be supplied) | RegOps role |
|---|---|
| _host to fill in_ | Tenant Admin |
| _host to fill in_ | Compliance Officer |
| _host to fill in_ | Investigator |
| _host to fill in_ | Viewer |

- A user gets exactly one RegOps role. If the host sends several roles, RegOps uses the highest.
- A role the host sends that is not in this table gives no access.
- Roles are re-read at every sign-in and every token refresh, so a change at the host takes effect within 15 minutes.
- Super Admin belongs to the platform operator and is not assignable by an organisation.

## 7. Identity rules RegOps depends on

1. One person, one user id. RegOps requires two different people to submit and approve a case or report. Shared
   accounts, for example a user whose email is `info@...`, defeat that control.
2. A user id is never reused for another person.
3. The same person can belong to more than one organisation only if Reggraph asks them to choose one before redirecting
   to RegOps, so each token carries a single `org_id`.

## 8. Keeping access current

| Event at Reggraph | What RegOps needs |
|---|---|
| A user is disabled or removed | Access ends within 15 minutes. RegOps re-checks with Reggraph on every refresh. **Host to confirm** whether a user-info or introspection endpoint exists. A webhook to RegOps would make it immediate. |
| A role changes | Same as above. |
| A user signs out of Reggraph | Optional back-channel logout call to RegOps so its session ends too. |
| An organisation is suspended | Tenant suspended, as in section 5. |

## 9. How RegOps appears in the Reggraph screen

RegOps should open in its own browser tab, or on a subdomain of Reggraph's domain, not inside an embedded frame.
Embedded frames lose sign-in cookies in several browsers. **Host to confirm** which they intend.

## 10. Transaction data

Separate from sign-in. Banks' systems, or Reggraph on their behalf, send transactions to RegOps's signed webhook
(HMAC-SHA256 with a per-tenant secret) or an SFTP drop. The tenant's secret is issued at provisioning (section 5).

## 11. What RegOps will build

- `/auth/sso/login` and `/auth/sso/callback`, token verification against the JWKS, and the mapping of `org_id` to a tenant
  and `sub` to a user.
- A role-mapping table and a re-check of roles at refresh.
- Tenant creation or suspension from the module setting, and optionally the provisioning call in section 5.
- Hiding RegOps's own password, invitation and reset screens for these users.
- Platform operator login stays local, for emergencies.

## 12. What RegOps needs from Reggraph

1. A sandbox with at least two organisations, and users in each role.
2. Client id and secret for RegOps, the authorise, token, JWKS and user-info URLs, and the logout URL if any.
3. The exact role (and permission) strings.
4. Answers to the questions below.

## 13. Open questions

1. **Organisation id.** The diagram shows two ids for Wema Bank: `org_wemabank_fvsvbsyi` on a user and `org_gceiufgc7329879` on the organisation. Which is the stable identifier?
2. **Shared users.** User A is shown with `info@wemabank.com`. Is that a person or a shared mailbox? See section 7.
3. **Roles.** Where do roles live (on the user, the organisation, or both), and what are the strings?
4. **"Access".** The organisation record has "Access" and "Modules". What does Access mean?
5. **Module changes.** How does RegOps learn that a module was switched on or off: first sign-in, a provisioning call, or a webhook?
6. **Multiple organisations.** Can one user belong to several organisations? How is one chosen?
7. **Revocation.** Is there a user-info or introspection endpoint, or a webhook, for disabled users and changed roles?
8. **MFA.** Will Reggraph report how the user authenticated (`acr`/`amr`) so RegOps can rely on it?
9. **Screen.** New tab, subdomain, or something else?
10. **Retention.** How long should RegOps keep a tenant's data after its module is removed?
