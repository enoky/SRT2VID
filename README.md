# SRT2VID

Create frame-accurate WanGP B-roll from voiceover subtitles. Choose **MiniMax H3** in Setup for a narrative storyboard or **LTX 2.x** for the original queue director.

## MiniMax H3 narrative director

1. Load the SRT, select MiniMax H3 and optionally add SubGen's matching `.words.json`. Fixed branding is opt-in for new H3 runs. The original cut is a preview.
2. In Write, choose **Plan storyboard** to inspect the visual argument first, or **Write the prompts** to run through planning, writing, review and targeted repair automatically.
3. Inspect **Narrative quality** for visual evidence, timing, repetition and incompatible references. Open **Direct this shot** to edit an idea, choose references, mark a motif, lock the concept or ask for a different interpretation. Changing the concept clears that clip's generated text. Run **Write the prompts** to refill it. Use Clips for hand-written prompt changes.
4. In Export, download the storyboard ZIP. The default uses H3-Image Pruned for references and first frames and FastH3 Omni for video. Review frames at the runner pause. Plain FL2VA export is also supported.

The script determines when to use everyday observation, historical reconstruction, visual analogy or quiet demonstration. The planner follows each cue's meaning and keeps intentional callbacks. It treats paragraph pauses as editing suggestions. Location quotas and compulsory movement apply only to the legacy director.

[Director behavior, test renders and comparison workflow](docs/narrative-director.md) · [Storyboard format](docs/storyboard-format.md)

## Shared tools and legacy director

