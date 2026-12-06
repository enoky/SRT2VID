# Storyboard bundle format (version 1)

SRT2VID's Export tab writes `<run>_storyboard.zip` for a chained WanGP queue runner. The runner
makes a reference image for each returning character and location, then generates every clip
with a MiniMax H3 Ref2VA model that is given those images. The bundle holds all the story logic,
so the runner only has to run the stages in order and fill in file paths.

## Zip layout

| Path | Content |
| --- | --- |
| `storyboard.json` | The stages and their tasks, described below. Required. |
| `manifest.json`, `manifest.csv` | The same manifest as the plain export. They map each clip's `queue_id` to its timeline position, for editing. The runner ignores them. |
| `references/<key>.<png\|jpg\|jpeg\|webp>` | Optional. An image supplied for a reference task. The runner uses it and does not generate that task. SRT2VID does not write these yet; a user can add them to the zip by hand. |

## storyboard.json

```json
{
  "format": "srt2vid-storyboard",
  "version": 1,
  "generated_by": "SRT2VID",
  "title": "Working title",
  "srt_file_name": "narration.srt",
  "pause_after": [],
  "stages": [
    {
      "name": "references",
      "tasks": [
        {
          "key": "char_C1",
          "label": "The seeker (C1)",
          "params": {
            "model_type": "minimax_h3_image_pruned",
            "settings_version": 2.83,
            "prompt": "A character reference sheet of one person: ...",
            "resolution": "1024x1536",
            "image_mode": 1,
            "batch_size": 1
          }
        }
      ]
    },
    {
      "name": "video",
      "tasks": [
        {
          "key": "clip0001",
          "label": "Clip 1 (cues 1-3)",
          "queue_id": 1,
          "params": {
            "model_type": "minimax_h3_fasth3_omni",
            "settings_version": 2.83,
            "prompt": "subject_definitions:\n<Subject 1> is the person in <Picture 1>, ...",
            "video_length": 141,
            "resolution": "1280x704",
            "video_prompt_type": "I",
            "image_refs": ["@char_C1", "@loc_L3"]
          }
        }
      ]
    }
  ]
}
```

- `format` and `version`: a runner refuses a bundle whose format it does not know, or whose
  version is newer than it supports.
- `stages`: run in the order given. Version 1 always has `references` then `video`. Either may be
  empty.
- `pause_after`: stage names after which the runner stops and waits for the user to resume, so
  the reference images can be checked or replaced first. Empty means the whole bundle runs
  without stopping.
- `key`: unique across the bundle and safe in file names (`A-Z a-z 0-9 _ -`). Reference keys
  start with `char_` or `loc_`; video keys are `clip` plus the four-digit queue id.
- `params`: WanGP task settings, the same as a `params` object of a WanGP `queue.json`. Settings
  left out take the model's defaults.

## Placeholders

In the `image_start`, `image_end` and `image_refs` params, a string that starts with `@` names
the `key` of a task in an earlier stage, for example `"@char_C1"`. Before running a stage, the
runner replaces each placeholder with the absolute path of that task's result. These params may
be a single string or a list; the runner keeps the shape.

A placeholder that names no earlier task, or a task that produced no result, is an error for that
video task. The runner reports it and skips the task rather than running it without the image.

## Results

The runner names each result after its task: WanGP's `output_filename` is set to
`<key>_seed{seed}`, so a reference comes out as `char_C1_seed123456789.png` and a clip as
`clip0001_seed987654321.mp4`. A task whose result already exists is skipped, so a run can
resume after an interruption. If several results exist for one key, the newest is used.

## Video prompts

A clip with references gets the six-section prompt Ref2VA expects: `subject_definitions`,
`summary`, `retention_analysis`, `detailed_description`, `overall_soundscape` and
`non_diegetic_music`. `<Picture N>` is the Nth entry of `image_refs`, and `<Subject N>` is bound
to it. Sections are separated by single line breaks, never blank lines, because WanGP reads a
blank line as the start of a new sliding window.

Characters come first in `image_refs`, at most four per clip, then the clip's location. A character
gets a reference image when the treatment marks them recurring or when two or more clips show them.
A clip's location is the place its lines' planned images name (the place of the first image showing a
person, when they name several), else its scene's location. The `summary` describes the clip's own
planned images, with IDs written out as words; a place other than the clip's location is left out of
it, as the shot description leaves it out. `overall_soundscape` is the shot's "Audio:" sentence when
sound is on, else the quiet ambience of the clip's location. The reference sheets carry the look's
style line without quality buzzwords such as "cinematic". A clip
with no references (an intro or outro clip, for example) keeps its plain prompt and an empty
`video_prompt_type`.
