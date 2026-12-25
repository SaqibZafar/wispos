# The WispOS sign

A light, and the wave of a voice running through it. The wave is also a W.

The light is the one in the middle of the command view. The wave is you talking to it.

![The app icon](../doc/assets/wispos/icon.png)

## One drawing

[`packages/shared/src/wispos-mark.ts`](../packages/shared/src/wispos-mark.ts) holds the only drawing of the sign and of the name. The app and the server draw it from there. Every picture file is written from it:

```sh
node brand/build.mjs            # write the files
node brand/build.mjs --check    # say which files no longer match
```

A test in `packages/shared` runs the check, so a changed drawing cannot leave old pictures behind. `pictures.json` is part of it: it holds what the picture files were made from and what each of them was then.

## Use

| Where | What |
| --- | --- |
| In one colour (top bar, buttons, print) | `WISPOS_MARK_PATHS`, filled with the text colour |
| Up to 32 pixels (tab, taskbar) | `WISPOS_MARK_SMALL_PATHS`: the same sign with a wider wave |
| App icon, installer, link previews | The lit sign: white ice above the wave, deep blue below |
| Loading and starting | The sign in motion: the wave enters at the left and leaves at the right |

Colours: ice `#6fdcff`, deep blue `#1c62f2`, night `#03070b`, ink `#e4f0f5`.

Leave the wave's own width of free space around the sign. Do not turn it, put a ring around it or fill the wave.

The name is set in [Inter](https://rsms.me/inter/) (SIL Open Font License) and stored as outlines, so that every program draws the same letters.