- **Frame-Accurate 24 fps Cut Planner**
  - Parses UTF-8 and Windows-1252 `.srt` files (auto-repairing BOMs, overlaps, and minor timestamp issues).
  - Merges short narration lines into steady clips (configurable minimum/maximum seconds), absorbs pauses, and quantizes every clip to the legal frame grid of the chosen WanGP model (Setup tab): LTX 2.x (`8k + 1`, `17`–`481` frames) or MiniMax H3 (`17k + 5`, `107`–`362` frames), all at 24 fps.
  - Running drift correction keeps long videos tightly synchronized to your voiceover timeline.
  - **Legacy paragraph pauses**: a gap of at least 0.5 s between two subtitles (the **paragraph pause** setting) marks a new paragraph of the script. No clip runs across it when both sides can still be rendered on the grid, and the scene planner starts a new scene there, so the picture changes where the narrator breathes. Give the TTS a pause between paragraphs (Chatterbox's "Pause Between Paragraphs", about 0.9 s); SubGen's retiming leaves about 0.5 s of it between the subtitles. 0 turns it off; runs saved before the setting ignore pauses.
  - The first clip starts at 0:00 and covers the quiet before the first line; the last clip runs on past the last line by the **quiet after the last line** setting (2 s by default), rounding up so the video never ends before the audio. Match the silence SubGen pads the narration with.
  - Supports fixed **Intro & Outro branding** clips excluded from AI generation and rule checks.

- **Four-Stage LTX 2.5 Director Pipeline**
  1. **Look, Cast & Locations**: Designs a cohesive palette, directional lighting philosophy, recurring/example characters (each of one world: a figure from the source text, dressed for its own time, or a present-day person such as the viewer's stand-in, never both in one character), and varied locations matched to your chosen style and creative direction.
  2. **Cue Images**: Plans a concrete, moving, visually compelling image for every subtitle line in 100-cue chunks while avoiding repetitive spiritual B-roll clichés.
  3. **Scenes**: Groups cues into 3–10 cue scenes with deliberate indoor/outdoor and lighting contrast, automatically re-cutting unwritten clips so no clip spans two scenes.
  4. **LTX 2.5 Shot Prompts**: Writes single-paragraph present-tense cinematographic prose with explicit shot framing, depth, one directional light source, unified multi-cue beat progression, at most one camera move, and silent voiceover discipline.

- **Everyday Hermetics Creative Direction Controls**
  - **Visual world**: Blend of modern daily life & timeless symbolism (default), modern everyday life, timeless mythic & alchemical, or nature & tactile macro.
  - **Metaphor boldness**: Physical metaphors + grounded surreal moments (default), strictly grounded realism, or bold surreal & cosmic metaphors.
  - **Opening hook boost**: Elevates framing, light contrast, and intrigue across the opening 30–45 seconds to strengthen YouTube retention.
  - **Channel brief & style presets**: Pre-configured for muted 1990s cel anime with LoRA, plus engraving, sumi-e ink wash, shadow puppets, photoreal documentary, or custom looks.

- **Legacy quality checker and visual variety audit**
  - **Per-clip & per-scene rules**: Flags quotation marks, mid-clip cuts, readable on-screen text, content on a device's screen (messages, notifications, an inbox; place descriptions lose it automatically), modular tag labels (`Subject:`, `Camera:`), AI buzzwords (`cinematic`, `4k`, `masterpiece`), human speech/lip movement, multiple camera moves, fixed-style leakage, static framing, length bounds, repeated openings, near-duplicates, the word "emblem" (which image models draw as a crest), and a first frame that gets a character's picture but never places them in the still—with automatic repair of blocking errors.
  - **Calibrated for grounded surrealism**: Blocks vague unfilmable jargon (`vibrational energy`, `astral aura`, `planes of consciousness`) while allowing concrete physical-surreal descriptions.
  - **Automatic repair**: quotation marks, quality buzzwords, a doubled word and an "Audio:" sentence on a silent run are taken out in code, with no extra call. A clip that a rule still blocks is written again for up to two rounds; each round shows the writer the text it wrote beside its problems, and a new version is kept only when it is better (fewer errors, then fewer warnings), so a rewrite never makes a clip worse.
  - **Repair flagged clips** (Write tab): runs the same repair over every AI-written clip a rule still blocks, scene by scene. Hand-edited clips are never touched. The readiness line above it says how many story clips are ready to render and which rules block the rest.
  - **Written for the model that renders**: the planners and the shot writer are told the video model of the run's frame grid (LTX 2.5 or MiniMax H3).
  - **Run-wide visual variety audit**: Tracks overused motifs across the entire video (candles, lanterns, dust motes, window-gazing, hourglasses, hooded cloaks, tomes, incense smoke), flags excess repetitions with non-blocking warnings, provides click-to-filter motif links in the Clips view, and steers single-clip regeneration away from saturated motifs.

- **Resilient Long-Run Execution & Local Storage**
  - All settings, runs, treatments, and clips persist locally in **IndexedDB** so multi-hundred-clip scripts survive reloads.
  - Stop and resume any time without losing finished scenes; hand-edited clips are protected from bulk overwrites.
  - **Channel profiles** (top of the Setup tab): save the style, branding, cut and export settings (frame grid, WanGP model, resolution, LoRAs, visual preset, channel brief, storyboard options) under a name, such as one for a long-form LTX channel and one for an H3 channel, and switch between them in one step. The Gemini model and the theme stay as they are. The card says when the current settings differ from the chosen profile, and **Update** saves them into it.
  - Calibrated Gemini presets (`gemini-3.8-flash` default, `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-4-neon`, `gemini-4-carbon`) with shared RPM pacing, automatic 429/503 retry backoff, live model health check, and configurable USD spending cap.

- **WanGP Export Bundle**
  - Defaults to `ltx2_25_22B_distilled` with LoRA trigger prepending (e.g. `ANIMSTY`), `1280x704` landscape or `704x1280` portrait resolutions (multiples of 64), and pre-export frame/error validation.
  - Exports `queue.json`, `manifest.json`, `manifest.csv` (UTF-8 BOM), branding-only queues, or a combined `.zip` archive.
  - Each queue task names its file by queue id (`output_filename`: `clip0001_seed{seed}`, saved by WanGP as `clip0001_seed123456789.mp4`), so the clips sort in timeline order however they were rendered, and SubGen joins them in that order. A branding-only queue keeps the clips' ids in the whole run.
  - **Check the pictures**: while the runner waits after the references, and again after the frames, choose its output folder (or a zip of it from Google Drive) on the Export tab, and Gemini checks each reference picture against its prompt and each frame beside the pictures it was drawn from and its prompt. In references it flags people in a place picture, things the prompt lacks (trees on a bare ground) and clothes a character sheet's description never named; in frames, wrong people, impossible layouts, extra hands, readable text, a missing subject, a pose or framing copied from an earlier shot, or a different look. It gives the keys to paste into the runner's "Make these again" box, with the frames already drawn from a reference that is made again. A picture takes seconds to remake; its clip takes minutes of pod time.
  - **Consistency between shots**: each first frame is drawn from the previous frame of its scene, and a later scene that returns to a place is drawn from the first frame made there, so the place and its things stay the same. The storyboard card lists what may still make shots disagree, such as prompts that describe a person in words beside their reference picture.
  - **Treatment checks**: an image is planned again when it gives a place another hour than its description (afternoon shadows in a courtyard lit from high above) or has a character barefoot against their description. A line that names a place ("stands on the shore") keeps its image there even when its scene is at home elsewhere, and each scene lists the characters its images show.
  - **Legacy storyboard with consistent characters**: on a MiniMax H3 run, `<run>_storyboard.zip` asks a chained queue runner to draw one reference image per returning character (recurring, or shown in two or more clips) and location, then make every clip with H3 Ref2VA (default `minimax_h3_fasth3_omni`, FastH3 Omni, 8 steps; the other Ref2VA presets and the Singularity fine-tunes also work) given those images. Format: [docs/storyboard-format.md](docs/storyboard-format.md).

---

## Legacy workflow

1. **Setup**: Choose a channel profile if you keep several channels, then load or paste an `.srt` narration file (or try the built-in 20-cue sample), tune clip merge/max lengths, choose your style preset & creative direction, configure optional intro/outro branding, and select a Gemini model.
2. **Cut**: Inspect every planned clip's cue span, frame count (on the chosen grid), duration, and cumulative timeline drift.
3. **Write**: Generate and optionally edit the plain-text film treatment, then run bulk scene prompt writing with live token/cost tracking and stop/resume support.
4. **Clips**: Filter by rule violations, flagged clips, unwritten, failed, or hand-edited clips; review the inline **Visual variety** strip to spot repeated motifs; edit prompts by hand or regenerate individual clips with scene and variety context.
5. **Export**: Verify all clips pass frame-grid and error checks, then download `queue.json`, `manifest.json`, `manifest.csv`, or the full `.zip` bundle for WanGP.

---

## Getting Started

### Prerequisites

- **Node.js 20+** (recommended: Node 22)
- A **Gemini API key** (server-side only—never exposed to the browser)

### Installation

```bash
git clone <your-repo-url>
cd <your-repo-folder>
npm install
```

### Environment Variables

Copy `.env.example` to `.env` and set your Gemini API key:

```bash
cp .env.example .env
```

```env
GEMINI_API_KEY="your-gemini-api-key"
APP_URL="http://localhost:3000"
```

### Running Locally

Start the full-stack development server (Express API proxy + Vite frontend on port `3000`):

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Starts the Express + Vite development server on port `3000` |
| `npm run build` | Builds the production frontend bundle into `dist/` |
| `npm run start` | Runs the production server (`node server.ts`) |
| `npm run lint` | Type-checks the entire codebase with `tsc --noEmit` |
| `npm test` | Runs the unit test suite (frame grid, SRT parser, cut drift, checker, variety audit, treatment round-trip, pipeline stop/resume, export, and rate-limit/retry logic) |

---

## Tech Stack & Architecture

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide icons, JSZip
- **Backend Proxy**: Express + `@google/genai` SDK (`server.ts`) enforcing server-side API key isolation, structured JSON response schemas (`narrative`, `beats`, `storyReview`, `library`, `directedShots`, `directedShotsFull`, `critique`, `alternative` and the legacy schemas), and clean 429/503 error classification
- **Persistence**: Client-side IndexedDB (`settings`, `runs`, `clipSets`) with non-destructive schema migrations
