# Features

## The panel

| Control | What it does |
|---|---|
| **Load & sort** / **Reload** | Loads every post on the profile. Nothing is requested before you press it. |
| **Stop** | Stops loading or the current export. What was loaded so far stays. |
| **Sort by** | The metric to rank by. The options depend on the platform (see below). |
| **↓ High to low** | Flips the order. |
| **Type** | All, Video, Image or Text (X, TikTok and LinkedIn). |
| **Period** | All time, or the last 7, 30, 90 or 365 days. |
| **Export** | How many posts the export buttons use, from the top of the current order. |

The stats line shows how many posts match, the median, the average and the top value of the primary metric.

Each card shows its rank, the primary metric, the other counts, the engagement rate, the date and the duration. Posts that did at least twice the median get a badge such as `3.4x`. Clicking a card opens the post.

### Sort options per platform

| Platform | Options |
|---|---|
| Instagram | Views, Likes, Comments, Engagement rate, Date |
| X | Views, Likes, Reposts, Replies, Bookmarks, Quotes, Engagement rate, Date |
| TikTok | Views, Likes, Comments, Shares, Saves, Engagement rate, Date |
| LinkedIn (your own profile) | Impressions, Reactions, Comments, Reposts, Engagement rate, Total engagement, Date |
| LinkedIn (other profiles) | Reactions, Comments, Reposts, Total engagement, Date |

Engagement rate is (likes + comments + shares) ÷ views. On your own LinkedIn profile it is (reactions + comments + reposts) ÷ impressions.

## Exports

All exports follow the order, filters and scope that are on screen.

### List (CSV)

One row per post:

`rank, platform, username, url, type, views, likes, comments, shares, saves, quotes, engagement_rate, date, duration_sec, cover_text, first_frame_text, caption, transcript`

- On X, `shares` = reposts, `saves` = bookmarks, `comments` = replies. `quotes` is only filled on X.
- On LinkedIn, `likes` = reactions, `shares` = reposts and `views` = impressions (only on your own posts).
- `cover_text`, `first_frame_text` and `transcript` are filled if you ran **Hooks** or **Transcripts** before.

The file is UTF-8 with a BOM, so Excel and Numbers open it with the right characters.

### Videos (zip)

MP4 files named `001_405.6K_<id>.mp4` (rank, primary metric, post id). If a transcript or caption is available, a `.txt` with the same name sits next to it. On X a 720p-class rendition is picked to keep files reasonable. Zips are split at 400 MB. Not available on LinkedIn (see [Platforms](platforms.md#linkedin)).

### Transcripts

A Markdown file with every video post in rank order: link, stats, on-screen text if known, caption, and the transcript.

- TikTok: TikTok's own auto-captions are used first. They're free and need no key.
- Instagram: only the audio track is sent to OpenAI.
- X and TikTok (without captions): the smallest video file is sent.
- OpenAI's upload limit is 25 MB, which is roughly 55 minutes on Instagram, 8 minutes on X and 4 minutes on TikTok.
- Up to 3 files are transcribed in parallel. If OpenAI answers 401 (bad key) or 429 (out of quota), it stops and shows the error.

### Hooks (zip)

What a viewer sees before deciding to keep watching. The zip contains:

- `hooks.html`: open it in a browser after unzipping. One card per post with the images, the text on them, the first line of the text, the first spoken sentence and the caption.
- `hooks.csv`: the same data as a table.
- `covers/` and `first-frames/`: the images.

| Platform | Images |
|---|---|
| Instagram | Cover + the video's first frame |
| TikTok | Cover + original cover (`originCover`, usually close to the first frame) |
| X, LinkedIn | The post's image or video thumbnail. For text posts the text itself is shown, and the "text hook" is its first line. |

The text written on the images is read by an OpenAI vision model. The spoken hook is the first sentence of the transcript, so run **Transcripts** first if you want it.

## Writing style → prompt

On X and LinkedIn, Social Sorter can turn an account's writing into a system prompt you can paste into ChatGPT, Claude, Grok or your own bot so it writes in that style.

1. Load the profile with **Load & sort**. 30 or more posts is recommended; more is better. The **Type** and **Period** filters apply; the export scope doesn't.
2. Click **Writing style → prompt**, choose the prompt language (English or Turkish), and press **Generate**. It takes 30 to 90 seconds.
3. **Copy** the result or **Download (.md)**. It stays in the panel until you reload the page. **Regenerate** makes a new one.

How it works:

- Stats are computed in the browser: length, line breaks, paragraphs, emoji, questions, lists, mentions, hashtags, links, capitalization and common openers. The top 25% of posts and the rest are measured separately.
- The posts, ranked by the primary metric and tagged with how many times the median each one did, go to the OpenAI text model together with the stats.
- The prompt covers role, voice, structure and format, hook patterns, endings, vocabulary and tics, topics, what the best posts do differently (with numbers), do's and don'ts, 6 to 10 verbatim reference examples, and an output rule.
- It tells the model to write in this style, not to pretend to be the person.
- One run is about 4,000 to 6,000 tokens.
