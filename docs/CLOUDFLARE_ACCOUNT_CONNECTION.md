# Connecting a Cloudflare account to ExamShield

This guide describes the intended user experience. The in-app connection flow is not implemented yet.

## Before you start

- You need a Cloudflare account only if you are creating a personal workspace or administering an institution workspace.
- Teachers joining an existing institution workspace do **not** need a Cloudflare account.
- ExamShield will never ask for your Cloudflare password, Global API Key or a broad API token.
- You will be redirected to Cloudflare's own authorization page. Check the application name and requested permissions before approving.

## Personal teacher: connect your own account

1. Sign in to ExamShield with Google.
2. Select **Create personal workspace**.
3. Select **Connect Cloudflare account**.
4. Review the Cloudflare consent screen and select the Cloudflare account that should own your ExamShield resources.
5. Review the requested permissions and authorize only if they match the ExamShield resource-management purpose.
6. Return to ExamShield and wait while it creates and checks your personal Worker and database.
7. When setup reports **Ready**, continue to Teacher Studio.

Your account connection is remembered server-side. Returning to ExamShield should take you directly to your workspace while your Google session and Cloudflare authorization remain valid.

## Institution administrator: connect the institution account

1. Sign in to ExamShield with Google.
2. Select **Create institution workspace** and enter the institution's name.
3. Select **Connect institution Cloudflare account**.
4. On Cloudflare's authorization page, select the account owned/managed by the institution. Do not connect a personal account unless that is intentionally the institution's designated account.
5. Review the requested permissions and authorize.
6. Wait for ExamShield to provision and health-check the institution's Worker and database.
7. Open **Manage teachers** and generate an individual invitation code for each teacher.
8. Share each code privately with its intended teacher.

The institution's Cloudflare connection is owned by the institution workspace. It is not shared as a Cloudflare login or password.

## Teacher: join an institution using an invitation code

1. Open ExamShield and sign in with your Google account.
2. Choose **Join an institution**.
3. Enter the invitation code given to you by the institution administrator.
4. Once the code is accepted, the institution workspace appears in your workspace list.
5. Open it and use Teacher Studio.

You do not need a Cloudflare account, Cloudflare password, API token or separate Cloudflare setup. The institution administrator has already connected and provisioned the institution's infrastructure.

## Returning users and account changes

- ExamShield should automatically find your existing workspaces after Google sign-in.
- If you belong to multiple workspaces, choose the workspace you intend to use.
- If a Cloudflare authorization is revoked or expires, an owner/admin must reconnect the account before provisioning or management operations can continue.
- Disconnecting a Cloudflare account must not silently delete the Worker, database or exam records. Resource deletion and export are separate, explicit actions.
- A teacher removed from an institution loses access to that institution workspace even if they still have an old link.

## What the Cloudflare authorization means

Cloudflare's consent screen shows the application identity, publisher domain, account selection and requested permissions. Cloudflare users can review and revoke an application's authorization from their Cloudflare dashboard. An account administrator can also restrict new public OAuth app access.

ExamShield uses Cloudflare OAuth as the supported authorization mechanism. The authorization code and tokens are handled by the server; the browser must never receive the Cloudflare token.

## Implementation status

This is the planned onboarding contract, not a claim that the complete onboarding flow is live. The control plane contains server-side Google OIDC/session endpoints and the first Cloudflare OAuth account-linking endpoints; see [Google authentication and control-plane sessions](GOOGLE_AUTHENTICATION.md) and [Cloudflare OAuth implementation](CLOUDFLARE_OAUTH_IMPLEMENTATION.md). Frontend sign-in/workspace/account-selection UI, invitation redemption, token refresh/revocation lifecycle, provisioning and tenant UI still need implementation and testing. Initial authenticated `GET/POST /api/tenants` workspace APIs are available in the control plane. No real Google or Cloudflare credentials have been configured and no live OAuth login has been performed.

## Official Cloudflare references

- [Create your OAuth client](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/)
- [Integrate your OAuth client with Cloudflare](https://developers.cloudflare.com/fundamentals/oauth/integrate-with-cloudflare/)
- [Authorizing an application](https://developers.cloudflare.com/fundamentals/oauth/authorizing-an-application/)

Cloudflare's current documentation specifies the authorization-code flow for self-managed OAuth clients. A server-side application uses a client secret; PKCE is required for public browser/mobile clients and is optional for server-side clients. Public OAuth clients require verified publisher-domain ownership, and making a client public is permanent. The exact minimum scopes for Worker and D1 provisioning must be confirmed against Cloudflare's current OAuth scope catalogue before the production OAuth client is registered.
