"""Court keypoint detection, homography computation, and video entry point."""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import torch
from rfdetr import RFDETRKeypointPreview


MODEL_PATH = str(
    Path(__file__).resolve().parents[1]
    / "checkpoints"
    / "rfdetr_courtKeypoint_2682ver"
    / "checkpoint_best_total.pth"
)
KEYPOINT_CONF_THRESHOLD = 0.70

# Standard volleyball court coordinates (18m x 9m), matching model keypoint order.
COURT_POINTS = np.array(
    [
        [0, 0],
        [0, 9],
        [6, 0],
        [6, 9],
        [9, 0],
        [9, 9],
        [12, 0],
        [12, 9],
        [18, 0],
        [18, 9],
    ],
    dtype=np.float32,
)


def load_model():
    """Load RF-DETR once for processing one or more frames."""
    print("Loading RF-DETR...")
    model = RFDETRKeypointPreview(
        num_classes=1,
        num_keypoints_per_class=[10],
        pretrain_weights=MODEL_PATH,
        device="cuda" if torch.cuda.is_available() else "cpu",
    )
    print("RF-DETR loaded.")
    return model


def extract_keypoints_from_result(results):
    """Return the best detection's (10, 2) keypoints and (10,) confidences."""
    if results is None or not hasattr(results, "xy"):
        return None, None

    xy = np.asarray(results.xy)
    if hasattr(results, "keypoint_confidence"):
        confidence = np.asarray(results.keypoint_confidence)
    elif hasattr(results, "confidence"):
        confidence = np.asarray(results.confidence)
    else:
        return None, None

    if xy.size == 0:
        return None, None
    if xy.ndim != 3 or xy.shape[-1] != 2:
        print("Unexpected keypoint xy shape:", xy.shape)
        return None, None
    if confidence.ndim != 2:
        print("Unexpected keypoint confidence shape:", confidence.shape)
        return None, None

    if xy.shape[0] > 1:
        detection_confidence = getattr(results, "detection_confidence", None)
        if detection_confidence is not None:
            best_index = int(np.argmax(np.asarray(detection_confidence)))
        else:
            best_index = int(np.argmax(confidence.mean(axis=1)))
    else:
        best_index = 0

    return xy[best_index], confidence[best_index]


def detect_court_frame(model, frame):
    """Detect court keypoints in one RGB frame."""
    results = model.predict(frame, threshold=0.50)
    return extract_keypoints_from_result(results)


def detect_court_from_video(frames):
    """Detect keypoints from an iterable of RGB frames."""
    model = load_model()
    keypoints_list = []
    for frame_index, frame in enumerate(frames):
        keypoints, confidence = detect_court_frame(model, frame)
        keypoints_list.append((frame_index, keypoints, confidence))
    return keypoints_list


def compute_homography(
    image_points,
    confidence,
    confidence_threshold=KEYPOINT_CONF_THRESHOLD,
):
    """Map detected image keypoints to standard court coordinates."""
    if image_points is None or confidence is None:
        return None

    image_points = np.asarray(image_points)
    confidence = np.asarray(confidence)
    if image_points.ndim != 2 or image_points.shape != COURT_POINTS.shape:
        print(
            f"Keypoint number/shape mismatch: detected={image_points.shape}, "
            f"expected={COURT_POINTS.shape}"
        )
        return None
    if confidence.shape != (len(COURT_POINTS),):
        return None

    valid = (
        np.isfinite(image_points[:, 0])
        & np.isfinite(image_points[:, 1])
        & np.isfinite(confidence)
        & (confidence >= confidence_threshold)
    )
    valid_image_points = image_points[valid].astype(np.float32)
    valid_court_points = COURT_POINTS[valid]
    if len(valid_image_points) < 4:
        return None

    homography, _ = cv2.findHomography(
        valid_image_points,
        valid_court_points,
        cv2.RANSAC,
        5.0,
    )
    return homography


def get_homographies(keypoints_list):
    """Convert (frame_index, keypoints, confidence) records to homographies."""
    return [
        (frame_index, compute_homography(keypoints, confidence))
        for frame_index, keypoints, confidence in keypoints_list
    ]


def courtModule_entry(video_path, output_path, on_frame=None):
    """Save per-frame homographies and optionally report each frame as it completes."""
    video_path = Path(video_path)
    output_path = Path(output_path)
    if not video_path.is_file():
        raise FileNotFoundError(f"Video file not found: {video_path}")

    capture = cv2.VideoCapture(str(video_path))
    if not capture.isOpened():
        raise ValueError(f"Unable to open video file: {video_path}")

    results = []
    try:
        model = load_model()
        total_frames = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
        device = "cuda" if torch.cuda.is_available() else "cpu"
        print(f"Processing {total_frames} frames on {device}...", flush=True)
        frame_index = 0
        while True:
            success, frame = capture.read()
            if not success:
                break

            frame_rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            keypoints, confidence = detect_court_frame(model, frame_rgb)
            homography = compute_homography(keypoints, confidence)
            record = {
                "frame_index": frame_index,
                "homography": homography.tolist() if homography is not None else None,
            }
            results.append(record)
            if on_frame is not None:
                on_frame(record)
            frame_index += 1
            if frame_index % 30 == 0 or frame_index == total_frames:
                print(f"Processed {frame_index}/{total_frames} frames", flush=True)
    finally:
        capture.release()

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as json_file:
        json.dump(results, json_file, ensure_ascii=False, indent=2, allow_nan=False)
    return results


def main():
    parser = argparse.ArgumentParser(
        description="Detect volleyball court keypoints and save per-frame homographies."
    )
    parser.add_argument("--input", required=True, help="Path to the input video file")
    parser.add_argument("--output", required=True, help="Path to the output JSON file")
    args = parser.parse_args()

    try:
        courtModule_entry(args.input, args.output)
    except (FileNotFoundError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
