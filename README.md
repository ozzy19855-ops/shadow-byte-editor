# Shadow Byte Editor

Native Windows non-linear video editor. Rust + Tauri v2 backend, React + TypeScript + Tailwind v4 frontend.

## Requirements

- Windows 10/11 with WebView2 (preinstalled on Windows 11)
- Rust 1.80+ with the MSVC toolchain, Visual Studio Build Tools (C++ workload)
- Node.js 20+
- ffmpeg/ffprobe sidecars (see below)

## Run

```powershell
npm install
npm run fetch-ffmpeg    # once: downloads ffmpeg + ffprobe into src-tauri/binaries
npm run tauri dev       # desktop app with hot reload
npm run tauri build     # NSIS + MSI installers in src-tauri/target/release/bundle
```

`npm run dev` runs the UI alone in a browser; projects then persist to `localStorage` instead of disk, and import is disabled.

### ffmpeg sidecars

`tauri.conf.json` bundles `binaries/ffmpeg` and `binaries/ffprobe` as `externalBin`, so the build fails until they exist. `npm run fetch-ffmpeg` pulls the latest stable static GPL build from BtbN (includes NVENC, QSV, AMF, x264, x265) and names the files with your Rust target triple. Pass `-Url` to the script to pin another build. The app runs them as separate processes; if you distribute installers, ship the ffmpeg license and a pointer to its source alongside.

## Test

```powershell
npm test                               # timeline engine, text curves, credits, waveforms
npm run typecheck
cd src-tauri; cargo test               # model parity, media pipeline, library mock, text parity + libass, full export e2e
```

`src-tauri/tests/fixtures/project.sbeproj` is produced by `src/engine/fixture.test.ts`. If you change the data model in either language, regenerate it with `WRITE_FIXTURE=1 npx vitest run` and the Rust test will fail on any field the two sides disagree on.

## Layout

```
src/
  engine/        Pure timeline core (no React): model, edits, invertible patches, history, snapping, timecode
  state/         Zustand store, playback clock, autosave, keyboard shortcuts
  text/          presets.json + anim.ts (shared curves), render.ts (canvas), fonts.json/fonts.ts (metrics), metrics.ts
  ui/            4-pane studio: Header, LeftDrawer, Viewport (+ transport), Inspector, timeline/
src-tauri/src/
  model.rs       Serde mirror of the TS model
  store.rs       .sbeproj save/load (validated, atomic write + .bak)
  encoders.rs    NVENC / QSV / AMF detection by live test-encode, libx264 fallback
  paths.rs       %LOCALAPPDATA%\com.shadowbyte.editor\{projects,cache\proxies,cache\audio,...}
  library/       freesound.rs, openverse.rs (search + licence enforcement), download.rs (cache, SHA-256, receipts)
  export/        compiler.rs (project → filter_complex), loudness.rs, runner.rs (passes, progress, cancel, CPU fallback)
  text/          anim.rs (preset evaluator), ass.rs (.ass compiler), fonts.rs, libass frame render
  settings.rs    API key storage
  media/         probe.rs (ffprobe + proxy rules), jobs.rs (background queue), transcode.rs (proxy, peaks, thumbs), cache.rs
  commands.rs    Async IPC commands, all disk and process work on the blocking pool
src/media/       assets.ts (import, job events, OS drop), engine.ts (preview playback), waveforms.ts, images.ts,
                 library.ts (search state, add-to-timeline, credits), audition.ts
```

Every timeline position is an integer frame at the project rate. Every edit is a `Patch` holding before/after copies of the entities it touched, so undo and redo are exact and cheap. Drags preview against a snapshot and commit as one undo step on release. The timeline and program monitor draw straight to `<canvas>` from store subscriptions, so playback never re-renders React.

## Media pipeline

