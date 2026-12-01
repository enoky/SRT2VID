# Build: LTX Video Prompt Generator (SRT → WanGP queue)

Build a single-page web app, **"LTX Prompt Queue"**, that turns a narration subtitle file (.srt) into a queue of text-to-video prompts for the LTX-2 video model running in WanGP. Each prompt becomes one short AI-generated clip, and the clips are laid end to end under the voiceover of a narrated documentary on YouTube. The channel is about occultism and mysticism, and its look is muted 1990s cel anime.

The user works **only from an Android tablet**, so the app must be fully usable by touch on a 10-inch screen in portrait and landscape: large tap targets, no hover-only controls, no horizontal page scrolling, and everything downloadable as files.

## Platform and tech

- React + TypeScript + Tailwind, as usual for AI Studio apps. Everything runs in the browser and there is no backend.
- Call Gemini with the **`@google/genai`** SDK, using the API key the platform provides (`process.env.API_KEY`). Do not ask the user for a key in the UI.
- Make the model a setting. Default `gemini-3.8-flash`, offer `gemini-3.1-flash-lite` and `gemini-3.1-pro-preview`, and allow free text.
- **Always ask for structured JSON**: set `responseMimeType: "application/json"` and pass a `responseSchema` (built with `Type` from `@google/genai`) for every call below. Still parse defensively: strip code fences, take the text from the first `{` to the last `}`, and remove trailing commas before `}` or `]`.
- Store everything in **IndexedDB**: runs, clips, settings and treatments. A long narration has 600+ cues, which is too much for localStorage. Runs must survive a page reload and closing the tab.
- Run calls with a small concurrency pool. "Scenes written at once" is a setting, default 4.
- Make no network calls other than Gemini.

## Reliability around Gemini calls (important)

Wrap every model call in one helper, `askJson(system, user, schema, {maxOutputTokens, temperature, thinking, label})`:

- **Retry 429 / RESOURCE_EXHAUSTED.** Honour the retry delay if one is given, otherwise wait 20 s, 40 s, 60 s, 90 s and 120 s. Show "waiting for Gemini rate limit…" in the log.
- **Retry 5xx and network errors** up to 3 times, after 2 s, 5 s and 10 s.
- **Retry a truncated reply** (finishReason MAX_TOKENS) once, with double the maxOutputTokens (up to 65536) and the lowest thinking level. Thinking tokens count against the limit and can use up the whole reply.
- **Retry an empty reply** once.
- **Retry invalid JSON** once, appending: "Your previous reply was not valid JSON. Answer again with the JSON object only."
- **Never let one failed scene lose the rest of the run.** Mark that scene's clips as failed, with the error, and continue.
- **Count usage.** Add up the prompt, output and thinking tokens from `usageMetadata` and show an estimated cost. Prices per million tokens, input / output:

  | Model | Input | Output |
  |---|---|---|
  | gemini-3.8-flash | $0.75 | $3.75 |
  | gemini-3.1-flash-lite | $0.25 | $1.50 |
  | gemini-3.1-pro-preview | $2 | $12 |

- **Add a "Stop after about $X" spending cap** (default $3). When the estimate passes it, stop starting new calls and say why.
- **Add a Stop button** that cancels pending work (use an AbortController) and keeps everything already finished.

---

## The workflow (five tabs: Setup · Cut · Write · Clips · Export)

### 1. Setup tab

- **Model** settings: model, thinking level (low/medium/high, default medium for the treatment, default model setting for shots), scenes written at once, spending cap, and a "Check the model" button that makes a tiny call and shows OK or the error.
- **Style** settings: a preset select plus two text areas.
  - **look**: told to the director so it plans for the style.
  - **line**: a sentence added to every prompt on export, at the start or end.
  - a **Sound** toggle (default off, because the clips are muted in the edit).

  Presets (label → look → line):
  - **Muted 1990s cel anime, with the anime LoRA** (DEFAULT) → look: "muted 1990s hand-drawn cel anime: cel-shaded characters with clean ink outlines and flat two-tone shadows, hand-painted watercolour backgrounds, a desaturated earthy palette, soft film grain and the slightly limited motion of traditional animation" → line: *(empty; the LoRA trigger carries the style)*
  - **Muted 1990s cel anime** → same look → line: "Muted 1990s hand-drawn cel anime, cel-shaded characters with clean ink outlines, hand-painted watercolor backgrounds, desaturated earthy colors, soft film grain."
  - **Engraving come to life** → look: "a black-and-white copperplate engraving brought to life: every surface built from dense cross-hatching and fine etched lines on aged cream paper, high contrast, no colour, slow deliberate motion" → line: "Black-and-white copperplate engraving come to life, dense cross-hatching, fine etched lines on aged cream paper, high contrast, no color."
  - **Ink wash (sumi-e)** → look: "a sumi-e ink wash painting in motion: flowing black brushstrokes and soft grey washes on textured rice paper, generous empty space, sparse red accents, ink that blooms and drifts like smoke" → line: "Sumi-e ink wash painting in motion, flowing black brushstrokes and grey washes on textured rice paper, sparse red accents."
  - **Shadow puppets** → look: "silhouette shadow-puppet animation: flat black cut-paper figures with jointed limbs, staged side-on against glowing translucent coloured backdrops, with no facial detail" → line: "Silhouette shadow-puppet animation, flat black cut-paper figures with jointed limbs against glowing translucent colored backdrops."
  - **Photoreal documentary** → look: "photoreal historical reenactment lit like a prestige documentary" → line: "Photorealistic historical reenactment, natural film grain, shot like a prestige documentary."
  - **None** → both blank, and the director proposes a look.
