# Admin Google and Apple sign-in setup

This note covers the admin website only. It does not configure the companion
marketing site or the mobile app. Provider sign-in authenticates a Firebase
identity; it never enrolls an administrator. The API continues to verify the
Firebase ID token and check the configured owner UID or current database grant
on every protected request. Grant and revoke actions remain owner-controlled.

## Firebase and provider setup

Use the existing Firebase project and web app. In Firebase Authentication,
enable the Google and Apple providers for the intended project. Keep existing
Email/Password enabled. Verify the project's existing web OAuth consent/support
details, and configure Google OAuth using the provider's supported web client
configuration in Firebase. For Apple, configure the Apple Services ID,
associated primary App ID, Team ID, Key ID, and private key in the Firebase
provider console. Apple requires a Services ID for this web flow.

Use placeholders in setup records and secret managers; do not commit actual
values:

- Firebase project: `<FIREBASE_PROJECT_ID>`
- Firebase web app ID and web config: `<FIREBASE_WEB_APP_ID>`,
  `<FIREBASE_WEB_API_KEY>`, `<FIREBASE_AUTH_DOMAIN>`
- Google OAuth web client ID and client secret: `<GOOGLE_WEB_CLIENT_ID>`,
  `<GOOGLE_WEB_CLIENT_SECRET>` (enter provider configuration in the Firebase
  console; never put the client secret in this frontend)
- Apple identifiers: `<APPLE_TEAM_ID>`, `<APPLE_KEY_ID>`,
  `<APPLE_PRIMARY_APP_ID>`, `<APPLE_SERVICES_ID>`, and the private key stored
  only in the Firebase/provider secret configuration
- Admin origins: `<ADMIN_PREVIEW_ORIGIN>`, `<ADMIN_PRODUCTION_ORIGIN>`

In Firebase Authentication settings, add each exact admin preview and
production hostname to Authorized domains. Add any separate preview hostname
used by a deployment before testing that preview. Do not broadly authorize
unrelated marketing-site domains.

For Apple, register Firebase's exact OAuth redirect URI shown in the Firebase
Apple provider setup as the return URL for `<APPLE_SERVICES_ID>` in Apple
Developer configuration. The URI uses the configured Firebase auth domain and
the Firebase handler path `/__/auth/handler`; copy the exact console value,
including scheme and hostname. Add the applicable domain to Apple's domain and
return-URL configuration as requested by Apple. Firebase's authorized-domain
setting and Apple's return-URL setting are separate requirements.

The implementation uses Firebase Auth popup flows. Keep the admin app's
existing Firebase web configuration in its current `REACT_APP_*` build
variables, which are public Firebase client configuration, not credentials.
Do not add OAuth client secrets, Apple private keys, service-account material,
or server credentials to client code, Netlify `VITE_*` variables, or source
control. No companion-site sign-in or mobile-app changes are part of this work.

## Owner-controlled access and enrollment

Provider sign-in can create or identify a Firebase Auth user, but the UI then
calls `/admin/session`; the server must authorize the UID as the configured
owner or find a current `admin_access_grants` row. A denial is not worked
around in the browser. Every later protected API request repeats the server
authorization check. The admin accounts flow remains owner-only. There is no
public admin signup or self-grant flow.

The owner can grant access only to an enabled, email-verified Firebase user
with a matching app profile, using the existing owner-controlled grant flow.
Provider-created identities without that profile/grant remain denied until
they are enrolled through that existing process.

## Verification record

Automated checks run for this change:

- Client login and layout tests: 12 passed, 0 failed. These cover owner-authorized
  mocked Google/Apple/email login, an API 403 for a signed-in account without a
  grant, provider cancellation/failure, safe error text, the quiet initial
  signed-out state, logout returning to the login screen, and successful
  credential login.
- Client production build: passed. CRA reported that its bundled
  `caniuse-lite` database is outdated; the build completed successfully.
- Server TypeScript build: passed.
- Server Firebase/admin-token middleware tests: 9 passed, 0 failed, including
  denial without current access, stale-grant revocation, and fail-closed access
  store behavior.
- A route-level regression test was added for denying an ungranted Firebase UID
  before both a protected catalog read and a protected discovery action. It
  could not execute in the sandbox: Supertest's ephemeral listener failed with
  `listen EPERM: operation not permitted 0.0.0.0`. This exact route test should
  run in CI or an environment that permits local listeners.

Live provider-console and Firebase-backed preview checks remain outstanding:
Google and Apple popup success, real provider cancellation/failure, email login,
logout/re-login, and a real ungranted account being denied protected data and
actions. They require configured provider credentials and an owner-approved
preview account. No production provider configuration or production account
was changed by this change.