1. **Import** (Ctrl+I, the bin button, or drop files anywhere on the window). ffprobe runs four files at a time and reads duration, resolution (rotation-corrected for phone footage), frame rate, codecs and sample rate. Video thumbnails are cut in the same call.
2. **Register**. Each original is added to the asset-protocol scope so the WebView can read it, and the cache is checked. Cache files are keyed by path + size + mtime, so the same file reuses its proxy across projects and a replaced file gets a new one.
3. **Background jobs** run on two worker threads with ffmpeg at below-normal priority. The proxy lane builds 640 px long-edge, all-intra (`-g 1 -preset ultrafast -crf 28`) H.264 with AAC. The analysis lane writes waveform peaks (one byte per 10 ms) and any missing thumbnails. Progress streams to the bin and header as `media://job` events.
4. **Proxy rule**: anything over 1280×720, over 25 Mb/s, over 60 fps, not H.264/VP8/VP9/AV1, or not in MP4/WebM (H.264 MOV allowed) gets a proxy. Everything else plays from the original.
5. **Preview**. One detached `<video>` per media clip near the playhead (2 s preload). The transport clock is the master. While playing, elements are drift-corrected past 150 ms; while paused or scrubbing they seek to the exact frame. When a proxy finishes, the source swaps in place at the same position. Export (Stage 5) always reads originals.

Audio inside a video file plays from the video clip; the clip's waveform is drawn under its thumbnail. Volume above 0 dB is clamped in preview (HTMLMediaElement limit) and applied in full on export.

## Safe Audio

The **Safe Audio** tab searches human-made audio that is safe to monetize. Every result is checked against the allowed licences in Rust, even after the provider's own filter, so a bad API response can't let a restricted file through.

| Tab | Source | Licences accepted |
| --- | --- | --- |
| SFX | Freesound APIv2 `/search/` with `filter=license:"Creative Commons 0"` | CC0 only |
| Music | Openverse `/v1/audio/?category=music` (indexes Jamendo, Wikimedia Commons, ccMixter, …) | CC0 + Public Domain Mark; tick **Include CC BY** for credit-required tracks. NC, ND and SA are never shown |

- **Freesound key**: get a free one at freesound.org/apiv2/apply and paste it into the panel. It's checked with a test search, then stored in `%LOCALAPPDATA%\com.shadowbyte.editor\settings.json`. It is never written to project files and never sent back to the UI in full. Openverse needs no key.
- **Audition**: ▶ streams the preview, and you can click inside the row to seek. The headphones toggle turns on hover-to-preview.
- **Add**: `+`, double-click, or drag onto any audio track. If you don't pick a track, SFX go to **A2** and music to **A3**, unless an audio track is selected. The file is streamed into `cache\audio\`, hashed with SHA-256, imported through the normal probe/waveform pipeline, and placed at the playhead.
- **Freesound files are the HQ previews** (~128 kb/s MP3). Downloading originals needs per-user OAuth2.
- **License receipts**: each imported track stores provider, source URL, creator, licence and URL, credit line, retrieval time and file hash in the project (shown in the Inspector), and also in a `*.license.json` file next to the cached audio. **Copy credits** produces a description-ready block; **Receipts** saves the full proof list as a .txt file.

Pixabay has no public audio API, so it isn't included.

## Kinetic text

All eight presets are defined as data in `src/text/presets.json`: keyframed tracks (scale, opacity, slide, typed, rgb, bar, reveal, shake, tracking) over the intro and outro, each with its easing. Two evaluators read that file:

- `src/text/anim.ts` drives the canvas preview (`src/text/render.ts`).
- `src-tauri/src/text/anim.rs` drives the `.ass` compiler (`src-tauri/src/text/ass.rs`).

The cubic-bezier solver uses fixed-iteration bisection, so both languages produce the same bits. `anim_samples.json` holds every preset sampled across its intro, hold and outro, and the Rust test checks itself against it to 1e-9.

**Compiling to .ass.** Every frame of every text clip becomes a draw list of override tags: `\pos`, `\org`/`\frz`, `\fn`/`\b`/`\fs`/`\fsp`, `\bord`, colours, `\alpha`, `\clip`, plus `\p1` drawings for pills and the lower-third bar. Runs of identical frames merge into one event. Animated stretches are frame-exact, including overshoot curves `\t` can't express, and holds cost one event. Event edges sit half a frame either side of each frame, so centisecond rounding never lands on the wrong frame (exact up to 100 fps).

