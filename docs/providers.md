# Connecting each platform

Every platform needs its own developer app. Fanout never ships shared credentials: you create the app, paste its keys into the environment, and register Fanout's redirect URL in the platform's console.

The redirect URL always has this shape (the Channels page prints the exact value for your instance):

```
<APP_URL>/api/oauth/<provider>/callback
```

where `<provider>` is one of `facebook`, `instagram`, `linkedin`, `x`, `tiktok`, `youtube`.

Platform rules change often. Treat the review and quota notes below as a starting point and confirm them in each console.

## What to expect before you start

| Platform | Works right away for | Needs review or payment for |
| --- | --- | --- |
| Facebook Pages | People with a role on your Meta app | Anyone else (App Review, business verification) |
| Instagram | People with a role on your Meta app | Anyone else (same review) |
| LinkedIn profile | Any member, once "Share on LinkedIn" is added | Company pages (Community Management API approval) |
| X | Your app's users | Posting volume, per X's current API pricing |
| TikTok | Private (only-me) posts | Public posts (TikTok audit) |
| YouTube | Test users on your consent screen | Public uploads from a production app (verification and API audit) |

## Meta: Facebook Pages and Instagram

One Meta app serves both.

1. Create an app at developers.facebook.com (type: Business).
2. Add Facebook Login for Business (or Facebook Login) and register both redirect URLs: `.../api/oauth/facebook/callback` and `.../api/oauth/instagram/callback`.
3. Set `META_APP_ID` and `META_APP_SECRET`.

Permissions requested:

- Facebook: `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `business_management`
- Instagram: `pages_show_list`, `pages_read_engagement`, `business_management`, `instagram_basic`, `instagram_content_publish`

Notes:

- Instagram accounts must be Business or Creator accounts linked to a Facebook Page. Fanout finds them through the Pages you grant.
- Until the app passes App Review with advanced access, it only works for people who hold a role on the app. Posts made by an app in development mode may also be visible only to those people. Check this before a client demo.
- Instagram's API accepts JPEG images only and requires media on every post. Fanout hands Instagram a signed, time-limited URL to fetch each file.
- `META_GRAPH_VERSION` defaults to `v26.0`. Meta retires versions roughly two years after release.

## LinkedIn

1. Create an app at linkedin.com/developers and attach it to a company page.
2. Add the products "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn".
3. Register `.../api/oauth/linkedin/callback`. Set `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET`.

That is enough to post to personal profiles (`openid profile w_member_social`).

Company pages need the Community Management API, which LinkedIn approves per app and may require to live on its own app. Once you have it, set `LINKEDIN_ENABLE_ORGANIZATIONS=true`. Fanout then also requests `w_organization_social rw_organization_admin` and connects every page the member administers.

Notes:

- LinkedIn access tokens last about 60 days. Refresh tokens are only issued to some apps. Without one, the channel shows "reconnect needed" when the token expires.
- `LINKEDIN_API_VERSION` (default `202608`) is sent as the `LinkedIn-Version` header. LinkedIn retires each monthly version after about a year, so bump it when requests start failing with a version error.

## X

1. Create a project and app at developer.x.com.
2. Under user authentication settings, enable OAuth 2.0, choose "Web App" (a confidential client), and register `.../api/oauth/x/callback`.
3. Set `X_CLIENT_ID` and `X_CLIENT_SECRET` (the OAuth 2.0 client ID and secret, not the API key pair).

Scopes requested: `tweet.read tweet.write users.read media.write offline.access`.

Notes:

- Posting through the API is subject to X's current pricing and limits. Check the developer portal for what your plan allows.
- X rotates refresh tokens on every use. Fanout stores the new one each time. If a refresh is ever lost mid-flight the channel asks to be reconnected.
- Fanout counts characters the way X does (links count as 23, emoji as 2) and enforces 280.

## TikTok

1. Create an app at developers.tiktok.com.
2. Add Login Kit and the Content Posting API, and turn on Direct Post.
3. Register `.../api/oauth/tiktok/callback`. Set `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET`.

Scopes requested: `user.info.basic,video.publish`.

Notes:

- Until TikTok audits the app, posts can only be private. Fanout defaults to `SELF_ONLY` for that reason. After approval, set `TIKTOK_DEFAULT_PRIVACY=PUBLIC_TO_EVERYONE`.
- TikTok's content sharing guidelines say Direct Post is for tools that serve authentic creators, and list an internal utility for uploading to accounts you or your team manage as not acceptable. Read those guidelines before applying for the audit, because an agency-only tool may not pass.
- Fanout posts one video per TikTok post. Photo posts are not supported yet: TikTok only pulls photos from a verified domain.

## YouTube

1. Create a Google Cloud project and enable "YouTube Data API v3".
2. Configure the OAuth consent screen and add yourself as a test user.
3. Create an OAuth client (type: Web application) with redirect URL `.../api/oauth/youtube/callback`.
4. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

Scopes requested: `youtube.upload` and `youtube.readonly`.

Notes:

- The upload scope is sensitive. Apps in testing are limited to listed test users, and Google may lock uploads from unverified API projects to private until the project passes an audit.
- Uploads draw heavily on the API's daily quota. Check the quota page before planning volume.
- The title comes from the composer's title field, or the first line of the post. `YOUTUBE_DEFAULT_PRIVACY` sets the visibility (`public`, `unlisted` or `private`).