- **Intro and outro (branding)** settings: an on/off toggle and two lists of prompts, each prompt with a "covers N lines" number. Defaults are below.
- **Narration** controls:
  - an upload box for the .srt (file picker; also accept pasted SRT text);
  - cut settings: "merge short lines until at least ___ s" (default 6), "longest clip ___ s" (default 15), "absorb pauses into clips" (default on), "correct drift" (default on);
  - buttons "Plan the cut" (a preview) and "Start a new run".
- **Runs**: a list of saved runs with name, date, clip count and progress, plus open and delete.

### 2. SRT parsing

- Decode the file as UTF-8 (strip a BOM), falling back to windows-1252.
- Normalise line endings.
- Find timestamp lines with a regex like `(\d+):(\d\d):(\d\d)[,.](\d{1,3})\s*-+>\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})`. A 1- or 2-digit milliseconds field means tenths or hundredths.
- The text between one timestamp and the next, minus a trailing index-number line, is the cue text. This tolerates missing blank lines and bad numbering.
- Clean the text:
  - strip `<i>`-style tags and `{\an8}` codes;
  - unescape HTML entities;
  - turn multi-line text into one line;
  - collapse whitespace.
- Number the cues 1..N in order and drop empty ones.
- If end < start, set end = start.
- Report how many cues there are, the total duration and any repairs.

### 3. The frame grid (LTX-2 in WanGP; hardcode these values)

