# Storyboard bundle format (versions 1 and 2)

SRT2VID's Export tab writes `<run>_storyboard.zip` for a chained WanGP queue runner. The runner
makes a reference image for each returning character and location, then (with first frames on, the
default) a still of each clip's opening drawn from those images, then generates every clip with a
MiniMax H3 Ref2VA model that is given those images and starts on its frame. The bundle holds all the story logic,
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
            "prompt": "A full-length character reference sheet of one person: ...",
            "resolution": "1024x1536",
            "image_mode": 1,
            "batch_size": 1,
            "activated_loras": ["https://huggingface.co/DeepBeepMeep/MiniMax-H3/resolve/main/loras/minimax_h3_pdmd_2nfe_bf16.safetensors"],
            "loras_multipliers": "1.0",
            "num_inference_steps": 4,
            "guidance_phases": 1,
            "guidance_scale": 1
          }
        }
      ]
    },
    {
      "name": "frames",
      "tasks": [
        {
          "key": "frame_clip0001",
          "label": "First frame of clip 1 (cues 1-3)",
          "narration": "He had walked for three days before the tower came into view.",
          "params": {
            "model_type": "minimax_h3_image_pruned",
            "settings_version": 2.83,
            "prompt": "<Picture 1> shows the seeker in the belted tunic (The seeker): keep their face, ... A new picture made from these: a single still frame, the opening moment of a film shot. ...",
            "resolution": "1280x704",
            "image_mode": 1,
            "batch_size": 1,
            "num_inference_steps": 4,
            "video_prompt_type": "I",
            "image_refs": ["@char_C1", "@loc_L3"]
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
          "narration": "He had walked for three days before the tower came into view.",
          "queue_id": 1,
          "params": {
            "model_type": "minimax_h3_fasth3_omni",
            "settings_version": 2.83,
            "prompt": "subject_definitions:\n<Picture 1> is the first frame of [Shot 1]: ...\n<Subject 1> is the person in <Picture 2>, ...",
            "video_length": 141,
            "resolution": "1280x704",
            "video_prompt_type": "I",
            "image_refs": ["@char_C1", "@loc_L3"],
            "image_prompt_type": "S",
            "image_start": "@frame_clip0001"
          }
        }
      ]
    }
  ]
}
```

- `format` and `version`: a runner refuses a bundle whose format it does not know, or whose
  version is newer than it supports. Version 2 adds one thing: a placeholder may name a task listed
  before it in its own stage (see Placeholders). SRT2VID writes version 2 only when a bundle has
  such a placeholder, so other bundles still run on a version 1 runner.
- `stages`: run in the order given. SRT2VID writes `references`, then `views` when a frame is seen
  from a story place's fixed view, then `frames` when first frames are on, then `video`.
  `references` and `video` may be empty; `views` and `frames` are left out when they would be.
  A runner should not assume these names: it runs whatever stages the bundle lists.
- `pause_after`: stage names after which the runner stops and waits for the user to resume, so
  the reference images can be checked or replaced first. Empty means the whole bundle runs
  without stopping.
- `key`: unique across the bundle and safe in file names (`A-Z a-z 0-9 _ -`). Reference keys
  start with `char_` or `loc_`; video keys are `clip` plus the four-digit queue id, and a clip's first
  frame is `frame_` plus its video key (`frame_clip0001`). A story place seen from one of its views is
  its location key plus the view's key (`loc_L1_passenger`).
- `narration` (optional, frame and video tasks): the clip's narration on one line. The runner shows
  it in the captions and details of the first frames, so each can be checked against what is said.
  Runners ignore it otherwise.
- `params`: WanGP task settings, the same as a `params` object of a WanGP `queue.json`. Settings
  left out take the model's defaults.

## Placeholders

In the `image_start`, `image_end` and `image_refs` params, a string that starts with `@` names
the `key` of a task in an earlier stage, for example `"@char_C1"`, or (version 2) of a task listed
before it in the same stage. Before running a stage, the runner replaces each placeholder with the
absolute path of that task's result. These params may be a single string or a list; the runner
keeps the shape.

A stage whose tasks name tasks of the same stage runs in waves: each wave runs every task whose
results it needs exist, then the next wave runs those that waited for it, until nothing is left
that can run. Each wave is one WanGP run, so the model loads once per wave.

A placeholder that names no task listed before it is an error in the bundle. One that names a task
that produced no result is an error for that task: the runner reports it and skips the task rather
than running it without the image.

## Results

The runner names each result after its task: WanGP's `output_filename` is set to
`<key>_seed{seed}`, so a reference comes out as `char_C1_seed123456789.png` and a clip as
`clip0001_seed987654321.mp4`. A task whose result already exists is skipped, so a run can
resume after an interruption. If several results exist for one key, the newest is used.

## First frames

With first frames on, every story clip (not an intro or outro clip) gets a task in the `frames`
stage that draws its opening still with the image model (H3-Image Pruned by default). The frame:

- is drawn at the video's own `resolution`, editing with the same pictures the clip gets
  (`video_prompt_type` `I`: the exact output size), or from text alone when the clip has none;
- is described by the clip's written first frame (prompts written with first frames on give a still
  frame and a motion from it), or else by the opening of the clip's prompt: its sentences before the
  first camera move, each cut before a later change (", then ..."); either way with a line naming
  what each picture is and what to keep;
- uses the pDMD 4-step settings of WanGP's "pDMD 4 Steps" profile when the image model is H3-Image
  and fast images are on, as the reference images do.

The clip then starts on it: `image_prompt_type` `S` and `image_start` naming the frame. Its
`detailed_description` is the motion alone when the clip was written with a frame, since the frame
already holds the setting; a clip that does not start on a frame gets the frame and the motion
together. Ref2VA shows
a start image before the general references, so the frame is `<Picture 1>` of the video prompt and
`<Subject N>` is bound to `<Picture N+1>`; a clip carries at most eight references beside its frame.
`pause_after` lists `frames` by default, so the frames can be checked, set aside for regeneration or
replaced in the runner before the video stage.

With continuity on (the default), a frame that shows the place and has people in it also gets the
latest earlier frame of the same scene in the same place that also shows the place and shares one
of its people, when the planned images of both clips name that place themselves (by ID or in
words). H3-Image copies a frame it is given whole: its framing, and its people where they stood,
facing the way they faced. In the XEh0001b run a close-up drawn from a wide frame came out as that
wide frame, a woman asked to walk up the stairs walked down them as in the earlier shot, and a
frame without the woman came out as the one before it. So a close-up, macro or overhead frame, a
frame with nobody in it, and a frame with none of the earlier frame's people are not chained. A
clip that only took the scene's place by default, such as a flashback, is no continuation and is
not chained; object shots with no place are never chained; and a car frame after a cutaway still
follows the car frame before it. The placeholder goes last in `image_refs`, so the other pictures
keep their numbers, and the prompt says `<Picture N> is an earlier shot of this scene with the same
people: carry over their clothes, what they hold and its state; keep its light unless this frame
describes another. Take nothing else from it: not its framing, not anyone's pose or place in it,
and no person or loose object this frame does not describe.` The frames then run in waves, and the
bundle is version 2.

With place continuity on (the default), a frame that shows the place and has no earlier frame of
its scene to follow does not start afresh when the film already drew that place: it also gets the
first frame the film made in that location (the same location ID, so not another visit to it),
last in `image_refs`, with the
line `<Picture N> is an earlier shot in this same place: the parts of the place this frame also
shows look as they do there ...` (the exact wording is `SAME_PLACE_LINE` in `src/utils/storyboard.ts`: only the place
carries over, never that shot's people or loose objects). The anchor is the first frame in the
place that shows the place itself with nobody in it: a close-up, macro or overhead frame of a
detail is passed over, and so is a frame with people, which brought them back in the same pose. A
close-up is never given an anchor, and a bare emblem ground is never anchored. The anchor is drawn
from the reference pictures alone, so this adds at most one wave. A frame is never given both lines.

A place's layout tells left and right as a person in it sees them. The frame prompt also carries
the camera sentence of the view the frame is seen from (`This frame's camera: ...`), which says what
the camera sees on each side, so a camera that faces the person does not mirror the room. With
camera views off, that is always the place's first view, the one its picture is drawn from (see
Camera views). The export summary names frames whose text puts a fixed thing on the other
side than their view does. The clips keep their own pictures: only the frames chain. Setting a frame aside in the
runner also sets aside the later frames drawn from it, unless that is unticked.

