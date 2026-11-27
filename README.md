# Content Agent

AI social media manager that runs by itself:
- **Plans 30 posts a month**: tips, offers, festivals, engagement posts, with no repeats
- **Writes captions**: hook, body, call to action and hashtags, in English + Hinglish
- **Makes an image** for every post (OpenAI image model)
- **Schedules itself**: publishes to Instagram + Facebook daily at `POST_TIME`, and plans next month on the 25th

**Stack:** Node.js + Fastify, OpenAI, MySQL, Meta Graph API.

## Setup
1. `npm i`
2. Create a MySQL DB and import `schema.sql`
3. `cp .env.example .env` and fill in your brand info and keys
4. Run it behind nginx with SSL. `PUBLIC_HOST` must be public HTTPS, because Instagram downloads images from `/media/...`
5. **Meta:** Instagram **Business/Creator** account linked to your Facebook Page. Create a Meta app and get a long-lived **Page access token** with
   `pages_manage_posts`, `pages_read_engagement`, `instagram_basic`, `instagram_content_publish`

On first start it plans the rest of the current month automatically.

## Keep it running (pm2)
```bash
npm i -g pm2
pm2 start server.js --name content-agent
pm2 save && pm2 startup
```

## Review / edit posts (optional)
```bash
# see this month's plan (captions + image previews)
curl -H "x-admin-key: KEY" https://HOST/posts?month=2026-12

# edit a caption or time before it goes out
curl -X PATCH -H "x-admin-key: KEY" -H "content-type: application/json" \
  -d '{"caption":"New caption","scheduled_at":"2026-12-05 18:30:00"}' https://HOST/posts/12

# pause a post
curl -X PATCH -H "x-admin-key: KEY" -H "content-type: application/json" -d '{"status":"failed"}' https://HOST/posts/12

# throw away a month's unposted plan and regenerate it
curl -X POST -H "x-admin-key: KEY" -H "content-type: application/json" -d '{"month":"2026-12"}' https://HOST/plan
```

## Notes
- Images are made up to 24 h before posting, so you can preview them.
- A failed post is retried up to 3 times. Posts missed by more than 12 h (e.g. server down) are skipped, not spammed.
- If one platform succeeds and the other fails, a retry won't double-post.
