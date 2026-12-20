"""Utility for projecting image points onto the standard court plane."""

import cv2
import numpy as np


def project_point(x, y, H):
    """Project image coordinate (x, y) through homography H.

    Returns the court coordinate as a pair of floats, or ``None`` when H is
    ``None``.
    """
    if H is None:
        return None

    source = np.array([[[float(x), float(y)]]], dtype=np.float32)
    destination = cv2.perspectiveTransform(source, H)
    return float(destination[0, 0, 0]), float(destination[0, 0, 1])
