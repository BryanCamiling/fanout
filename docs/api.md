# REST API

For n8n, Make, Zapier or your own scripts. Create a key under Settings → API keys. A key belongs to one workspace and can create, read and delete that workspace's posts.

```
Authorization: Bearer fo_xxxxxxxxxxxxxxxx
```

Base URL: `<APP_URL>/api/v1`. Errors come back as `{ "error": { "message": "...", "details": ["..."] } }`.

## List channels

```
GET /api/v1/channels
```

Returns the ids you pass as `channel_ids` when creating a post.

```json
{ "data": [{ "id": "…", "provider": "linkedin", "name": "Acme", "handle": null, "status": "active" }] }
```

## Create a post

```
POST /api/v1/posts
Content-Type: application/json
```

| Field | Type | Notes |
| --- | --- | --- |
| `content` | string | The post text. |
| `channel_ids` | string[] | From `GET /channels`. Required unless `draft` is true. |
| `scheduled_at` | ISO 8601 string | Leave out to publish right away. |
| `draft` | boolean | Save without publishing. |
| `media_ids` | string[] | From `POST /media`, in display order. |
| `title` | string | Used as the YouTube title. |
| `overrides` | object | Different text per channel: `{ "<channel_id>": "text" }`. |

```bash
curl -X POST "$APP_URL/api/v1/posts" \
  -H "Authorization: Bearer $FANOUT_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "content": "We just shipped scheduling.",
    "channel_ids": ["<channel-id>"],
    "scheduled_at": "2027-01-15T09:00:00+08:00"
  }'
```

The response is `201` with the post and one entry in `post_targets` per channel. If the text or media breaks a platform's rules, you get `422` and the reasons in `details`, and nothing is saved.

## Read posts

```
GET /api/v1/posts?status=scheduled&limit=50
GET /api/v1/posts/<id>
```

`status` is one of `draft`, `scheduled`, `publishing`, `published`, `partial`, `failed`. Each target carries its own `status`, `external_url` once live, and `error` if it failed.

## Delete a post

```
DELETE /api/v1/posts/<id>
```

Works for drafts and scheduled posts. Returns `409` once publishing has started.

## Upload media

Uploads go straight to storage in two steps, so serverless request-size limits do not apply.

1. Register the file:

```bash
curl -X POST "$APP_URL/api/v1/media" \
  -H "Authorization: Bearer $FANOUT_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "mime_type": "image/jpeg", "size_bytes": 482113, "alt_text": "Team photo" }'
```

2. `PUT` the bytes to `data.upload.url` with the `Content-Type` header it returns:

```bash
curl -X PUT "<data.upload.url>" -H "Content-Type: image/jpeg" --data-binary @photo.jpg
```

Then pass `data.id` in `media_ids`. The upload URL is single-use and short-lived. If the file never arrives, publishing fails with a clear storage error.

## In n8n

Use an HTTP Request node with Header Auth (`Authorization` = `Bearer fo_…`). A typical flow is: your trigger → build the text → `POST /api/v1/posts` → optionally poll `GET /api/v1/posts/<id>` until `status` is `published`.
