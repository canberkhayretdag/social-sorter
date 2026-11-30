# Platforms

| Platform | Open this page | What is loaded |
|---|---|---|
| Instagram | `instagram.com/<user>`. The extension moves to the Reels tab itself. | Reels |
| X | `x.com/<user>` (Posts or Media tab) | The user's own posts: text, image, video. Reposts are skipped. |
| TikTok | `tiktok.com/@<user>` | Videos and photo posts |
| LinkedIn | `linkedin.com/in/<user>`. The extension moves to Activity › Posts itself. | The person's own posts: text, image, video. Reposts are skipped. |

## Instagram

- **Loading:** replays Instagram's own `ProfileReelsTabContentQuery` GraphQL request, 12 reels per page, with a 0.9 to 1.8 second pause between pages.
- **Details:** video file, audio track, first frame and caption come from one `/api/v1/media/{id}/info/` request per reel. These are only made when an export needs them, with 0.4 to 0.9 seconds between them.
- **Date:** taken from the timestamp inside the media id.
- Private accounts only work if you follow them.

## X

- **Loading:** replays X's own `UserOriginalsTimeline`, `UserTweets` or `UserMedia` GraphQL request, 20 posts per page.
- Video files and counts come with the list, so no extra requests are needed.
- X limits how deep a profile timeline goes, so very old posts may not show up.

## TikTok

- **Loading:** replays TikTok's own `/api/post/item_list/` request with a new cursor.
- Video files, covers and TikTok's own auto-captions (WebVTT) come with the list. Transcripts use those captions first, which is free.
- TikTok's CDN needs the tiktok.com cookies, so media is downloaded with your session.

## LinkedIn

LinkedIn works differently from the other three on purpose.

- **No requests of its own.** LinkedIn builds its pages with server components, and the counts aren't in a JSON response that could be replayed. Social Sorter scrolls the Activity page with a 2.5 to 4.5 second pause between steps, LinkedIn loads the next batch itself (about 10 posts per scroll, so 100 posts takes 40 to 50 seconds), and the extension reads the cards that are rendered.
- **Your own profile vs others.** LinkedIn only shows impressions to the author. On your own profile the panel opens in impressions mode: posts are ranked by impressions and engagement rate is per impression. On other profiles the primary metric is reactions. The panel detects this from the post-analytics links that only appear on your own posts. Some of your own cards may have no impressions (for example posts you reposted); those go to the bottom.
- **Post links.** Each card's `urn:li:activity` id is read from the data React keeps for the card. This is read-only and makes no request. If it isn't there, the `share`/`ugcPost` id from the translation widget or the boost link on your own posts is used. If none is found, the link opens the profile's Activity page instead of a broken post.
- **Numbers** are read as they appear on the card, in both Turkish ("2.425", "1,2B") and English ("2,425", "1.2K") formats. The date comes from the timestamp inside the post id.
- **No videos or transcripts.** LinkedIn streams video over HLS without a per-post file link, so those two buttons are hidden.

### LinkedIn and your account

LinkedIn's User Agreement doesn't allow automated access, and LinkedIn is known to restrict accounts it thinks are using automation tools. Social Sorter only reads what your browser already shows you and sends LinkedIn no requests of its own, but that doesn't make it approved by LinkedIn, and you use it at your own risk.

Use it mainly on your own profile, don't go through many profiles back to back, and use **Stop** on long runs.

The `chrome-extension://invalid/ net::ERR_FAILED` lines you may see in the console on LinkedIn come from LinkedIn's own scripts, not from this extension.