- fps **24**.
- A legal frame count is **8k+1**: (frames − 1) % 8 == 0.
- Minimum **17** frames (0.708 s), maximum **481** frames (20.04 s, WanGP's default sliding window for LTX-2).
- `nearest(f)`: anything ≤ 17 → 17, anything ≥ 481 → 481. Otherwise take the legal values just below and just above, and on a tie choose the shorter one.
- The longest clip the cut may plan is `min(nearest(round(maxSeconds × 24)), 481)`, which gives **361 frames for 15 s**.
- Every exported `video_length` must pass this rule. Check this before export and show any failures.

### 4. The cut (deterministic, no AI)

Turn the cues into clips:

1. **Slots**: each cue runs from its start to the **next cue's start**, so the picture holds through the pause after it ("absorb pauses"; when off, a slot is just start→end). The last cue uses its own end. Never run backwards.
2. **Hard breaks** (cue numbers that must start a clip): the first cue after the intro, the first cue of the outro, and, once a treatment exists, every scene's first cue.
3. **Forced groups**: each branded intro or outro prompt's range of cues is always exactly one clip and never merges with anything.
4. **Merge short cues.** Within each stretch between hard breaks, add consecutive cues to a clip until it is at least `merge_min_seconds` long, without letting it pass the maximum length. If the leftover at the end of a stretch is shorter than the minimum, add it to the clip before when that still fits. A merge minimum of 0 means one clip per cue.
5. **Split long clips.** A clip whose span is longer than the maximum becomes ceil(span / max) consecutive parts of equal length.
6. **Frames with drift correction.** Keep a running `drift` (planned − target seconds, starting at 0). For each clip:
   - `want = target − drift` (just `target` when correction is off);
   - `frames = min(nearest(round(want × 24)), maxFrames)`;
   - `actual = frames / 24`;
   - `drift += actual − target`.

   Record for each clip: index, first cue, last cue, part k of n, merged narration text, cue timecodes, slot, target, frames, actual seconds, delta, drift after, and timeline in/out (clips butted end to end).
7. **Warnings**: cues shorter than the 17-frame minimum, how many clips were merged, cues that were split, clips clamped to the ceiling, peak drift over 0.5 s, and a warning when correction is off.

**Cut tab:** a summary (clip count, total time vs narration time, final drift, peak drift), the warnings, a small drift chart over the clips, and a table of clip / cues / frames / seconds / narration. It must scroll inside its own box.

**Re-cut after the treatment:** once a treatment is written, re-plan the cut with scene starts as hard breaks, but **only if no story clip has a prompt yet** (written or edited by hand). Then log "Cut redone so no clip spans two scenes: X clips became Y".

### 5. Branding: fixed intro and outro

Every narration opens with the same four lines (welcome, today's subject, join us, subscribe) and ends with the same four (thanks, share your thoughts, like and subscribe, until next time).

- The intro prompts take the first lines in order, each prompt covering its "covers N lines" count (default 2 + 2). The outro prompts take the last lines in the same way.
- Do no branding if the narration has no more cues than intro + outro lines put together.
- Branded clips get their fixed prompt with source "brand". They are **excluded from everything the AI plans and writes**, and the checker skips them.
- A branded clip the user edits by hand keeps the edit.
- If branding is turned off or a prompt is blanked, that clip goes back to "pending".

**Default intro prompts:**

1. *(covers 2 lines)*
> The heavy stone doors of a towering black basalt doorway swing open on a moonlit plain of pale sand, a carved eye at its crown, and warm golden light spills out across the dunes. The camera glides forward through the opening into a candlelit sanctum lined with scroll niches, toward a carved wooden lectern where a heavy leather-bound tome lifts its cover on its own and its thick pages fan open, candle flames leaning toward them. Cold moonlight outside, warm candlelight within.

2. *(covers 2 lines)*
> The Seeker, a hooded figure in a long indigo cloak, raises a brass lantern beside the open tome, and the smoke above the pages parts around its glow. The camera tilts up to a great stone eye carved in the wall above, which kindles gold from deep in its pupil.

**Default outro prompts:**

1. *(covers 2 lines)*
> The leather-bound tome on the carved lectern slams shut on its own, blowing dust and a curl of smoke from a snuffed candle. The camera rises with the smoke through an opening in the sanctum roof to a moonlit stone courtyard, where hooded seekers in indigo cloaks stand in a circle around a low fire and raise brass lanterns one after another until a ring of gold light surrounds the flames.

2. *(covers 2 lines)*
> A bronze temple bell in a misty stone archway swings once, sending a ripple of gold light through the haze. Beyond the arch, the Seeker, a hooded figure in a long indigo cloak with a brass lantern, walks across moonlit sand into the towering basalt doorway, and the stone doors swing shut behind them. Low angle, locked off.

---

## 6. The director pipeline (the heart of the app)

The AI works like a film director in three stages: **the look → each line's image → the scenes**, which together make the treatment. Then come **the shots**, one call per scene, in parallel. Then a **checker** flags problems, and flagged clips are **rewritten once**. Only the story cues (everything except branded ones) go to the AI. Cues are always shown to the model as `[cue number] text`, one per line.

### 6a. The look (one call, temperature 0.7, maxOutputTokens 24000)

User message: `The narration, N cues, numbered:\n\n[1] …\n[2] …\n\nWrite the look, characters and locations now.`

If the style is fixed (the look setting is not blank), append: `THE STYLE IS FIXED: <look>. Use it as look.style, choose the palette, camera, light and texture to suit it, and design characters and locations that read clearly in this style.` Afterwards, overwrite `look.style` with the fixed look and set `treatment.styleFixed = look`.

System prompt, **use verbatim**:

```
You are the director of a narrated documentary film. The narration is fixed and will be laid over the finished picture as a voiceover. Every shot will be a short AI-generated video clip (LTX-2, up to fifteen seconds, no dialogue).

Read the whole narration and decide how the film looks and who and what appears in it. Answer with one JSON object and nothing else:

{
  "title": "short working title",
  "look": {
    "style": "the visual approach in one sentence",
    "palette": "four to six concrete colours",
    "camera": "lens and camera language in one sentence",
    "light": "the lighting approach in one sentence",
    "texture": "film stock, grain or finish in a few words"
  },
  "characters": [
    {"id": "C1", "name": "short label", "kind": "recurring",
     "tag": "six to ten words that identify them at a glance: role, age and one or two signature features, e.g. the elderly lector priest with a leopard-skin mantle",
     "appearance": "full fixed description: age, build, skin, hair, clothing, distinguishing details"},
    {"id": "C2", "name": "short label", "kind": "example", "lines": "494-500",
     "tag": "...", "appearance": "..."}
  ],
  "locations": [
    {"id": "L1", "name": "short label",
     "description": "architecture, materials, props, time of day"}
  ]
}

Rules:
- Choose the one visual style that best serves this narration over its whole length, and state it concretely (for example: photoreal historical reenactment lit like a prestige documentary; or archival-museum close-ups under raking light).
- Give the film enough variety to carry its whole length: for a long narration, eight to fifteen characters and ten to twenty locations. Characters are the people it shows more than once (for example the accused men, a lector priest, a king, a village healer, a mother and child). Locations are the places it returns to (for example a palace workshop, a temple archive, a village house at night, a desert cemetery, a modern museum store room).
- Two kinds of character. "recurring": people the film follows through many passages (a teacher and pupil, the authors, a scientist). "example": a person the narration brings in to illustrate one point (a millionaire who envies a laborer, a skilled swimmer, a sleepwalker); give their "lines" as the cue range or ranges of that passage, e.g. "494-500" or "120-123, 610-612". An example character appears only in those lines.
- Each character gets a fixed, distinct appearance, and a tag distinct from every other character's. A tag names who they are, never what they are doing. Never show a real modern person's face as a likeness: a modern scholar is seen from behind, as hands at work, or not at all.
- No on-screen text anywhere: no titles, captions or legible writing. Papyri and inscriptions may appear as objects.
- Plain JSON only: no markdown, no comments, no trailing commas.
```

Normalise `kind`: anything starting with "ex" becomes "example", everything else "recurring".

**Cast block.** Build this text once and reuse it in the next two stages:

```
LOOK
Style: …
Palette: …
Camera: …
Light: …
Texture: …

CHARACTERS
C1: name (tag): appearance
C2: name (tag) [example: lines 494-500 only]: appearance

LOCATIONS
L1: name: description
```

**Allowed characters** for cues first..last: every recurring character, plus each example character whose `lines` ranges overlap first..last. Parse ranges like "494-500, 610-612", or a single number. An example character with unreadable lines is allowed everywhere.

### 6b. Line images, then scenes, a chunk of 100 cues at a time (chunks run in parallel)

For each chunk of 100 story cues:

**Call 1: one image per line** (temperature 0.7, maxOutputTokens 24000). User message:

`<cast block>\n\n[if not the first chunk: "The narration just before this stretch ends: <last cue text of the previous chunk>\n\n"]THE LINES (a to b):\n[a] …\n…\n\nGive every line its image now.`

System prompt, **verbatim**:

```
You are planning the picture for a narrated documentary film, one line of voiceover at a time. For each numbered line, decide the single image a viewer should see while hearing it. Each image will become a short AI-generated video clip (LTX-2), so it must be something a camera could film, with something moving in it.

Work from what each line says. The lines around it are there only to help you understand it; the image is for this line. The test: someone watching the clip and then hearing the line would say "yes, that's it".

Answer with one JSON object and nothing else:
{"images": [{"cue": 101, "image": "five to fifteen concrete words"}]}
with one entry for every line given, in order.

Rules:
- Give every cue its image: the one concrete thing a viewer should see while hearing that line, in five to fifteen words.
  * If the line names something a camera could film (an object, a person, an action, a place, an example or comparison), that is the image: a sleepwalker for "a sleepwalker", a die falling for "the falling die", an orator before a crowd for "the orator", an earthworm for "the earthworm".
  * A figure of speech is shown by its meaning, never its literal words: "milk for babes and meat for strong men" is a teacher giving a child a simple lesson, not food. Never show the opposite of the line (printed books for "lip to ear").
  * An abstract line gets a physical image of its meaning from crafts, nature, everyday objects or people: a struck tuning fork, a pendulum, a tide going out, hands shaping clay. Never glowing geometry, lattices, energy, auras or cosmic abstractions.
  * Never readable writing as the subject: no pages being read, type, letters, diagrams or inscriptions shown so they could be read.
- You may use the film's characters and places where a line is about them; the cast list says which characters are examples tied to particular lines.
- Plain JSON only.
```

Keep only images for cue numbers in this chunk, stored as `treatment.images[cue] = image`.

**Call 2: scenes** (temperature 0.7, maxOutputTokens 24000). Show each cue followed, when it has one, by an indented `     image: …` line. User message:

`<cast block>\n\n[same "just before" line]THE CUES TO DIVIDE (a to b):\n[a] text\n     image: …\n…\n\nDivide cues a to b into scenes now.`

System prompt, **verbatim**:

```
You are the director of a narrated documentary film, dividing one stretch of its narration into scenes. The narration is a voiceover laid over the finished picture. Each scene is a run of consecutive narration cues shot in one place, with one visual idea, as a sequence of short AI-generated video clips.

You are given the film's look, its characters and locations, and the cues to divide. Answer with one JSON object and nothing else:

{"scenes": [
  {"first_cue": 101, "last_cue": 108, "location": "L3", "characters": ["C2"],
   "idea": "one or two sentences: what we see and how it carries what the narration says"}
]}

Rules:
- The scenes cover every cue you are given, in order, with no gaps or overlaps.
- Each scene is 3 to 10 cues. Start a new scene where the narration changes subject, place, time or argument.
- Each idea is specific to its cues. When the narration describes people, events, places or objects, show them. When it is abstract (an argument, a book, a date, a scholarly debate), choose a concrete image that carries the meaning: reconstruct the practice being described, show the objects in use, or the world they were studied in.
- Vary the approach. Do not give consecutive scenes the same location or the same lead character unless the narration is clearly continuing one event.
- Spread the cast. No single character leads more than about one scene in five, and about one scene in four has no recurring character at all: a landscape, a crowd, objects, a ritual seen from afar. Use all the locations.
- Every cue already has its image (given after the cue as "image:"), written from the line alone. Keep them: group cues into scenes, and choose each scene's place, cast and idea, so the images can be filmed there. Never change an image to fit a scene's idea; the idea serves the images.
- The scene's location and cast are the default for its lines, not a cage: a line whose image belongs elsewhere gets that image.
- Example characters appear only in scenes covering their own lines.
- Use the given ids for location and characters. Plain JSON only.
```

**Repair the scenes** so they cover every cue of the chunk exactly once, whatever came back:

1. Parse first_cue and last_cue as integers and drop any that fail. Swap a range that is reversed. Sort by first_cue.
2. Walk with a cursor that starts at the chunk's first cue:
   - skip a scene that ends before the cursor;
   - set each scene's first_cue to the cursor, which closes gaps and trims overlaps;
   - clamp its last_cue to the chunk's end;
   - extend the last scene to the chunk's end if needed.
3. If nothing valid came back, use one scene covering the whole chunk.
4. Split any scene over 10 cues into even pieces that keep the same idea.

Once every chunk is done, renumber the scenes 1..n across the whole film and remove each scene's characters that aren't allowed for its cue range. The treatment is `{title, look, characters, locations, scenes, images, styleFixed, sound}`.

Show progress in the log: "look written", "scenes: chunk 3 of 7"…

### 6c. Editable treatment

On the Write tab, show the treatment as **plain editable text** in a large textarea (easy to edit on a tablet) and parse it back when the user saves:

```
TITLE: …

LOOK
Style: …
Palette: …
Camera: …
Light: …
Texture: …

CHARACTERS  (id | name | role: recurring, or example with its lines | short tag | full appearance)
C1 | The Adept | recurring | the gaunt elderly adept in a grey wool robe | …
C2 | The swimmer | example 494-500 | … | …

LOCATIONS  (id | name | description)
L1 | Candlelit library | …

SCENES  (number | cues | location | characters | idea)
1 | cues 5-12 | L1 | C1, C3 | …

IMAGES  (line | what the screen shows while it is heard)
5 | a hooded scholar lifts a heavy brass astrolabe from a shelf
```

When parsing it back, repair the scenes against the narration with the same algorithm as above. Show an error if SCENES is empty. Buttons: "Write the treatment", "Save the treatment", and "Clear it, to write a new one".

### 6d. The shots (one call per scene, run in parallel)

Group the clips into scenes: a clip belongs to the scene that holds its first cue. Branded clips are excluded.

**Words per clip:** `targetWords(s) = clamp(round(10 + 8·s), 35, 130)`, which is about 35 words for 2 s, 90 for 10 s and 130 for 15 s.

**Suggested shot per clip:** an editor's coverage, so neighbouring clips differ. Position 0 in a scene always gets the first item. Otherwise:
- if the clip is under 2 s: `SHORT[(pos + sceneNumber) % 3]`;
- else: `COVERAGE[1 + (pos − 1 + sceneNumber) % 7]`.

```
COVERAGE = [
 "establishing wide of the place, any people small in the frame",
 "medium shot on the main action",
 "close-up of hands at work or the key object",
 "cutaway with no recurring character: the place, an object, the light or the weather",
 "a new angle on the action: low, high or over the shoulder",
 "extreme close-up of a material or texture changing",
 "a reaction: another person, or the same person seen from a distance",
 "wide shot from a different side of the place"]
SHORT = [
 "close-up of hands at work or the key object",
 "extreme close-up of a material or texture changing",
 "cutaway with no recurring character: one object or a play of light"]
```

**User message for one scene.** Sections are separated by blank lines:

1. `THE FILM'S LOOK` followed by the look lines.
2. If the style is fixed: `STYLE, FIXED FOR EVERY CLIP: <look>.\nChoose staging, motion and detail this style renders well, and never contradict it (no photorealistic, live-action or realistic-skin wording when the style is drawn or painted). Do not name the style in the prompts: a style line is added to every prompt automatically.`
3. `LOCATION\n<name>: <description>` for the scene's location.
4. `CHARACTERS (name them by their tag; full appearance at most once, for their first close shot in this scene)`, then one line per scene character who is allowed for this scene's cue range: `name | tag: … | full appearance: …`.
5. `OTHER CHARACTERS YOU MAY USE, only if a line's image calls for one`, then the remaining allowed characters in the same format.
6. `SOUND: ON (end each prompt with one short ambient sound sentence)` or `SOUND: OFF (describe no sound)`.
7. `Previous scene: <idea>`, `THIS SCENE: <idea>` and `Next scene: <idea>`.
8. `CLIPS`, then one line per clip:

   `clip <n> | <seconds, 1 decimal> s | about <targetWords> words | show: <image of line 1> / then <image of line 2> | suggested shot: <…> | [ (part k of n of these lines)] | narration[, 2 lines, one evolving shot]: <merged narration text>`

   - The `show:` images are the line images for every cue the clip covers. **Replace ids inside them**: `C\d+` becomes that character's tag and `L\d+` becomes "the <location name>".
   - Clip numbers are the 1-based render order.
9. **Only on a rewrite:** `REWRITE ONLY THESE CLIPS, fixing the problems listed, and return only them:\nclip 12: problem; problem`.

maxOutputTokens = 8000 + 4 × (sum of targetWords of the clips asked for). Keep only returned clip numbers that were asked for, and collapse whitespace in each prompt.

System prompt, **verbatim**:

```
You write prompts for LTX-2, a text-to-video model: one prompt per clip of a narrated documentary. The narration is a voiceover laid over the finished film; each clip plays under the line or lines of narration shown with it.

What each clip shows:
- Each clip comes with "show": the image its narration calls for. Show that. It outranks the suggested shot, the scene's location and its cast: if the image belongs somewhere else, go there for this clip.
- The suggested shot is only a framing idea for clips whose image leaves the framing open. Never fill a clip with an unrelated cutaway.
- Everything must be something a camera could film: people, hands, objects, places, weather, water, fire, crafts. Never glowing geometry, lattices, planes, energy, frequencies, vibrations, auras, cosmic or ethereal abstractions.
- No readable writing as the subject: never pages being read, type, letters, diagrams, inscriptions or signs. Books and scrolls may appear closed or as objects.

Make it move:
- Every clip has at least one clearly visible movement: a person acts, hands work, something falls, pours, burns, opens, turns, flows or blows. Never a clip of someone standing still, staring, pausing or holding still, and never a frozen scene with only light changing.
- A clip of eight seconds or more plays under several lines: write one continuous shot that develops in time order with them, two or three beats, still one place and no cut. Under three seconds: one simple movement.
- At most one camera move (push in, pull back, pan, tilt, track, crane), or a locked-off frame. Never two or three moves in one clip.

Keep it short and visual:
- Write about the number of words given for each clip, and never much more. Spend them on what moves and where; skip detail the model cannot show at this size (eye colour, rings, stitching, ink on a cuff).
- Characters: name them by their short tag. Give their full appearance only for the first clip in the scene where they are seen up close, and never both tag and full description at once.
- Lead with the action or subject, then the setting, the camera and the light. Vary how prompts begin.
- When the film's style is fixed, never use style words (anime, cel, two-tone, line art, watercolour, ink outlines, painterly, film grain, desaturated): the style is applied separately. Describe what is in the picture.
- Sound: only when the message says SOUND: ON, end with one short sentence of ambient sound, never speech or voices. Otherwise describe no sound at all.
- Concrete, literal language. Never use cinematic, stunning, epic, beautiful, breathtaking, masterpiece, 4k or 8k. No quotation marks.
- Nobody speaks, recites, chants or moves their lips: people act in silence.
- Within a scene, vary shot size and angle from clip to clip as an editor would.
- Each clip is rendered on its own: never refer to other clips ("the same room", "a new angle", "again") or to the prompt's own structure ("two beats", "one continuous shot", "then the shot shifts"). Just describe what this shot shows.

Answer with one JSON object and nothing else:
{"shots": [{"clip": 12, "prompt": "..."}]}
with exactly one entry per clip listed, in the order listed.
```

### 6e. The checker (pure code, case-insensitive regexes)

`issues(prompt, seconds)` returns a list of `{rule, severity, message}`. **Errors** trigger a rewrite; **warnings** are only shown.

- **missing** (error): the prompt is empty.
- **quotation_marks** (error): the prompt contains `"`, `“` or `”`.
- **cut** (error): `\b(cut to|cuts to|cutting to|montage|transitions? to|dissolves? (?:to|into)|fades? (?:to|into|out)|the scene changes|smash cut|jump cut)\b`
- **on_screen_text** (error): `\b(captions?|subtitles?|title card|title page|on-screen text|text reads|which reads|that reads|the words|legible|lettering|printed (?:text|words|title|details|page|letters?)|lines? of (?:text|writing|script)|(?:the|its) text\b|writing notes|writes? (?:a|the|notes)|publication page|book title|signs? reading|letters?|typeset\w*|type case|movable type|lead type|inscri\w+|diagrams?|glyphs?|hieroglyph\w*|calligraph\w*|handwrit\w*|reads? the|reading the|columns? of print)\b`
- **speech** (error): `\b(says|said|speaks|speaking|whispers|whispering|shouts|chants|chanting|sings|singing|narrates|mouths|recites|reciting|murmurs|murmuring|lips (?:move|moving|part)|mouth (?:moves|moving|opens))\b`

  For the sound-like verbs (whispers, whispering, murmurs, murmuring, sings, singing), skip the match if any of the 5 words before it matches a non-human subject: `\b(wind|winds|breeze|air|draft|draught|gust|water|stream|river|current|rain|sea|surf|waves?|leaves|reeds|grass|trees?|pines|flame|flames|fire|embers|sand|dust|smoke|steam|silk|cloth|linen|curtains?|pages?|paper|kettle|engine|machine|bells?|chimes?|strings|wires?|glass|surface|ocean|tide|storm|it)\b`. So "wind whispers" is allowed.
- **meta** (error), where the prompt talks about the film instead of the picture: `\b((?:one|two|three|four|several|a few|few|quiet|slow|\d+)(?: \w+)? beats\b|beats? of (?:continuous )?(?:motion|action)|(?:one|a single) continuous (?:shot|take)|in continuous motion|from (?:a|another) new angle|another angle|the shot (?:then )?(?:shifts|changes|cuts|moves) to|then the shot|the view (?:then )?shifts|the same (?:\w+ )?(?:room|chamber|sea|hall|scene|shot|place|courtyard|archive|angle|crypt|shop|study|street|river|desert|temple|frame|speck|figure|man|woman)|as before|from the previous|than before)\b`
- **abstract**: an error with 2+ distinct matches, a warning with 1. `\b(frequenc\w+|polarit\w+|astral|auras?|ethereal|cosmic|energ(?:y|ies)|lattices?|geometric|radiance|transcend\w*|vibrational|planes? of (?:light|existence|being|mind|matter|reality|consciousness)|pure light|infinite light|metaphysical)\b`
- **static**: an error with 2+ matches, a warning with 1. `\b(remains? (?:utterly |perfectly |completely |entirely )?(?:still|motionless|frozen)|motionless|stillness|unmoving|frozen in place|holds? (?:perfectly |utterly )?still|stands? (?:perfectly |utterly )?still|sits? (?:perfectly |utterly )?still|pauses?|stationary|without moving)\b`
- **camera_moves**: an error when **2 or more distinct moves** are found. Count each match by its first word, stripped of `es`, `s` or `ing`, so "pans" and "panning" count as one move. `\b(push(?:es)? (?:in|forward|closer)|pull(?:s)? (?:back|away|out)|pans?|panning|tilts?|tilting|tracks? (?:forward|backward|back|alongside|left|right|with|along)|tracking|dolly|dollies|cranes? (?:up|down)|orbits?|arcs? around|zooms?|zooming|glides? (?:forward|back|along|across|toward|towards)|drifts? (?:forward|back|left|right|sideways|laterally|closer|toward|towards))\b`
- **Length**: more than 1.6 × target words is **too_long** (error); more than 1.25 × is **long** (warning); fewer than 0.5 × is **too_thin** (warning).

Scene-level checks, run after a scene is written:
- **Same opening** (error on the later clip): two consecutive clips start with the same first 3 words. Message: "opens the same way as clip N; begin with something else".
- **Style words** (error when the style is fixed): `\b(anime|cel[- ]shaded|cell[- ]shaded|cel|cells?(?= highlights| shading)|watercolou?r|ink outlines?|hand[- ]drawn|hand[- ]painted|two[- ]tone|flat shadows?|line[- ]art|painterly|desaturated|film grain|engraving|cross[- ]hatch(?:ed|ing)?|sumi[- ]e|ink wash|cut[- ]paper)\b`
- **Near duplicates** (error on the later clip): build each prompt's set of three-word shingles (lowercase words `[a-z']+`). A Jaccard similarity of 0.35 or more with an earlier clip in the scene means "too similar to clip N; change the shot size, angle and subject".

**Rewrite once.** If a scene has any errors, make one more shots call for that scene with the REWRITE section listing each flagged clip's problems, and merge the results. Then re-check. Store each clip's remaining errors and warnings, and a "rewritten" flag. Never loop more than once.

### 6f. Write tab

- Buttons: **Write the treatment**, **Write the prompts**, **Stop**, **Reset unedited clips** (clears AI-written prompts, keeping branded and hand-edited ones), and **Re-check every prompt**.
- "Write the prompts" writes the treatment first if there is none. It writes only scenes that still have clips without a prompt, so a stopped or failed run can resume.
- A progress bar showing clips done / total, scenes done, and how many have errors.
- A live log with timestamps.
- A usage line: tokens in / out / thinking and ≈ $ cost.

### 7. Clips tab

- One card per clip: clip number, cue range, part k/n, frames and seconds, source badge (brand / AI / edited), and status. Show the narration in muted text and the **prompt in an editable textarea**, with a word count against the target.
- Show the flags as red (error) or amber (warning) chips with their messages.
- **Saving an edit** marks the clip "manual", so it is never overwritten by a bulk run, and immediately re-checks its whole scene.
- A **Regenerate** button on a clip rewrites just that clip with its scene context. This is the same scene call, with the REWRITE section listing only this clip and "write a fresh alternative" if it has no flags.
- A filter (every clip / rule violations only / anything flagged / not written yet / failed / edited by hand) and a search box over prompts and narration.
- Long lists must stay smooth: render lazily or paginate 50 at a time.

### 8. Export tab

- **Settings:**
  - Model type, default **`ltx2_22B_distilled_1_1`**; also suggest `ltx2_25_22B_distilled` and `ltx2_22B_distilled`.
  - Resolution, default **`1280x704`** (LTX-2 needs multiples of 64; a portrait option is 704x1280).
  - First queue id, default 1.
  - settings_version 2.83.
  - **LoRAs on every clip**: a textarea with one `file | strength | trigger` per line, default `anime90s-step00053000.comfy.safetensors | 1 | ANIMSTY`.
- **The final prompt for a clip** is put together like this:
  1. Add the style line at the start or end. Skip it if it is blank or already in the prompt, and add a final "." if it is missing.
  2. Put the LoRA trigger words at the very start, comma-joined and followed by ". ". Skip any trigger already in the prompt.

  Example: `ANIMSTY. The Seeker raises a brass lantern…`
- **queue.json** (the exact shape WanGP loads, a bare JSON array):

```json
[
  {"id": 1, "params": {
    "model_type": "ltx2_22B_distilled_1_1",
    "settings_version": 2.83,
    "prompt": "ANIMSTY. …",
    "video_length": 209,
    "resolution": "1280x704",
    "activated_loras": ["anime90s-step00053000.comfy.safetensors"],
    "loras_multipliers": "1"
  }}
]
```

  Leave out `activated_loras` and `loras_multipliers` when there is no LoRA. With several LoRAs, the multipliers are space-separated.
- **manifest.json** contains:
  - the header fields: generated_by, srt file name, model_type, resolution, fps, the frame rule described in words, clip_count, total_frames, total_seconds, total_timecode (HH:MM:SS.mmm), narration_seconds, final_drift_seconds, final_drift_frames, peak_drift_seconds, the cut settings, loras, and the style line;
  - **`clips`**, with one row per clip: render_order, queue_id, cue, cue_last, part ("k/n" or ""), frames, seconds, timeline_in, timeline_out, timeline_in_s, timeline_out_s, narration_in, narration_out, cue_seconds, slot_seconds, clip_minus_slot, drift_after, drift_after_frames, flags (e.g. "1 error: camera_moves; 2 warning: long,static"), prompt and narration.
- **manifest.csv**: the same clip rows with a header row. Write it as UTF-8 with a BOM so spreadsheet apps open it correctly.
- **Before exporting**, list clips that still have errors, have no prompt, or have failed, plus any illegal frame count. Show a "Write queue.json and the manifest" button that refuses while problems remain, and an **"Export anyway, flags and all"** button.
- **Downloads**: each file has a download button (Blob + `<a download>`), plus a "Download all (.zip)" button (use JSZip). File names start with the run name.
- **Branding-only export**: also offer "Export only the intro and outro clips" as a separate queue.

---

## UI and design notes

- Dark theme by default with a light-theme toggle, calm and readable. Use a serif accent font for headings to suit the occult theme, and a clean sans font for UI text. Use a muted gold accent.
- Tabs are sticky at the top. Each tab is a column of cards.
- All numbers have units ("8.7 s", "209 frames").
- Every long operation shows progress and can be stopped. Nothing blocks the UI.
- **Errors are written for a person:** say what failed and what to do. Example: "Gemini's rate limit: waiting 40 s and retrying (2 of 5)", not a stack trace.
- A small "?" help popover on each card explains it in one or two sentences.

## Acceptance checks (please test these yourself)

1. A 20-cue SRT with lines 1–3 s long gives clips of about 6–9 s, none longer than 15 s, every `video_length` passes (n − 1) % 8 == 0 and 17 ≤ n ≤ 481, and the final drift is under 0.05 s.
2. With branding on, the first 4 and last 4 cues become 2 + 2 branded clips with the default prompts, and the AI never sees those cues.
3. The checker flags "The camera pans left and then tilts up." as camera_moves (error), "the wind whispers through the reeds" as nothing, and "A monk speaks to the crowd" as speech.
4. The treatment text round-trips: save it, reload the page, and it parses back to the same scenes, characters and images.
5. Stopping mid-run keeps the finished scenes, and "Write the prompts" resumes with only the unwritten ones.
6. The exported queue.json is a bare array with exactly the keys shown, and every prompt starts with "ANIMSTY. ".
