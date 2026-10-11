# FFmpeg

An optional Component, selected as `berry/ffmpeg@1`, supplying
`<id>.probe`, `<id>.sample` and `<id>.render`. Any agent can bind its own authored dependency names to these
Tools using the existing preparation `connections` map.

Select the existing `computer` dependency and explicit `ffmpeg`/`ffprobe` paths.
The current profile requires Computer in the same host Workspace and refuses a
sandbox or remote path mismatch. It does not claim a portable filesystem merely
because it uses ProcessResource. No provider credential or Video Studio is needed.
The distribution advertises the package without installing or downloading binaries.

Programmatic test setup resolves the installed `FFmpegComponent` through
`distribution.selector(FFmpegComponent.package.id, FFmpegComponent.package.revision)`.
The distribution owns the published selector. A component's internal revision
must not be appended to `berry/ffmpeg` to invent another package name.

The Computer is borrowed from its activated Component contribution, through
`ComponentContext`. An independent supplier needs no Computer-specific superclass.
The dependency must supply exactly one ProcessResource in its own component scope;
FFmpeg requires its direct ProcessExecutor role through `processExecutor`.
A durable-only `own`/`attach` supplier is refused before publishing processing Tools.
The additional local workspace requirements above still apply.

The executable hashes, configured process/output allowances, supplied Computer,
workspace and implementation enter exact binding identity. Each launch rechecks
its binary. Computer owns process execution/termination; Control owns scheduling;
Content owns retained inputs and outputs. This component adds no renderer service,
artifact registry, file store or process supervisor.

`probe` inspects an explicitly admitted file. `sample` decodes 1–12 evenly spaced
video frames (one for an image), preserving aspect ratio in a retained JPEG
contact sheet with source timestamps and original probe results. Its output is
bounded to 1 MiB. Sampling does not establish continuous motion or audio.
`render` implements the existing
finite 720p/24fps edit profile: ordered shots, captions supplied by the caller,
an explicit original soundtrack and optional deliberate looping. It returns the
retained MP4, FFprobe observations and contact sheet with exact sampling times.
Scene selection, film duration, revision policy and quality judgement belong to
the consuming agent. Libx264, AAC and libass are executable prerequisites.

Limits are per use: 256 MiB per input, configured retained output allowance and
process timeout. A process cancellation is not successful rendering. Failed
cleanup remains an error; partial workspace files are not published as a complete
retained result. This profile is not GPU qualification or artistic acceptance.

The synthetic witness uses no API key:

```sh
VIDEO_DURATION_SECONDS=13 VIDEO_FFMPEG=/absolute/ffmpeg VIDEO_FFPROBE=/absolute/ffprobe \
  node scripts/video-studio-run.ts render
```

It acquires no video-generation or viewer component, performs actual native
processing through the selected Computer, retains/exports the result and reopens
the machine to check the original outcome and zero inference usage.
