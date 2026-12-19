# Dialog

*[Français](README.md) · English*

A local web app that helps you during a video call (Google Meet in Chrome, on a Mac). It listens to the conversation, understands what the other person is saying, and shows you in real time the arguments, figures and answers you can bring up.

Intended uses: interviews, negotiations, sales meetings, compliance meetings (GDPR…), mediations, due diligence. No translation: only arguments and information.

**Top priority: speed.** Two complementary paths:

| | What | Target | How |
|---|---|---|---|
| ⚡ **Card** | Answer prepared before the call | < 300 ms after the end of the sentence | 100% local, in-memory search on every word received (no network call) |
| ✦ **AI** | Suggestion from Claude, written live | 1st word < 1.5 s | Claude Haiku 5.5, warmed-up cache of the documents, request sent even before the end of the sentence is confirmed |

```
 Chrome (this page)                        Local Node.js server (127.0.0.1:3000)                  Services
 ──────────────────                        ─────────────────────────────────────                  ────────
 Mic ────────► "Me" ────┐  PCM 16 kHz,     ┌─► "Me" transcription ─────────────────┐   WebSocket   Deepgram Flux
 Meet tab ───► "Them" ──┴─ 80 ms frames ──►│   "Them" transcription ───┬───────────┼─────────────► (or local Whisper)
   (AudioWorklet)          1 WebSocket     │                           │           │
                                           │   each word ──► Cards (keywords + meaning, local, ~20 ms)
                                           │   end of turn ─► Claude Haiku (cached prompt) ─────────► Anthropic API
 Screen ◄───────────── cards + AI tokens ◄─┘   2-3 min of transcript + rolling summary       HTTPS keep-alive + SSE
```

---

## Quick start

