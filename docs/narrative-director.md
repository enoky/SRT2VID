# Directing an H3 essay

## Planning and editing

The narrative director defaults to a full description of 350–500 words per video task. Compact mode targets 100–160 words. Full mode requests opening, action and ending separately for each shot and joins them as continuous prose. Both modes use a separate opening still. Filter the storyboard by motion word count to inspect misses. A length miss alone does not trigger paid rewrites. These targets describe the same amount of action. The longer version spends more words on staging, motion and physical response. The default follows [MiniMax's guide](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md) and remains subject to render testing.

The outline covers the entire timed script. Each batch of up to 32 cues receives the outline, earlier motifs and reference IDs, adjacent images and upcoming narration. Before creating the library, the planner checks for screen content, a person assigned to multiple places without a reveal, and age variants. Each batch of up to 32 flagged cues adds one targeted Gemini call. The library describes only the selected assets. The director can use a single shot for several cues, change visual worlds in a passage, or hold an image across a deliberate pause.

On the Write tab, each storyboard entry shows its narrative purpose separately from the compiled prompt. Locking an idea protects concept and staging while allowing the writer to repair its wording. Editing text on the Clips tab protects the entire shot from automatic rewriting. Keep reference tokens such as `{C1}` in the video direction and in the still if visible there. Remove unwanted assets under **Direct this shot** before editing the wording.

A new H3 run starts without stock branding. Previously customized brand sequences can still apply. Check the branding checkbox in Setup. Older runs with no saved director setting continue using their original director. Settings schema 8 adds optional fields to existing IndexedDB records without rebuilding stores. Resetting generated text preserves the storyboard, branding and manual work.

## Timing

Use the SRT and word timings from the same SubGen transcription and padding pass. Import the SRT first. Replacing its text clears the optional alignment. Rows are `[word, startSeconds, endSeconds]`. Unaligned words are skipped. Matching the quoted phrase within the subtitle and near its estimated position enables a word-timed cut. Ambiguous matches fall back to the word position estimated from SRT text. A change of setup or contrast between merged cues uses the second cue's start time.

The editor prefers separate shots at important boundaries. Each H3 task contains 107–362 frames on the 17k+5 grid at 24 fps. A merged task can contain one additional shot at a local frame boundary, leaving at least one second on either side. This is a requested model transition. Check actual timing after rendering. Clear an unreliable cut under **Direct this shot** and rewrite the clip.

## Review

Writing and review use batches of up to five clips. Scores from zero to five are weighted by relevance (35%), clarity (20%), interest (15%), educational value (15%), progression (10%) and continuity (5%). A concrete review finding triggers up to two repair attempts even at a high score. Blocking errors, scores below 75/100 and relevance below 4/5 also trigger repair. Use **Repair flagged clips** to retry remaining findings on saved runs. Existing written runs keep their original timing. Start a new run for a fresh cut. Relevance must be preserved unless a clean repair removes an export blocker. In that case a drop from 5 to 4 is allowed. Remaining subjective concerns are warnings. Review scores are model judgments, not human evaluations of rendered footage.

The outline, completed beat batches, treatment, written batches and reviews are saved locally. On a stop, reload or spending limit, **Write the prompts** resumes from saved work. The call estimate excludes repair rounds and retries. API usage is recorded from Gemini responses. For a different plan or director, create a separate run.

## Compare renders on RunPod

The prompt compiler follows [WanGP's H3 instructions](https://github.com/deepbeepmeep/WanGP/blob/57dacc42903f0e7e7bff46c771edf6f232d5a801/models/minimax_h3/prompt_enhancer.py). To reproduce the inspected version use `WANGP_REF=57dacc42903f0e7e7bff46c771edf6f232d5a801` with the existing WanGP-runpod setup. No runner schema change is required.

For the Mind and Hermes example, export two runs with different names, equal resolution, the same style, branding off and the same model. Use Legacy for one and Narrative for the other. Select matching passages by cue.

```sh
npm run render-sample -- legacy_storyboard.zip 1,6,16,26,28,38,55,71,72,100,103,114
npm run render-sample -- narrative_storyboard.zip 1,6,16,26,28,38,55,71,72,100,103,114
```

The command writes a new `_sample.zip` for each run and refuses to overwrite one. It keeps only the selected video tasks, their dependencies, and a `comparison.json` mapping. Each cue selects its first covering clip. Merged cues can share a clip and seed. If fewer than twelve unique tasks remain, choose additional nearby cues. Use separate runner output folders so the runner's resume logic does not reuse another sample's videos.

Check opening curiosity, the history passage, instantaneous arrival, anxious repetition, the underlying analogy, the ship's hold, stillness, the perspective shift and the final callback. For each clip record relevance (0–5), which version works better, cut accuracy, artifacts, usable takes, time and cost. Aim for at least 11 of 12 clips at 4/5 relevance and a preference for the narrative version on at least 9 of 12 comparisons.

For a detail-length comparison, use identical opening images and seeds. In the runner replace the reference sheets and first frames with the originals only for clips with matching subjects, staging and timing. Exclude unmatched clips from that comparison. Inspect SubGen's `--review` copy alongside narration before committing to a full render.

## Offline regression

```sh
npm run lint
npm test
npm run build
NARRATION_SRT=/path/to/narration.srt node --import tsx src/utils/narrative.test.ts
```

The final command runs the pipeline with deterministic Gemini stand-ins and the provided subtitle timings. It checks coverage and export structure without sending the script or spending API credits.
