# Court Keypoint Detection

Process a volleyball video frame by frame and save each frame's court homography to a JSON file.

## Usage

```powershell
uv run court-keypoint-detection --input "videos/match.mp4" --output "results/match.json"
```

Both paths may be relative to the current directory or absolute. The input must be a video file OpenCV can read. The output directory is created when it does not exist.

Video processing, court keypoint detection, and homography computation are combined in `src/court_keypoint_detection/court.py`. The RF-DETR checkpoint configured there must be available under `src/checkpoints/rfdetr_courtKeypoint_2682ver/checkpoint_best_total.pth`.

The point projection helper is kept separately in `src/court_keypoint_detection/project_point.py` and can also be imported from the package:

```python
from court_keypoint_detection.project_point import project_point

court_x, court_y = project_point(image_x, image_y, homography)
```

## JSON output

The output is a JSON array with one object for every decoded frame. Frame indices start at zero. A valid homography is a 3-by-3 matrix mapping image coordinates to the standard court coordinates; if a homography cannot be computed for a frame, its value is `null`.

```json
[
  {
    "frame_index": 0,
    "homography": [
      [0.12, 0.03, 1.5],
      [0.01, 0.14, 2.1],
      [0.001, 0.002, 1.0]
    ]
  },
  {
    "frame_index": 1,
    "homography": null
  }
]
```

The same flow is available as a Python function:

```python
from court_keypoint_detection import courtModule_entry

results = courtModule_entry("videos/match.mp4", "results/match.json")
```
