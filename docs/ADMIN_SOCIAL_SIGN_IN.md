# Admin Google and Apple sign-in setup

This note covers the admin website only. It does not configure the companion
marketing site or the mobile app. Provider sign-in authenticates a Firebase
identity; it never enrolls an administrator. The API continues to verify the
Firebase ID token and check the configured owner UID or current database grant
on every protected request. Grant and revoke actions remain owner-controlled.

## Firebase and provider setup

Use the existing BeerPassport Firebase project and web app. Keep Email/Password
enabled. In Authentication → Settings → Authorized domains, add
`admin.beer-passport.com` and any exact preview hostname approved for testing.
The domain entries are hostnames without a scheme or path.

In Authentication → Sign-in method, enable Google, set the project support
email, and use the existing Google Cloud Web application OAuth client for this
project. Verify that this is the client selected by Firebase and that its
authorized JavaScript origins include `https://beerpassport-b31d8.firebaseapp.com`.
Its authorized redirect URIs must include
`https://beerpassport-b31d8.firebaseapp.com/__/auth/handler` exactly. That
callback is on the Firebase auth domain. The production admin hostname belongs
in Firebase's Authorized domains for the popup. Check the OAuth consent
screen's audience and test-user settings if Google denies access to the chooser.
Provider settings apply to the Firebase project, including any other clients
using that project. Coordinate the production settings change with the owner.

For Apple, configure the Apple Services ID, associated primary App ID, Team
ID, Key ID, and private key in the Firebase provider console. Apple requires a
Services ID for this web flow.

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

For Apple, register Firebase's exact OAuth redirect URI shown in the Firebase
Apple provider setup as the return URL for `<APPLE_SERVICES_ID>` in Apple
Developer configuration. The URI uses the configured Firebase auth domain and
the Firebase handler path `/__/auth/handler`; copy the exact console value,
including scheme and hostname. Add the applicable domain to Apple's domain and
return-URL configuration as requested by Apple. Firebase's authorized-domain
setting and Apple's return-URL setting are separate requirements.

The implementation uses Firebase Auth popups. Copy the registered web app's
Firebase values into the Netlify build variables `REACT_APP_API_KEY`,
`REACT_APP_AUTH_DOMAIN`, `REACT_APP_PROJECT_ID`, `REACT_APP_APP_ID`,
`REACT_APP_STORAGE_BUCKET`, and `REACT_APP_MESSAGE_SENDER_ID`.
`REACT_APP_MEASUREMENT_ID` is optional. Set `REACT_APP_ADMIN_API_URL` to
the matching admin API and leave `REACT_APP_USE_AUTH_EMULATOR` unset in
production. The Google OAuth client configuration belongs in Firebase. Keep
OAuth client secrets, Apple private keys, service-account material, and server
credentials out of build variables and source control.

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

### Link Google to the existing owner

1. Confirm the existing UID using the owner-only `/admin/accounts` response
   and locate that exact UID under Firebase Authentication → Users. The verified
   production owner record has only the Email provider.
2. Once the provider, domain and linking UI are available, have the owner sign
   in with their existing email and password. Open **Admin Accounts → Owner
   sign-in → Link Google account** before using Google from the signed-out
   screen for the first time. The site checks that the Firebase session UID
   matches the owner UID returned by the API.
3. Have the owner personally choose and authenticate to their intended account
   in the Google chooser. Firebase links the Google credential to the current
   owner UID. The application never matches an email to select the Firebase
   account or carries a credential forward from a failed sign-in.
4. Verify in Firebase that the original UID now shows both Email and Google.
   Sign out, use **Continue with Google** in Chrome incognito, and confirm
   `/admin/session` returns `owner` and the owner-only page is reachable.
   Retest password sign-in and authorization denial with an existing,
   approved non-admin test account.

If Firebase says the credential is already in use, stop and verify the Google
provider's Firebase record and UID. Preserve both records until the owner
resolves the conflict. Changing `ADMIN_OWNER_UID`, granting a second UID, or
merging accounts by email would bypass the verified linking flow.

## Production verification

On 2026-12-04, Chrome incognito displayed a generic error on **Continue with
Google** before the chooser. The deployed Firebase configuration resolved to
the expected project, but its authorized-domain list omitted
`admin.beer-passport.com` and the Google provider had no Firebase configuration.
The existing Google Cloud web client already had the Firebase JavaScript
origin and exact callback. The Netlify variable list omitted `REACT_APP_APP_ID`.
Restore the ID from the registered Firebase web app for the next approved
build. The live API returned `owner` for the existing session, and the
owner-only response matched the Firebase Email account by UID.

The Google popup, owner link, and Google re-login still need a live check after
the provider and production hostname are configured and the linking UI is
released.