- **Requirements:** a Mac with Google Chrome and Node.js 20.12 or later (free installer at [nodejs.org](https://nodejs.org)).
- **Install:** on [github.com/Gillesoponopono/dialog-app](https://github.com/Gillesoponopono/dialog-app), click **Code › Download ZIP**, then open the downloaded file to unzip it (or clone the repository: `git clone https://github.com/Gillesoponopono/dialog-app.git`). Open Terminal, go to the folder (`cd ~/Downloads/dialog-app-main`, or wherever it is), then run `npm install`.
- **Add your keys:** run `cp .env.example .env`, open `.env` and paste your own Deepgram key (free $200 credit at [console.deepgram.com](https://console.deepgram.com)) and Anthropic key ([platform.claude.com](https://platform.claude.com)). You can skip this step and still try the demo in **Test mode**.
- **Launch:** run `npm run dev`. Dialog opens in Chrome at http://localhost:3000.
- **In a call:** join your Google Meet in Chrome, then in Dialog pick a **Topic** and your **Role** and click **Start call**. Choose the Meet tab and tick **"Also share tab audio"**. The details are below.
- **Update:** when Dialog shows "New version available", stop it (<kbd>Ctrl</kbd>+<kbd>C</kbd> in Terminal), run `npm run update`, then `npm start`. Your topics, documents, keys and settings are kept.

---

## 1. Installation

Requirements: macOS, **Google Chrome**, **Node.js 20.12 or later** (preferably the Apple Silicon build, see [Troubleshooting](#9-troubleshooting)).

```bash
npm install
```

```bash
cp .env.example .env
```

Then open `.env` and paste your two keys (see below). The `.env` file stays on your machine, is only read by the local server and is never sent to the browser.

To start:

```bash
npm run dev
```

Chrome opens at `http://localhost:3000`.

### Updating

At startup, Dialog checks whether a new version is online and says so to the left of the video ("New version available", with what's new), and in Terminal. To install it, stop Dialog (<kbd>Ctrl</kbd>+<kbd>C</kbd>), then:

```bash
npm run update
```

```bash
npm start
```

`npm run update` works with a copy downloaded as a ZIP as well as with a git clone. It replaces Dialog's files and deletes those that no longer exist, without touching your data: `.env`, `themes/`, `sessions/`, `models/`, `prep/.cache/`. Files of the demo topic (`prep/`) that you modified are kept as they are. If the dependencies changed, it runs `npm install`.

> Even without any key, the app still starts: **Test mode** replays the demo with a simulated transcription engine, and the cards work. You need the Anthropic key for AI suggestions, and the Deepgram key (or local Whisper) for a real call.

### Create the Deepgram key (transcription)

1. Create an account at [console.deepgram.com](https://console.deepgram.com) ($200 of free credit, no credit card needed at the time of writing).
2. **API Keys** menu → **Create a New API Key** → the *Member* role is enough.
3. Copy the key into `.env`: `DEEPGRAM_API_KEY=...`

### Create the Anthropic key (AI suggestions)

1. Sign in at [platform.claude.com](https://platform.claude.com) and add a payment method (**Billing**).
2. **API keys** → **Create key**.
3. Copy the key into `.env`: `ANTHROPIC_API_KEY=...`

---

## 2. Preparing a call

### Topics: a subject and its folders, connected once

A **topic** is a conversation subject that keeps coming back: "Interview" (with the Dropbox folder of résumés), "GDPR" (with the Drive folder of the processing register)… You connect it once, then pick it before each call: Dialog then loads its documents, its internal notes, your role, its cards and its proper names.

1. Click the **Topic** button, at the top left of the Meet video (or press `T`). The list of topics appears, most recently used first.
2. **+ New topic**: give it a name ("Interview"), then **+ Add**, just like in the Claude app:
   - **Add files** or **Add a folder** opens a Finder window: choose one or more files or folders, on your Mac or in Dropbox or Google Drive (in the Finder sidebar, if their app is installed);
   - **Paste a shared link**: a Dropbox or Google Drive link, without their app.

   If you like, add **internal notes** (your company, the other person, the goal, the key points, your room for maneuver: they are shown on the left during the call and Claude reads them; up to 100,000 words) and proper names that must be recognized correctly. **Save and use** reads the documents and selects the topic.
3. The next day, for a new "Interview" conversation, just click **Interview** in the list: nothing to reconnect. The latest copy of the documents opens right away, and the folders are downloaded again in the background; if they have changed, the topic updates itself (after the call, if one is in progress). The ⟳ button forces a new download.

- The chosen topic is shown on the **Topic** button and in the "Before you start" window (**Change** button). Dialog reopens the last chosen topic at startup.
- During a call, the topic can't be changed: stop the call first.
- **Your role**: the **Role** button, below the **Topic** button (or press `R`). Choose who you are in the call: **Recruiter**, **Candidate**, **Founder (fundraising)**, **Investor (VC)**, **Sales**, **Buyer**, or **Other** (described in one sentence). Add details if needed ("I'm hiring a senior developer for the payments team", "I'm raising a €3M seed round"). Claude then adapts the answers to say and the questions to ask: a recruiter gets questions to assess the candidate, a founder gets answers with figures and questions about the fund, and so on. The role is remembered for each topic (`themes/.roles.json`) and shown again in the "Before you start" window. It can be changed outside a call. With "Not specified", Claude infers the role from the topic's internal notes.
- A folder is read again each time you choose the topic: a document added to the Dropbox or Drive folder is taken into account at the next call (the **⟳** button re-reads it right away).
- **Saving or choosing a topic doesn't make you wait**: the window closes right away and the documents are read in the background (several at a time). The **Topic** button shows "Loading…" until then, and a message gives the result (documents, tokens, warnings). The first time, a large Drive folder can take a few minutes: Google Drive downloads the files that are "online only", and the text of each PDF is extracted once and then kept (`prep/.cache/textes`), so the next times take a few seconds.
- **Warnings** (left of the video): the first two are shown, the others are folded under "N more warnings".
- **Long documents become key points.** A document of more than ~8,000 tokens (a long PDF, specifications, annual accounts…) is read once by Claude, which extracts its key points: figures, dates, parties, commitments, clauses, risks. During the call, Claude gets these key points instead of the full text, plus, for each question, the 2 or 3 passages of the full text closest to what was just said (a local search, a few milliseconds), so a detail missing from the key points can still come up. The **Topic** button shows "Summarizing 3/15" the first time. The key points are kept in `prep/.cache/syntheses/` and only redone when the document changes. In "Internal notes", these documents carry a **key points** tag; opening one shows its key points above the full text. Measured on a real topic: 19 documents, ~437,000 tokens sent with every question before, ~50,000 to 60,000 after (11 long documents summarized, about $0.06 once with Haiku).
- **Long internal notes too.** Claude always gets the first 20,000 characters of your notes in full (about 3,500 words), so put the essentials there. Beyond that, the full text also becomes an "Internal notes" document, with its key points and passages. Its key points are redone each time you change those notes (about $0.03 for 100,000 words, estimated).
- **Edit** changes the name, the documents (✕ removes a document from the topic without deleting anything), the internal notes or the proper names. **🗑** deletes the topic: it goes to `themes/.corbeille/` (recoverable) and the Dropbox or Drive folders are left untouched.
- Each topic is stored in `themes/<name>/` (ignored by git): `theme.json` (name and links), `contexte.md` (internal notes), `termes.txt`, and, if you add them, `arguments.yaml` (cards) and `dossier/` (documents dropped in by hand). The commands below take `-- --theme <name>` to work on a topic: `npm run dossier -- --theme interview`, `npm run prep -- --theme interview` (draft cards for this topic).
- **A topic's instant cards**: the topic's **Cards** button, then **Generate cards**. Claude Opus 5.5 reads the topic's documents and context and writes 10 to 15 cards (likely objection or question, answer to say, sourced facts): 1 to 3 minutes, from $0.10 (small set of documents: 13 cards in 45 s, measured) to a few tens of cents for a large set; the estimate is shown before you start. Generation runs in the background; you can keep using Dialog. **Review the cards** in the same panel and remove any that are wrong or useless. **Regenerate** replaces the cards (the old file is kept as `arguments.<date>.bak.yaml`). Without cards, a topic works with AI suggestions only (about 1 s instead of < 300 ms).

### The demo topic (`prep/`)

The `prep/` folder is the "Démo Solvéo" topic (a complete fictional example: negotiating a SaaS contract for "Solvéo" with the property company "Hexalis"), which goes with the Test mode recording. You edit it directly in its files:

| File | Purpose |
|---|---|
| `prep/dossier/` | Your documents, subfolders included: **PDF, Word, Excel, PowerPoint**, text (`.md`, `.txt`, `.csv`). Converted to text automatically and put into Claude's prompt. |
| `prep/liens.txt` | Folders to fetch automatically: **Dropbox** or **Google Drive** links, or a folder on your Mac (see below). |
| `prep/contexte.md` | Who you are, who is on the other side, the goal, your room for maneuver (optional but very useful). |
| `prep/termes.txt` | Proper names and acronyms that must be recognized correctly (sent to Deepgram). |
| `prep/arguments.yaml` | The card bank (the fast path). |

**Steps:**

1. For the demo topic, replace the contents of `prep/dossier/` with your documents (or list them in `prep/liens.txt`), and adapt `prep/contexte.md` and `prep/termes.txt`. Check what Claude will read:
   ```bash
   npm run dossier
   ```
   The command lists each document with its size in tokens and flags the files it skipped (unsupported format, scanned PDF with no text, password-protected file); the terminal messages are in French. `npm run dossier -- --texte` also shows the beginning of the extracted text.
2. Generate draft cards with a powerful model (Claude Opus 5.5, 1 to 3 minutes, ~$0.30):
   ```bash
   npm run prep
   ```
   If `prep/arguments.yaml` already exists, the draft is written to `prep/arguments.draft.yaml` (add `-- --force` to overwrite it).
3. **Review and correct every card by hand**: answers, figures, sources. Format:
   ```yaml
   - id: prix-trop-eleve
     declencheurs:              # typical wordings of the objection (spoken sentences + keywords)
       - "it's too expensive"
       - "over budget"
     reponse: "What I say, in 1 to 3 sentences."
     faits:
       - texte: "Payback in 4 months"
         source: 02-etude-roi-pilote.md
     source: 02-etude-roi-pilote.md
   ```
4. Compute the embeddings once and for all, and check the search:
   ```bash
   npm run embed
   ```
   To test a specific sentence: `npm run embed -- "your price is over our budget"`. (The server also recomputes the embeddings by itself if the bank has changed.)

### Supported formats

| Format | What is extracted |
|---|---|
| PDF | The text (a scanned PDF, with no selectable text, is flagged and skipped) |
| Word `.docx` | Paragraphs, bulleted lists, tables (cells separated by "\|"), footnotes. Deleted tracked changes are ignored. |
| Excel `.xlsx` | One section per sheet, one line per row, values as displayed: dates (09/12/2026), percentages (21%), formula results. Hidden sheets are flagged. |
| PowerPoint `.pptx` | One section per slide, tables included, with the speaker notes |
| Older `.doc`, `.rtf`, `.odt` | Converted by the macOS `textutil` tool |
| Text `.md`, `.txt`, `.csv` | As is |
| Google Docs, Sheets, Slides (`.gdoc`, `.gsheet`, `.gslides` in a synced Google Drive folder) | Read from a Word / Excel / PowerPoint copy that Dialog downloads from Google (see below) |

Not supported (flagged at startup): older `.xls` / `.ppt` files (save them again as `.xlsx` / `.pptx`), Pages, Numbers and Keynote files (File > Export To > Word, Excel, PowerPoint or PDF), password-protected files, images. Conversions are cached (`prep/.cache/textes`) and only redone if the file changes.

### Fetching a folder from Dropbox or Google Drive

The simplest way: **+ Add** in the topic form (above). For the demo topic, add one line per folder to `prep/liens.txt`. When a topic is chosen, its documents are downloaded again (in the background if a copy already exists): you work in Dropbox or Drive, and Dialog takes the latest version. `npm run prep` and `npm run dossier` always download again. Without a network, the last downloaded copy is used (a warning says so).

```
# Shared link (folder or file; Google Docs, Sheets and Slides included)
https://www.dropbox.com/scl/fo/xxxxxxxx/yyyyyyyy?rlkey=zzzz&dl=0
https://drive.google.com/drive/folders/xxxxxxxxxxxxxxxx

# Folder on your Mac synced by the Dropbox or Google Drive app (read in place)
~/Library/CloudStorage/Dropbox/Clients/Hexalis
```

- **Shared link**: the folder must be shared with "Anyone with the link" (Dropbox: *Share > Copy link*; Drive: *Share > General access > Anyone with the link*). Google Docs, Sheets and Slides are exported to Word, Excel and PowerPoint, then read as such. Limits: 300 documents, 4 levels of subfolders, 300 MB per link. **Anyone who gets the link can read the documents.**
- **Synced folder (recommended, especially for a confidential folder)**: if the Dropbox or Google Drive app is installed, your folders are in `~/Library/CloudStorage/` and show up in the Finder window opened by **+ Add**. Nothing is made public, and the folder is always up to date. A folder with more than 300 documents is refused: choose a subfolder. The first time, macOS may ask you to allow the app that launches Dialog (Terminal, Claude…) to read these folders. In Google Drive, native Google Docs, Sheets and Slides appear as `.gdoc` / `.gsheet` / `.gslides` shortcuts, which only hold the document's address. Dialog downloads a copy of them (Word, Excel or PowerPoint) and reads it:
  - **document shared with "Anyone with the link"**: downloaded directly when the topic is loaded;
  - **private document** (the usual case in a company Drive): the warnings show "🔒 N private Google files" and a **Get from Google** button. Dialog opens each export in Chrome, where your Google account is already signed in (the account of the synced Drive is chosen); Chrome downloads the files (the tabs close by themselves), Dialog moves them from your Downloads into its copy and reads the topic again. If Google asks you to sign in, do it in the tab that opens. Dialog waits up to 3 minutes; if Chrome asks where to save each file, save them in Downloads.
  - The copy is kept in `prep/.cache/google/`. When the document changes in Google Drive, the old copy is still read and the button comes back to download the new version.
- Fetched documents are prefixed with the folder name (e.g. `Hexalis/tarifs.xlsx`). That is the name Claude cites as the source, and the one cards must use in `source`.

---

## 3. Using it with Google Meet

1. Join the Google Meet meeting in Chrome.
2. Run `npm run dev`. Dialog can stay a tab in the same window as Meet: during the call, it shows the Meet video (see below). If you go to the Meet tab, come back to Dialog afterwards: a background tab is not redrawn.
3. Choose the **topic** of the conversation (the **Topic** button, top center, to the left of the Meet video, or `T`).
4. Click **Start call** (top center, to the right of the Meet video): a reminder appears (check that transcribing the call is allowed and that the participants are informed if the law or the meeting's rules require it). Tick **Save the call** beforehand if you want to keep the transcript.
5. Chrome asks for the **microphone** ("Me"), then for the tab to share: choose the **Google Meet tab** and tick **"Also share tab audio"** ("Them").
6. The indicator switches to **● Listening** and both level meters move. Dialog stays in front (Chrome doesn't switch to the Meet tab).

Tip: use a **headset**. Without one, your microphone also picks up the other person's voice.

The interface is in English. The suggested answers and questions are in the other person's language.

**Reading the screen**, in three columns:

- **In the center, at the very top: the live video of the Meet tab**, as close to the camera as possible (nothing above it). To its left, on a dark background, the settings: topic, role, listening status, Me / Them levels, engines in use. To its right, the call controls: **Start call**, **Test mode** (replay a recording), **Pause**, **Stop**, the **Save the call** checkbox and the **Download transcript** button. It is only a picture: Meet's own controls (microphone, camera, chat) are in the Meet tab. `M` hides or shows it. It stays in the page: it is sent neither to the server, nor to Deepgram, nor to Anthropic.
- **Just below: the answer to say**, in one sentence (the latest suggestion: an instant **Card**, or an **AI** answer written live).
- **Then the feed of answers and comments for the call**, laid out like the transcript: one line per suggestion, with *what they said* in italics, then the full answer; the most recent at the bottom. An interrupted suggestion (the other person started talking again) is grayed out, then replaced.
- **At the bottom, in small print: the transcript** (Them in orange, Me in slate blue; text in italics is provisional).
- **On the left, "Internal notes"**: at the top, the facts to quote for the latest answers, with their source; below, the topic's notes (**Edit** button) and the list of documents read. **Click a document to read its text** in the column (widened while you read); **← Notes** or `Esc` to go back.
- **On the right, "Questions to ask"**: the question suggested with each suggestion, the most recent at the top. **It ticks itself when you ask it** (Dialog compares what you say with the words of the question, even if you rephrase it or ask it in two parts); you can also tick or untick it by hand. A question that is already listed is not repeated.
- **At the bottom right, a small window** that is always visible:
  - **Call cost** in dollars (Claude + transcription), with the number of Claude tokens and requests. Hover over the amount for the breakdown.
  - **AI latency**: the time between the end of the other person's sentence and the 1st word of the latest suggestion, in green below the 1.5 s target, in orange up to 2.5 s, in red beyond. Below it, the median for the call and the median for the cards.
  - Clicking it (or `D`) opens the latency and token details.
- **At the end of a saved call**, a box shows the folder where it is stored (`sessions/<date>/`) with an **Open folder** button that opens it in the Finder.
- **Download transcript** (to the right of the video, under *Save the call*): downloads the full transcript of the call as a text file (`dialog-transcript-<date>-<time>.txt`, in Chrome's downloads), with the date, the topic, your role and one timestamped line per turn (*Me* / *Them*). It opens in Word or Pages, and Google Docs can import it (*File › Open › Upload*). The button lights up when the call ends, works even without *Save the call*, and stays available until the next call (or until the page is reloaded).

When the other person says something trivial, nothing is shown. If the information isn't in the documents, the AI says so. In a narrower window, the questions, notes and cost stack up on the right; on a phone, everything goes into a single column.

**Keyboard shortcuts:**

| Key | Action |
|---|---|
| `Space` | Pause / resume listening (nothing is sent or billed while paused) |
| `X` | Clear the answer, the answer feed and their facts (the questions to ask stay) |
| `F` | Full screen |
| `T` | Choose the topic of the conversation (outside a call) |
| `R` | Choose your role in the call (outside a call) |
| `D` | Latency and token details (above the small window at the bottom right) |
| `M` | Hide / show the Meet video |
| `Esc` | Close the document open in "Internal notes" |

**Another layout, without Dialog in full screen**: drag the Meet tab out of the window to make it a window of its own, then use *Window › Move & Resize › Top* for Dialog and *Bottom* for Meet (shortcuts `Fn` `Ctrl` `↑` / `↓`). Or, in Meet, use *⋮ › Picture-in-picture*: a small Meet window, with its buttons, stays on top of Dialog.

---

## 4. Test mode and latency measurement

**In the interface**: **Test mode** button → choose the `demo` recording (a fictional two-voice dialogue, 87 s) or your own audio file. It is fed in exactly like the Meet tab audio (same capture path), and you hear it. Press `D` to see the latency of each turn and the medians.

The same `D` panel shows, for the current call (since "Start call"):
- the Claude tokens: read from cache, sent cold, written to cache, generated, and the number of requests;
- the estimated cost: Claude, plus transcription (minutes of audio sent × Deepgram price), and the total.

It also shows the tokens of the latest turn. Prices can be set in `.env` (`AI_PRICE_*`, `DEEPGRAM_PRICE_*`). A request cancelled midway counts its exact input tokens, but its generated tokens are estimated (marked with "≈"). `npm run bench` shows the same counter at the end of the replay.

**Without a browser** (real-time replay inside the server, detailed table at the end, JSON details in `sessions/`):

```bash
npm run bench
```

Options: `-- --engine flux|nova|whisper|mock`, `--no-ai`, `--no-speculative` (for comparison), `--verbose`, `--name <recording>`. Other settings are passed as environment variables, e.g. `FLUX_EAGER_EOT_THRESHOLD=0.5 npm run bench`. Cost of one run: about 3 cents (Deepgram + Claude).

Regenerate the demo audio (macOS synthetic voices): `npm run demo:audio`. For your own recordings, drop in `samples/<name>-eux.wav` (and optionally `<name>-moi.wav`).

**How it is measured.** The reference point is when the other person actually stops speaking (end of the last word, measured on the audio). The browser reports back to the server the moment the card is actually painted on screen. Server and browser share the same clock (same machine).
- *Card*: often **negative**, because the card appears while the other person is still speaking.
- *AI*: 1st word displayed − end of the sentence, broken down into *end of turn* (the time the transcription needs to be sure the sentence is over) + *1st Claude token*.

---

## 5. Local Whisper mode (confidential)

So that **nothing leaves the machine for transcription** (only the AI requests go to Anthropic; set `AI_ENABLED=false` to keep everything local, with cards only):

```bash
npm run whisper:setup
```

The script installs whisper.cpp with Homebrew (Metal-accelerated on Apple Silicon) and downloads the `large-v3-turbo-q5_0` model (~550 MB; `npm run whisper:setup -- small-q5_1` for a lighter model). Then, in `.env`:

```
STT_ENGINE=whisper
WHISPER_MODEL=models/ggml-large-v3-turbo-q5_0.bin
```

The server starts `whisper-server` itself. Since Whisper is not a streaming engine, speech is split up by a local voice detector: provisional decoding every ~0.9 s while someone is speaking, early decoding after 250 ms of silence, end of turn after 550 ms (the early decoding is reused if the other person hasn't started again). Expect 0.3 to 0.8 s more than Deepgram, depending on the model and the Mac.

---

## 6. Latency: technical choices

Every choice is driven by the time between the end of the other person's sentence and the display.

| Step | Choice | Why (latency) |
|---|---|---|
| Capture | AudioWorklet, 16 kHz audio context, **80 ms** frames of raw PCM | Real-time audio thread (never slowed down); 80 ms = the size Deepgram recommends for Flux; no Opus/WebM encoding and no MediaRecorder buffer |
| Two separate streams | Mic = "Me", tab = "Them" | Who is speaking is known immediately, without diarization (which adds delay and errors) |
| Transport | A single browser ↔ server WebSocket, uncompressed | No HTTP round trip, no compression cost |
| Transcription | **Deepgram Flux multilingual** (`flux-general-multi`, FR/EN… detected automatically) | Conversational model with **built-in end-of-turn detection (~260 ms advertised)**, more reliable and faster than a plain silence threshold; connection opened at startup, audio buffered during the handshake |
| Early Claude launch | As soon as **250 ms of silence** is measured locally (if the transcript covers all the speech), or as soon as Flux signals a "probable end" (`EagerEndOfTurn`, threshold 0.3), Claude is launched **speculatively**: nothing is shown until it is confirmed | Claude's response time overlaps with end-of-turn detection: **−0.8 s measured** (2.00 s → 1.13-1.27 s median) |
| Display | The suggestion appears at the end of turn confirmed by Flux, **or after 700 ms of silence** if it is ready; if the other person starts talking again, it is cancelled (`AbortController`) and marked "interrupted" | Flux's confirmation can take more than a second: no waiting beyond what is reasonable |
| Cards | Search on **every interim result**, keywords + local embeddings (quantized multilingual MiniLM, ONNX), pre-encoded triggers | No network call; ~20 ms; the card is often shown before the end of the sentence |
| Model | **Claude Haiku 5.5**, thinking off, effort `low`, output ≤ 400 tokens in a line-by-line format | The fastest model; no thinking phase before the first word; a line-by-line format can be displayed from the first word (JSON would mean waiting) |
| Cache | Instructions + documents + cards in the system prompt, **cached** and **warmed up** (`max_tokens: 0`) when the page opens and at startup, kept alive during silences > 4 min | The first call reads the cache instead of processing all the documents; the HTTPS connection stays open (no TLS handshake on the critical path) |
| Context sent | Last 2.5 minutes of transcript + rolling summary (computed in the background) | Short requests: few "cold" tokens each time |
| Small talk | Local filter ("ok", "thanks"…), then the instruction to answer « RIEN » ("nothing"), detected from the 1st token | No useless call, nothing shown for pleasantries |
| Barge-in | `AbortController`: the current request is cancelled, and a new one starts at the end of the next sentence, with the new context | No outdated suggestion |

Note: Anthropic's Messages API works over HTTP + an SSE stream (Anthropic offers no WebSocket). The server keeps the connection warm and relays each token to the browser over the local WebSocket.

Tested and dropped: sending two identical Claude requests in parallel and keeping the faster one (`AI_HEDGE=2`). Measured: the two requests almost always have the same response time (570/607 ms, 929/930 ms, 924/924 ms…), so no gain. The option is still available, turned off.

### Measured latency

Measured on November 13, 2026, on a Mac M3 Pro (Intel Node under Rosetta, so embeddings run in WebAssembly), replaying the `demo` recording: 9 turns by the other person, including 6 objections covered by a card, one question not covered by the documents, one pleasantry and one "okay" (« d'accord »).

**Real measurements (Deepgram Flux multilingual + Claude Haiku 5.5)**, real-time replay with `npm run bench`. Each row adds one setting to the previous one:

| Configuration | AI: 1st word, median | AI: p95 |
|---|---|---|
| No speculation (Claude launched at the confirmed end of turn) | 2.00 s | 2.44 s |
| Speculation on Flux's "probable end" (threshold 0.5) | 1.48 s | 1.69 s |
| + "probable end" threshold lowered to 0.3 | 1.28 s | 1.75 s |
| **+ launch on 250 ms of local silence and display from 700 ms (final configuration, 3 runs)** | **1.13 to 1.27 s** | **1.43 to 1.89 s** |

- **AI target (< 1.5 s)**: met at the median. The tail (about 1 suggestion in 7) still goes over, because of Claude's own variability.
- **Breakdown (final configuration)**: the request goes out ~300 ms after the speech ends, and Claude's first token arrives ~800 ms later (median; between 550 and 1,400 ms depending on the request).
- **Floor on the Claude side, measured from this connection**: ~770 ms for Dialog's prompt (cache read), ~980 ms for a tiny prompt without cache. There is nothing significant left to gain on the Claude side.
- **Flux end of turn**: ~0.9 s median on this synthetic voice (Deepgram advertises ~260 ms on a natural voice). That is why the launch doesn't wait for it.
- **Cards (target < 300 ms)**: met. They appear before the end of the sentence (median −0.30 to −0.42 s), and 36 ms after it at worst. Local search: ~20 ms. Of the 6 covered objections, 5 are found: the 6th (« nos données… », "our data…") was transcribed incorrectly.
- **End-to-end measurement in Chrome** (AudioWorklet capture → server → card painted, simulated transcription): 6 cards out of 6, median −1.41 s.

**Things to know about these figures:**

- **Synthetic voice.** The demo uses a macOS synthetic voice that Flux sometimes misrecognizes (« Kelvio » became « quelqu'un lui », and « vingt et un pour cent », "twenty-one percent", became the meaningless « maltes et un beau sang »). Claude still worked out the intent thanks to the documents. A real voice will probably be recognized better and its end of turn detected faster, but this has not been measured yet.
- **Variation from one run to the next.** The service's speed changes within a few minutes (median first Claude token from 730 to 890 ms depending on the run): differences under ~150 ms between configurations are not significant.

---

## 7. Cost per hour of call

Prices checked on November 13, 2026 (Deepgram: promotional pay-as-you-go prices; Anthropic: official price list). Both streams are billed by the duration of audio sent, silences included.

| Item | Assumption | Cost / hour |
|---|---|---|
| Deepgram Flux multilingual, 2 streams (Me + Them) | $0.0078/min × 120 min | **$0.94** |
| … or Them only (`TRANSCRIBE_MOI=false`) | $0.0078/min × 60 min | $0.47 |
| … or Nova-3 multilingual, 2 streams (`STT_ENGINE=nova`) | $0.0058/min × 120 min | $0.70 |
| Claude Haiku 5.5, suggestions | ~300 requests/h (one turn every 20 s, ~2 requests each with speculation) × ~$0.0003 (measured: ~8,700 tokens read from cache at $0.01/M, ~500 cold at $0.10/M, ~330 generated at $0.50/M) | **~$0.09** |
| Claude, rolling summaries + cache keep-alive | ~20 summaries/h | < $0.01 |
| **Total (Flux 2 streams + Haiku)** | sample documents (~8,700 tokens) | **≈ $1.05 / h** |
| Total with a large set of documents (50,000 tokens) | cache read ≈ $0.0005/request | ≈ $1.15 / h |
| Total in local Whisper mode | Claude only | ≈ $0.10 to $0.20 / h |
| The 6 real `npm run bench` runs made for this README | 6 × 87 s of demo | ≈ $0.20 in total |
| Preparation (`npm run prep`, Opus 5.5) | once per call | ≈ $0.20 to $0.40 |

Watch out: beyond 100,000 prompt tokens, Haiku 5.5 costs 5 times more (the server warns you at startup if the documents get close to this limit). Long documents are replaced by their key points (section 2) to stay well below it. Writing the key points costs about $0.005 per long document, once (a document of more than 90,000 tokens is read in several parts, so no request goes over that limit).

---

## 8. Privacy

- Transcripts stay **in memory only**. Nothing is written to disk unless you tick **Save the call** (or set `SAVE_SESSIONS=true`): the transcript, suggestions and latencies then go to `sessions/<date>/`, and Dialog shows this folder at the end of the call. **Download transcript** writes the file in the page itself: the transcript is not sent anywhere.
- The server only listens on `127.0.0.1` and refuses WebSocket connections from any site other than the local page.
- API keys stay in `.env`, on the server side.
- The Meet tab video is only displayed in Dialog's page: it doesn't leave the Mac.
- If you present your entire screen in Meet, participants see Dialog: present a specific tab or window instead.
- What leaves the machine: the page fonts (Archivo, Spline Sans, IBM Plex Mono), loaded from Google Fonts when the page opens (without a network, system fonts replace them); the audio, sent to Deepgram (except in Whisper mode); for each suggestion, the recent transcript, sent to Anthropic along with the documents (cached at Anthropic for 5 minutes); and, once per long document, its full text, sent to Anthropic to extract its key points (kept in `prep/.cache/syntheses/`, ignored by git; `DIGESTS=false` turns this off). Finally, at startup and then every 6 hours, Dialog reads the number of the latest version on GitHub (`raw.githubusercontent.com`): nothing is sent, `UPDATE_CHECK=false` turns this off.
- Google Docs of a synced Drive folder: a Word / Excel / PowerPoint copy in `prep/.cache/google/` (ignored by git). **Get from Google** only opens Google's own export address in your Chrome: your account and password stay in Chrome.
- Documents fetched by link: copied to `prep/.cache/liens/` (ignored by git), deleted once no topic uses the link any more. Topics (`themes/`, with their links and context) are also ignored by git, and only Dialog's local page can read or modify them. A link shared with "Anyone with the link" can be read by anyone who gets it: for a confidential folder, prefer the synced folder on your Mac.
- Reminder shown at every start: check that recording or transcribing the call is allowed, and that the participants are informed if the law or the meeting's rules require it.

---

## 9. Troubleshooting

- **"No audio shared"**: in Chrome's sharing window, choose the tab (not a window or the entire screen) and tick "Also share tab audio".
- **Your Node is the Intel build (x86_64, through Rosetta)**: check with `node -p process.arch` (`x64` on an Apple Silicon Mac = Rosetta). Everything works, but more slowly: in particular, the search by meaning falls back to WebAssembly (~20 ms instead of ~5-10 ms). To install native Node: `brew install node`, then check that `/opt/homebrew/bin` comes before `/usr/local/bin` in your `PATH`. Then delete `node_modules` and run `npm install` again (some modules are compiled for a specific architecture).
- **Cards trigger too often or not often enough**: adjust `CARD_THRESHOLD` (0.55 by default) and enrich the `declencheurs` (a variety of spoken sentences). `npm run embed -- "sentence"` shows the score.
- **No AI suggestion**: look at the warnings at the top of the page (missing or rejected key). The "✦" line shows whether the cache is warm.
- **"Dialog is not running"** (or "Server disconnected"): the server stopped, usually because its terminal was closed. Keep the page open and run `npm start` again in the Dialog folder: the page reconnects by itself, and a topic form left open keeps your changes.
- **Port already in use**: if it is Dialog, already running from this folder (in another terminal), `npm run dev` stops it and replaces it automatically, which is also a way to reload the documents after changing `prep/`. If it is another program, set `PORT=3001` in `.env`.
- **A document is not taken into account**: `npm run dossier` says why (format, scanned PDF, password, non-public link). After adding documents, choose the topic again (or **⟳**): its folders are read again.
- **Google link "not public"**: in Drive, *Share > General access* must be set to "Anyone with the link". For an "unreachable" Dropbox link, check that it hasn't expired and isn't password-protected.

---

## 10. Settings (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `STT_ENGINE` | `flux` | `flux`, `nova`, `whisper`, `mock` (simulated, for the demo) |
| `LANGUAGE_HINTS` | `fr,en` | Expected languages (multilingual Flux detects the language by itself) |
| `TRANSCRIBE_MOI` | `true` | Also transcribe your microphone (context for the AI) |
| `FLUX_EOT_THRESHOLD` / `FLUX_EAGER_EOT_THRESHOLD` | `0.7` / `0.3` | Thresholds for the confirmed and early end of turn |
| `AI_MODEL` | `claude-haiku-5-5` | Model for the suggestions |
| `AI_THINKING` / `AI_EFFORT` | `off` / `low` | Thinking and effort (more = better but slower) |
| `AI_SPECULATIVE` | `true` | Launch Claude before the confirmed end of turn |
| `AI_EARLY_SILENCE_MS` | `250` | Local silence that triggers Claude (0 = off) |
| `AI_SHOW_AFTER_SILENCE_MS` | `700` | Silence after which a ready suggestion is shown without waiting for Flux (0 = wait) |
| `AI_HEDGE` | `1` | Parallel requests (2 = the fastest wins; measured, no gain) |
| `AI_WINDOW_SECONDS` | `150` | Recent transcript sent word for word |
| `PREP_MODEL` | `claude-opus-5-5` | Model that writes the cards (`npm run prep`, "Generate cards" button) |
| `PREP_PRICE_INPUT`, `PREP_PRICE_OUTPUT` | `4`, `20` | Price of that model in $ per million tokens, for the estimate shown before generating |
| `DIGESTS` | `true` | Replace long documents with their key points (`false` = full text, as before) |
| `DIGEST_MIN_TOKENS` | `8000` | Size (estimated tokens) from which a document is summarized |
| `DIGEST_MODEL` | (`AI_MODEL`) | Model that writes the key points |
| `DIGEST_PASSAGES` | `3` | Passages of the full text added to each question (0 = none) |
| `CARD_THRESHOLD` | `0.55` | Threshold for showing a card |
| `SAVE_SESSIONS` | `false` | Save to `sessions/` |
| `UPDATE_CHECK` | `true` | Check at startup whether a new version is online (`false` = never) |
| `AI_PRICE_INPUT` / `AI_PRICE_CACHE_READ` / `AI_PRICE_CACHE_WRITE` / `AI_PRICE_OUTPUT` | `0.1` / `0.01` / `0.125` / `0.5` | Claude prices ($ per million tokens) for the counter |
| `DEEPGRAM_PRICE_FLUX` / `DEEPGRAM_PRICE_NOVA` | `0.0078` / `0.0058` | Transcription prices ($ per minute per stream) for the counter |

---

## 11. Code structure

```
src/server/        local server (Node.js + TypeScript, run by tsx)
  app.ts           HTTP (including the topics API), WebSocket, startup
  themes.ts        topics: storage, links, reading their documents
  active-theme.ts  active topic: Claude prompt, cards and terms swapped when it changes
  prep-cards.ts    card generation by Claude Opus (npm run prep, "Generate cards" button)
  card-jobs.ts     background generation from the interface, one at a time
  picker.ts        Finder selection window (+ Add files / a folder)
  dossier.ts       reading documents (PDF, Office, text) with a conversion cache
  docs/            ZIP reader, Word/Excel/PowerPoint conversion, Dropbox/Google Drive links
  session.ts       orchestration of a call: audio → transcription → cards / AI, measurements
  stt/             transcription engines behind a common interface
                   (deepgram-flux, deepgram-nova, whisper + VAD, mock)
  cards/           card bank, normalization, ONNX embeddings, hybrid search
  ai/              Claude (cache, warm-up, streaming, cancellation), prompts, key points of long documents, passage search
src/client/        web page (TypeScript compiled by esbuild at startup)
  worklet.ts       AudioWorklet: 16 kHz PCM, 80 ms frames
  audio.ts         mic + Meet tab capture, file replay
  main.ts          interface (English), shortcuts, answer to say, document reader, cost and latency
  role.ts          choosing the user's role
  themes.ts        choosing, creating and editing topics, reviewing cards
src/shared/        protocol, suggestion format, text normalization, asked questions (shared by both sides)
scripts/           prep, dossier, embed, bench, demo:audio, whisper:setup, update (updating), release (publishing)
prep/              fictional demo topic: documents, context, terms, argument bank
themes/            your topics (created from the interface, ignored by git)
samples/           two-voice demo recording + timestamped script
tests/             unit tests (npm test)
```

Publishing a new version (from the development copy, once `main` is up to date on GitHub): `npm run release -- "What changes"`. The contents of `main` are sent to the public repository as a single commit per version, without the development history, with a `version.json` (number, date, what's new) read by the startup check and by `npm run update`. `--dry-run` prepares the version without sending anything.
