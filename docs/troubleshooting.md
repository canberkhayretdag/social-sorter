# Troubleshooting

**The Sort button doesn't show up.**
It only appears on profile pages. Reload the tab after installing or updating the extension. Check that Social Sorter is enabled in `chrome://extensions`.

**"…request wasn't captured. Reload the page, scroll down a little, then try again."**
The site hasn't made its own post-list request yet, so there is nothing to replay. Reload, scroll the profile's grid a little, and press **Load & sort** again. On X, make sure you are on the Posts or Media tab.

**"…changed its response format."**
The site changed its API. See [How it works](how-it-works.md#when-a-site-changes) for where to fix it.

**"rate limit (429). Wait a few minutes."**
The site is throttling you. Loading stops on its own. Wait, then try again with fewer posts or use **Stop** earlier.

**"No OpenAI key in config.js"**
Copy `config.example.js` to `config.js`, add your key, and press ↻ on the extension card.

**OpenAI 401 or 429**
401: the key is wrong or revoked. 429: you are out of quota or hitting OpenAI's rate limit. Transcripts and hooks stop on these and show the error.

**"Timed out (is the extension loaded?)" or "The extension was reloaded, reload this page"**
The extension was updated or reloaded while the tab was open. Reload the tab.

**"Video is too long for the 25 MB limit"**
OpenAI accepts up to 25 MB per file. Very long videos are skipped. On TikTok, captions are used first and don't have this limit.

**LinkedIn posts open "Post not found".**
Update to the latest version. Post links now use the post's activity id. If an id can't be found, the link opens the profile's Activity page instead.

**LinkedIn ranks by reactions on my own profile.**
Impressions mode turns on when the page shows post-analytics links, which only appear on your own posts. Reload the page so they render, then open the panel again.

**The CSV looks wrong in Excel.**
The file is UTF-8 with a BOM. If Excel still splits columns oddly, import it with **Data › From Text/CSV** and pick UTF-8 and comma.

**Very old X posts are missing.**
X limits how far back a profile timeline goes. That limit is on X's side.
