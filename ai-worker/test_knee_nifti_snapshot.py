"""Sentetik hacim snapshot testleri; gerçek MRI/model/klinik kanıt değildir."""
import unittest
import nibabel as nib
import numpy as np
from knee_nifti_snapshot import make_experimental_nifti_snapshot


class KneeNiftiSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.volume = np.zeros((3, 5, 7), dtype=np.float32)
        self.volume[2, 3, 4] = 42
        self.geometry = {
            "positions": [(10, 20, 30), (10, 20, 32), (10, 20, 34)],
            "orientations": [(1, 0, 0, 0, 1, 0)] * 3,
            "pixelSpacings": [(0.5, 0.8)] * 3,
        }

    def test_snapshot_preserves_order_coordinates_and_post_copy_mutation(self):
        raw = make_experimental_nifti_snapshot(self.volume, self.geometry)
        self.volume[2, 3, 4] = -1
        self.geometry["positions"][0] = (0, 0, 0)
        image = nib.Nifti1Image.from_bytes(raw)
        self.assertIsInstance(raw, bytes)
        self.assertEqual(image.header.get_xyzt_units()[0], "mm")
        self.assertEqual(np.asanyarray(image.dataobj)[2, 3, 4], 42)
        np.testing.assert_allclose(nib.affines.apply_affine(image.affine, (2, 3, 4)), (-13.2, -21.5, 34), atol=1e-5)

    def test_reverse_order_and_noncontiguous_input(self):
        volume = self.volume[::-1]
        self.geometry["positions"].reverse()
        image = nib.Nifti1Image.from_bytes(make_experimental_nifti_snapshot(volume, self.geometry))
        np.testing.assert_array_equal(np.asanyarray(image.dataobj), volume)
        np.testing.assert_allclose(nib.affines.apply_affine(image.affine, (0, 3, 4)), (-13.2, -21.5, 34), atol=1e-5)

    def test_bad_geometry_rejected(self):
        for geometry in ({}, {**self.geometry, "positions": self.geometry["positions"][:2]},
                         {**self.geometry, "positions": [(0, 0, 0)] * 3},
                         {**self.geometry, "pixelSpacings": [(0, 1)] * 3}):
            with self.subTest(geometry=geometry), self.assertRaises(ValueError):
                make_experimental_nifti_snapshot(self.volume, geometry)

    def test_bad_values_and_shapes_rejected(self):
        for value in (np.nan, np.inf, 1e300):
            volume = self.volume.astype(np.float64); volume[0, 0, 0] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                make_experimental_nifti_snapshot(volume, self.geometry)
        for volume in (np.zeros((1, 5, 7)), np.zeros((3, 5)), np.zeros((3, 5, 7), dtype=complex), np.zeros((3, 5, 7), dtype=bool), np.broadcast_to(np.zeros(1), (3, 4000, 4000))):
            with self.subTest(shape=volume.shape, dtype=volume.dtype), self.assertRaises(ValueError):
                make_experimental_nifti_snapshot(volume, self.geometry)


if __name__ == "__main__":
    unittest.main()
