---
name: inspect_video
kind: generation
description: Resolve an open visual question using the original video.
inputSchema: {type: object}
tools:
  - ./js/video.ts#video_frame
outputSchema:
  type: array
  items: {type: string, minLength: 1}
---
Use video_frame with the supplied video reference to examine the evidence you need.
Each call returns the pixels. You can change the time, widen a missed region, or inspect another
view. Finish when the evidence answers the question or further inspection is unlikely to help.
Return your direct observations with timestamps, marking uncertain readings and the limits of each view.