## Another visit to a place

When the story visits one physical place at two times or in two states (the car parked in this
morning's rain, the same car on yesterday's drive home), the treatment keeps two locations, so each
keeps its own light and story details, and marks the second `sameAs` the first (`L4 | Sunset Drive |
story | same as L1 | ...` in the treatment text). Its reference task then takes `"image_refs":
["@loc_L1"]` and redraws that picture: `<Picture 1> shows ... Draw the same place on another visit
... Keep the place itself ... The light, the weather and the state of things follow this
description, not <Picture 1>.` The first visit is listed before it, and drawn even when no clip
uses it. Such a bundle is version 2, and the runner draws the second place in a later wave.

## Emblem spaces

Besides story places and symbolic places, a treatment can have emblem spaces (`L9 | Night sky over
still water | emblem | ...`): plain grounds with no architecture, such as a night sky over black
still water, a gold ground like an illuminated page or a mist plain at dawn. They host the lines
that state a principle outright, as one or two solid symbols set out as on an emblem plate, or a
character placed there like a figure on one. An emblem space's picture is drawn once, empty: `A
bare open ground, ... The whole picture is this one ground and its sky or light, edge to edge, with
nothing standing on it: ...`, and `Nothing grows on it: no trees, grass or plants anywhere.` unless
its description names plants. In the XEh0001b run, "a flat-on view of the whole ground" came back as
a girl in a forest on a gold floor, and black water as a night meadow with a pagoda. A frame
there says `<Picture N> shows ..., a bare open ground: keep its ground, light and colors, and add
only what this frame describes.` No prompt for the image or video model says "emblem": the models
draw the word itself, as a crest or a laurel wreath on the ground. In a clip, its subject is `the plain ground shown in
<Picture N>`, and the retention line keeps the ground, its light and colours while the symbols on
it and the framing follow the shot. Emblem spaces get no layout or views. Like a symbolic place,
an emblem space is outside the story's time: showing a story person there does not move them in the
story, and each one hosts at most about one image in eight.

A symbol never doubles what the ground's sky already holds. In XEh0001b, the black water was lit by
a crescent moon, and an image set "a golden sun-disc and silver crescent moon face each other" on it,
so the clip raised a second moon out of the water beneath the first. The treatment's final check now
plans such an image again (`adds another moon on L16, whose sky already has one`): the symbols meet
the sky's own moon or sun ("a golden sun rising to face the low moon"). A moon or sun the image
introduces with "a", "an", "another", "second", "two" or "both" counts; "beneath the silver crescent
moon" is the sky's own.

When the treatment's images are written out for the shot writer and the clip summaries, "in" before
a place named after a surface or a thing one stands at becomes "on" or "at": "At the Kitchen Table",
"On the Commuter Bus", "At the Moonlit Lake", never "In the Kitchen Table" or "In the Moonlit Lake",
which puts the person in the water.

## Camera views

A story place can have a layout (where its fixed things are) and two or three fixed camera views,
from the treatment's `LAYOUTS` and `VIEWS` sections. A symbolic place can have a layout too, but no
views. When a place has several of one thing that differ, its layout says which is which: in the
XEh0001b run, a hall whose "three open archways framing green terraced hills, blue sea waves, and
cloud-filled sky" had no layout was drawn with hills in every archway, and a frame looking out at the
sea put the sea in every one. The layout ("the left archway frames the green terraced hills, the
middle one the blue sea, the right one open cloud-filled sky") goes into the place's picture and
every frame, and the shot writer is told to say what each opening in view shows. The views are drawn only with the "camera views" option, off by default: in
the first run, H3-Image kept the place picture's camera in every view, so the views added no angle
and contradicted the frames that named them. Without it, a place with views has one picture, drawn
from its first view (`Seen from the passenger seat: ... A wide view from there that shows as much of
the place as that camera can`). H3-Image keeps a place picture's side of the room in every frame, so
the shot writer is given only that camera (`seen from (...): passenger = ...`) and told to write each
frame from that side: closer or wider, higher or lower, but never from the opposite side, and with
people facing the way the layout faces them. In the XEh0001b run, frames written from the window
side put the woman behind her desk facing the camera, though the desk faces the window. The frame
prompt says the place picture is `from this frame's side ... with the camera on the same side of the
place, only closer, wider, higher or lower as this frame needs`, and the export summary names the
frames written from another view, to reset and rewrite. A place without views keeps "seen from the
angle this frame needs", and the shot writer is told it has one wide picture too: never a reverse
angle or a view from the far side looking back.

A frame with people beside a pool, lake, sea, fountain or basin (in its still or in its place's
description) adds `Nobody is in the water: each person stays on dry ground, stone or a deck beside
it, with their legs and feet out of the water.`, unless its still puts someone in the water (wading,
swimming, knee-deep, in the water). Told a man "sits upright on the stone edge facing the water", the
image model sat him in the reflecting pool. The shot writer is also told to say what each person
sits or stands on and where their legs are ("sits cross-legged on the paving beside the pool").
On an emblem ground that is all water (black still water with no shore, rock or platform in its
description), or when the still walks or stands someone on the water ("walks slowly across the
mirror-still black water"), there is no dry ground beside it, so the line is instead `Nobody sinks
into the water: each person is on top of it as on solid ground, resting on its still surface, with
their feet and legs never under it.`

Only water counts. A fountain pen, sunlight that "streams" through a window, and an olive tree in
"its carved stone basin" add no line: in the XEh0001b run those put "Nobody is in the water" into 17
frames of a study, a kitchen, an office and a courtyard. A stream counts when the still names it
("a clear stream", "the stream"), and a basin when it holds water ("a basin of still water", "a
water basin").

A close, macro or overhead still loses the word "establishing" from its opening
(`withoutEstablishingClose`): the image model reads it as a wide shot, and "An establishing close-up
at the water's edge" came out as the whole beach. The shot writer is told to call only a wide frame
establishing, and to size each small thing in a close frame against a hand ("a toy boat the length
of a hand"): told only "a small carved wooden boat beside a chair", the model drew the boat as big as
the chair.

A frame with no cast says `No people anywhere in the picture.`. When its still names hands ("a hand
turns the dial"), it says `No people anywhere in the picture apart from those hands: no face, figure
or body.` and asks for the hands to be posed naturally. A hand used only as a size ("shoes the size
of a child's hand", "the length of a finger"), a clock's hands, and a left-hand or right-hand wall
are not hands in the picture (`stillShowsHands`). In the XEh0001b run, five empty frames were told to
show "those hands" for these.

With camera views on, when a clip's first frame is seen from one of them (the view the shot writer
picked, else the one the frame's words name), the bundle:

- draws the view in the `views` stage, editing the place's own picture (`image_refs: ["@loc_L1"]`,
  `video_prompt_type` `I`) with the camera moved: the prompt calls the place's picture an overview
  from one camera position, says where the new camera stands, tells the model not to keep the old
  camera's position, angle or framing, and keeps every fixed thing, design, material and color.
  People named in the view's camera line are taken out, since the view is drawn empty;
- gives the frame and the clip that view's picture in place of the place's own.

`pause_after` names `views` rather than `references` when there are views, so the check before the
frames covers them too. A place's own picture and its views carry its layout in their prompts, as
does each frame.

## Styles in pictures

The image model draws the words of a style line as content. "(deep greens, clear sky blues, warm
skin tones and golden light)" and "lush" grew trees on a bare plain, a meadow round black water and
ivy in an office stairwell (XEh0001b), so every place picture and every frame drops the colour
examples in brackets and the word "lush" (`placeStyle` in `src/utils/storyboard.ts`). A place
picture or frame with nobody in it also drops the style's people, and a bare emblem ground its
backgrounds. A picture whose own words set it at night or in a dim, closed space (a frame's still,
or a place's name and description) drops "but never dim or grey" (`styleForLight`), which lit night
water like an afternoon and opened a battened ship's hold to the sky to light it.

A closed place (a ship's hold, a cellar, a crypt, a cave) whose description names no window gets
`The place has no windows, portholes or skylights, and no gaps to the sky in its walls or ceiling:
its only daylight is the light described here.` in its picture and every frame there
(`sealedPlaceLine`). In the XEh0001b run, a hold lit only by "a narrow seam of bright daylight
slipping beneath a heavy timber hatch" came back with portholes down both sides and the sky between
the deck planks, and every frame there copied them. New treatments are also told to name a closed
place's openings and say it has no others. A
character sheet says `They wear only the clothes and accessories named here, nothing added (no
sash, scarf, cape, ...)`, listing the common ones its description does not name: the image model
gave a plain tunic a blue sash and a teal cape, which then came and went between shots.

A character sheet is drawn full length: `The whole body is in the picture, from the top of the head
down to the feet and footwear, with empty grey space above the head and below the feet: never cut
off at the knees or waist.` Told only "full figure from head to toe", three of the five XEh0001b
sheets stopped at the knees or thighs, so every frame made up the person's legs and shoes anew.
New treatments also name each character's whole outfit down to the feet, footwear included.

When a character is a child or a teenager (`teenage boy`, `the girl in the yellow jacket`, `a
ten-year-old`), their sheet and every frame they are in drop the style's "adult" ("realistic adult
characters" becomes "realistic characters"): the style drew Tat, a teenage boy, as a grown man
(`styleForPeople`).

A place picture drawn from a view says `every seat empty` only when the place has seats (a car, a
bus, a desk chair, a camera at seated eye level), so a stairwell is told nothing about seats.

## Video prompts

A clip with references gets the six-section prompt Ref2VA expects: `subject_definitions`,
`summary`, `retention_analysis`, `detailed_description`, `overall_soundscape` and
`non_diegetic_music`. `<Picture N>` is the Nth entry of `image_refs`, and `<Subject N>` is bound
to it. A character's exact tag in the shot becomes their `<Subject N>`; a tag Gemini paraphrased (the
elder in the dark-blue linen coat, for the midnight-blue one) is first put back word for word, in the
clip and in its frame, so it binds too. Sections are separated by single line breaks, never blank lines, because WanGP reads a
blank line as the start of a new sliding window.

Characters come first in `image_refs`, at most four per clip, then the clip's location. A character
gets a reference image when the treatment marks them recurring or when two or more clips show them.
A clip's location is the place its lines' planned images name (the place of the first image showing a
person, when they name several), else its scene's location. The `summary` describes the clip's own
planned images set in the clip's location, with IDs written out as words; images of another place,
and placeless images that took the scene's place by default, are left out, since the shot writer
carries or restages them. With none left, it is the shot's first sentence. `overall_soundscape` is the shot's "Audio:" sentence when
sound is on, else the quiet ambience of the clip's location. The reference sheets carry the look's
style line without quality buzzwords such as "cinematic". A clip
with only its start frame and no references (an object shot with no cast and no place) gets the same
sections without `retention_analysis`, an empty `video_prompt_type` and no `image_refs`. A clip with
neither (an intro or outro clip, for example) keeps its plain prompt and an empty `video_prompt_type`.