**Matching the preview.** Both sides load the same static TTFs (`src/assets/fonts`, bundled as Tauri resources and passed to libass with `fontsdir`). The canvas places baselines the way libass does: `\fs` is set to `css_px × (winAscent + winDescent) / unitsPerEm`, and lines are positioned per event, so multi-line spacing matches too. In a frame-by-frame check of all eight presets, canvas and libass bounding boxes agree within 1–2 px. The remaining differences are antialiasing and sub-pixel advances.

**PREVIEW / LIBASS / DIFF** in the program monitor header renders the paused frame through ffmpeg + libass, exactly as export will. LIBASS shows it in place of the preview; DIFF overlays it with difference blending.

Known limits:
- Masks (`\clip`) are screen-aligned, so slide-up and lower-third masks on rotated text differ from the preview.
- System fonts (Segoe UI, Arial, ...) use generic metrics for baseline placement.
- Word-highlight timing is spread evenly by word length until transcript timing exists.

## Export

**EXPORT** (or Ctrl+E) opens the export modal. Presets:

| Preset | Size | Codec | Video |
| --- | --- | --- | --- |
| YouTube 1080p | 1920×1080 (or 1080×1920 for a vertical project) | H.264 | 24 Mb/s VBR |
| YouTube 4K | 3840×2160 | HEVC (`hvc1`) | 60 Mb/s VBR |
| YouTube Shorts | 1080×1920 | H.264 | 20 Mb/s VBR |
| Custom | any even size | H.264 / HEVC, any detected encoder | any |

Audio is AAC 320 kb/s at 48 kHz, and the frame rate is the project's.

**How a project becomes one ffmpeg command** (`src-tauri/src/export/compiler.rs`):

1. Every media clip gets its own input with accurate seeking (`-ss <sourceIn> -t <length × speed> -i`), so only the frames used are decoded. Stills use `-loop 1 -t`.
2. Video tracks are composited bottom-up onto a black canvas at the compose size. That is the project's aspect fitted into the output frame, so a 1080p project exports to 4K with real 4K scaling, not an upscaled 1080p frame. Each clip is retimed (`setpts`, `fps`), contain-fitted and scaled with Lanczos, given opacity (`colorchannelmixer`) and rotation (`rotate`), then overlaid at its transform centre within its time window.
3. The Stage 4 `.ass` script is burned in with libass at compose size, using the bundled fonts. The frame is then padded to the output size if the aspect differs (for example a landscape project in the Shorts preset).
4. Audio from every audible clip, including a video file's own audio, is retimed (`atempo` chained within 0.5–2×), converted to 48 kHz stereo, gained (clip volume plus track gain), faded, delayed to its timeline position with `adelay`, and mixed with `amix normalize=0` over a silent bed that fixes the programme length.
5. **Loudness** is two-pass EBU R128. Pass 1 runs only the audio graph into `loudnorm print_format=json`. Pass 2 applies `linear=true` normalization with the measured values, which preserves dynamics, to the target (default **-14 LUFS**, true peak -1 dBTP). Silent programmes skip normalization.
6. **Encoders:** the detected GPU encoder (NVENC p5/hq/VBR-CQ, QSV, AMF) or `libx264 -preset veryfast -crf 18` / `libx265`. If a GPU encoder fails to start, the render is retried once on the CPU encoder, and the modal says so.
7. **Clean metadata:** `-map_metadata -1 -map_chapters -1 -fflags +bitexact`, neutral handler names and blank encoder tags. The file carries no tool or library identification beyond the codec's own bitstream headers.

The graph is written to a file and passed with `-/filter_complex` (ffmpeg 7+) or `-filter_complex_script` (6.x), chosen from the installed version. Progress comes from `-progress pipe:1` (`out_time_us`, `fps`, `speed`) and drives the bar, ETA and stats. Cancel kills ffmpeg and removes the partial file. Renders go to `<name>.partial.mp4` and are renamed only when complete. **Open in Explorer** reveals the result.

Constant clip speed is supported; keyframed speed ramps are not.

## Transitions, colour and keyframes

**Transitions** live on the incoming clip (Inspector › Transition In, the Effects tab, or **Ctrl+T** for a 0.5 s crossfade at the nearest cut):

