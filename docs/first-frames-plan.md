# First-frames plan

## Why

Clips made from reference images alone are often physically wrong: Lena's steering wheel on the side
door, things that change places between shots. A video model sets out the shot and moves it at the
same time. An image model is much better at layout, and a still costs seconds to remake where a clip
costs minutes. So each clip first gets a still of its opening, drawn from the character and location
pictures, and the video model starts on it.

## Pipeline

```
references  ->  first frames  ->  [review]  ->  video
(sheets)        H3-Image edit                   FastH3 Omni (Ref2VA)
                refs: location + cast           image_start = the frame
                                                image_refs  = cast + location
```

- **Image model:** H3-Image Pruned 20B (`minimax_h3_image_pruned`) with WanGP's pDMD 4 Steps
  profile, for both the reference sheets and the frames. It follows long descriptions best, shares
  the video model's H3 family, and its INT8 checkpoint fits a 32 GB RTX 5090. Anything under 4 MP
  costs the same as 4 MP.
- **Video model:** FastH3 Omni, or another Ref2VA preset. It takes a start image together with
  references: the start image is `<Picture 1>` and the references follow it, so identity holds for
  the whole clip and the frame fixes only the opening.
- **Runner:** `enoky/WanGP-runpod`, `plugins/wan2gp-chained-queue-runner`. It already runs any
  list of stages in order, resolves `@key` placeholders in `image_start`, `image_end` and
  `image_refs`, pauses after any stage, and has a gallery with "Set aside for regeneration" and
  "Replace". Since bundle version 2 a placeholder may also name an earlier task of its own stage,
  and such a stage runs in waves.

## Stages

| # | Repo | What | Status |
|---|---|---|---|
| 1 | SRT2VID | **Frames in the bundle.** The "first frames" option on the Export card (on by default): a `frames` stage of H3-Image edit tasks at the video resolution with the clip's pictures; clips get `image_start` and `image_prompt_type: "S"`, and `<Picture N>` shifts by one; `pause_after: ["frames"]` by default; pDMD 4 steps on H3-Image. The frame prompt is the opening of the shot prompt, before its first camera move. Runs on today's runner. | Done |
| 2 | SRT2VID | **Writer split.** Two prompts per clip: a still frame (who is where, camera angle, the things in view, light; no motion) and a motion from that frame (one or two actions, the camera move, sound; never placing the setting again). Gemini response schema, checker rules for each, both fields on the Clips tab, hand edits protected for both. Prompts are written this way when first frames are on and the run is on MiniMax H3; an export that does not start on a frame gets the frame and the motion as one prompt. | Done |
| 3 | SRT2VID | **Camera views and layout.** A layout line for each story place in the treatment ("the steering wheel in front of the driver's seat, the door to her left"). Two or three fixed views of each story place as references (from the passenger seat, through the windshield, the driver in profile), and a view chosen per clip from its framing. Layouts and views come from one call after the place kinds (or "Lay out story places" on the Write tab for an existing treatment) and live in the treatment's LAYOUTS and VIEWS sections; the writer picks a view per frame; the bundle draws each view from the place's picture in a `views` stage. | Done |
| 4 | both | **Continuity references.** The runner lets a task name an earlier task of its own stage and runs that stage in waves; SRT2VID gives each frame the previous frame of its scene, which carries over clothes, props and light. The "continuity" option on the Export card (on by default): the previous frame of the same scene and setting goes last in the frame's `image_refs` with its own picture line; such a bundle is version 2. The runner accepts a placeholder naming an earlier task of the same stage, makes the stage in waves (one WanGP run per shot of the longest scene), skips what follows a failed frame, and sets aside the later frames drawn from a frame that is set aside. | Done |
| 4b | SRT2VID | **Place continuity.** The first frame a scene draws in a place that an earlier scene already drew also gets the first frame made in that location, with its own picture line (keep the place and its things; people, poses and framing follow the new frame). On by default; the Export card also lists what may still make shots disagree (looks written in words beside a reference picture, whole-shot prompts, options that are off). Not yet checked in a render. | Done, untested |
| 5 | both | **Review polish.** The runner shows the first frames in a gallery of their own, apart from the reference images, each captioned with its clip's narration (frame and video tasks now carry `narration`). Clicking an image shows what it was asked to show (narration, pictures, prompt, what uses it) and adds it to the list to make again, so several are set aside in one go; it also fills in the key to replace. The pause message points at the gallery to check. | Done |
| 6 | SRT2VID | **Frame check.** "Check the first frames" on the Export tab, under the storyboard: choose the storyboard's output folder (on the pod or in Drive) or a zip of it, and Gemini looks at each frame beside the pictures it was drawn from and its prompt. It flags wrong people, impossible layouts, hands and bodies, readable text, a missing subject and a different look, and gives the flagged keys for "Make these again". It uses the newest take of each key and skips `replaced`, as the runner does; a new take is checked again. Images are sent at 1024 px as JPEG. | Done |

### After the first run (X001)

- **Camera views did not work.** All three car views came out as the place picture's own angle (from the back
  seat), so frames that named the passenger or windshield view got a picture that contradicted their words;
  frame 1 put Lena in the passenger seat. Views are now off by default ("camera views" option); when on, each
  view is drawn with the camera moved explicitly and without the people its camera line named. To test: turn
  the option on, run to the pause after the views, and check that `loc_L1_passenger` shows the driver's side
  from the passenger seat with the same dashboard as `loc_L1`.
- **Continuity** now chains only clips whose own images name the place, to the latest frame of that scene and
  place: no chain into a flashback or between object shots, and car frames reconnect across cutaways. The
  light carries over unless the frame describes another.

## To check on the first frames run

- WanGP accepts LoRA URLs in task settings. Check that it downloads the pDMD LoRA when a queue task
  asks for it, as it does when the profile is picked by hand. If not, the runner should fetch it
  first, or pick the profile once in WanGP before the run.
- Whether the frames hold the layout (steering wheel in front of the driver), and whether the clips
  keep it after the opening.
- Whether a location reference still helps a clip that starts on a frame, or only costs time.
- Whether the previous frame carries over clothes and props without copying its framing, and how long
  a model load takes per wave (a scene of eight shots means eight waves).