- **Crossfade:** centred on the cut. The incoming clip starts half the duration early and fades in over the outgoing clip, which keeps playing underneath. Missing source frames past either end are held (`tpad` clone).
- **Dip to black / white:** the outgoing clip blends to the colour over its last half, and the incoming clip blends back over its first half.
- **No adjacent clip:** the transition becomes a fade-in over the full duration.

The maths is shared: `src/engine/transitions.ts` drives the preview, and `src-tauri/src/export/transitions.rs` plus ffmpeg `fade`/`afade` drive the export. Ramps are linear in frame time, so ffmpeg reproduces them frame-exactly. The export test checks the 50/50 frame of a crossfade and each step of a dip. Audio crossfades and dips follow the same curves.

**Colour & crop** (Inspector › Color & Crop, or one-click **Looks** in the Effects tab) runs in this order: crop → exposure (×2^EV) → contrast ((C−0.5)·k+0.5) → saturation (CSS `saturate()` matrix) → vignette (smoothstep falloff from 40% radius) → dip → opacity.

- **Preview:** canvas `filter` plus a per-clip buffer.
- **Export:** `crop`, `colorchannelmixer`, `lutrgb`, and a Rust-generated vignette mask PNG overlaid in RGB.
- **Verified:** both sides are checked against one reference formula (`gradePixel`). Chromium lands within 2/255 and the exported file within 10/255 after the YUV round trip.

**Keyframes** (text layers): the ◆ next to Position, Scale, Rotation and Opacity sets or removes a key at the playhead. Once a property has keys, editing it (or dragging on the canvas) writes a key at the playhead. ◀ ▶ jump between keys and ✕ clears a property. Keys show as diamonds on the clip and burn into the export through the `.ass` compiler.

**Clip tools:** Speed (10–1600%, clamped to the next clip and the source end); **Detach audio**, which copies a video's sound to a free audio track and mutes the original; **Relink…** on offline bin items; ✕ removes unused bin items.

## CI

- `.github/workflows/ci.yml`: typecheck, Vitest, Vite build, `cargo test` (including the real-ffmpeg export tests) and `clippy -D warnings` on Ubuntu.
- `.github/workflows/release.yml`: pushing a `v*` tag builds the NSIS and MSI installers on Windows (fetching ffmpeg first) and attaches them to a draft GitHub release.

## Shortcuts

| Key | Action |
| --- | --- |
| Space | Play / pause |
| J / K / L | Shuttle reverse / stop / forward (press again for 2x, 4x, 8x) |
| C, Ctrl+B | Split at playhead (selected clips, or every unlocked track) |
| V / B | Select tool / Blade tool |
| S | Toggle snapping (hold Alt while dragging to invert) |
| Delete | Lift (leave gap) |
| Backspace, Shift+Delete | Ripple delete |
| Ctrl+Z / Ctrl+Y, Ctrl+Shift+Z | Undo / redo |
| ← → / Shift+← → | Step 1 frame / 1 second |
| ↑ ↓ | Previous / next edit point |
| Home / End | Timeline start / end |
| M | Toggle marker at playhead |
| T | Quick title at playhead |
| + / − , Ctrl+Scroll | Zoom around playhead |
| Shift+Z | Zoom to fit |
| Ctrl+A / Esc | Select all / clear selection |
| Ctrl+S | Save now (autosave runs 1.5 s after each edit) |
| Ctrl+I | Import media |
| Ctrl+E | Export |
| Ctrl+T | Crossfade at nearest cut / selected clips |

## Roadmap

1. **Workspace and timeline core** (done)
2. **ffprobe import, background proxies, waveform peaks, synced playback** (done)
3. **Safe Audio drawer: Freesound CC0 SFX, Openverse music, disk cache, license receipts** (done)
4. **Animated kinetic text presets and the matching `.ass` generator** (done)
5. **`filter_complex` export compiler, two-pass -14 LUFS loudnorm, GPU encoding, live progress** (done)
6. **Finish pass: transitions, colour & crop, keyframe UI, speed, detach audio, relink, CI/release** (done)

Next: local Whisper captions driving word-highlight timing, keyframed speed ramps, code signing.

## Fonts

Inter and JetBrains Mono are bundled under the SIL Open Font License (see `src/assets/fonts/*-OFL.txt`).
