"""Sentetik afin ve NIfTI testleri; gerçek MRI veya klinik doğrulama değil."""
import tempfile
import unittest
from pathlib import Path
import nibabel as nib
import numpy as np
from knee_spatial_check import require_same_ras_grid
from knee_affine import dicom_zyx_to_ras_affine


class KneeSpatialTest(unittest.TestCase):
    def setUp(self):
        self.shape = (4, 6, 9)
        # Asimetrik, eğik, kaynak orijinli RAS afin (eksen sırası z,y,x).
        self.affine = np.array([[0, -0.3, -0.8, -10], [0, 0.4, -0.6, 20], [2, 0, 0, 30], [0, 0, 0, 1]], dtype=float)

    def check(self, out, shape=None, **kwargs):
        require_same_ras_grid(self.shape, self.affine, self.shape if shape is None else shape, out, **kwargs)

    def test_equal_and_small_error(self):
        self.check(self.affine.copy())
        b = self.affine.copy(); b[0, 3] += 0.009
        self.check(b)

    def test_flip_shift_and_same_shape_permutation_fail(self):
        flip = self.affine.copy(); flip[:3, 2] *= -1
        shift = self.affine.copy(); shift[1, 3] += 1
        perm = self.affine.copy(); perm[:, [0, 2]] = perm[:, [2, 0]]
        for a in (flip, shift, perm):
            with self.subTest(affine=a), self.assertRaises(ValueError):
                self.check(a)
        with self.assertRaises(ValueError):
            self.check(self.affine, (9, 6, 4))

    def test_small_step_error_accumulates_across_extent(self):
        a = self.affine.copy(); a[0, 2] += .002
        with self.assertRaises(ValueError):
            self.check(a)

    def test_reject_bad_inputs(self):
        nan = self.affine.copy(); nan[0, 0] = np.nan
        singular = self.affine.copy(); singular[:3, 1] = singular[:3, 2]
        projective = self.affine.copy(); projective[3, 0] = 1
        complex_affine = self.affine.astype(complex); complex_affine[0, 0] += 1j
        for a in (nan, singular, projective, np.eye(3), complex_affine):
            with self.subTest(affine=a), self.assertRaises(ValueError):
                self.check(a)
        for shape in ((0, 6, 9), (4.0, 6, 9), (True, 6, 9), (4, 6), (10**100, 6, 9)):
            with self.subTest(shape=shape), self.assertRaises(ValueError):
                self.check(self.affine, shape)
        for tol in (-1, np.nan, np.inf):
            with self.assertRaises(ValueError):
                self.check(self.affine, tolerance_mm=tol)

    def test_large_common_origin_does_not_hide_grid_step_error(self):
        a = np.eye(4); a[0, 0] = 0.5; a[0, 3] = 1e16
        b = a.copy(); b[0, 0] += 0.1
        # Ayrı dönüşümleri çıkarmak burada farkı yuvarlayarak kaybeder.
        point = np.array([1., 0., 0., 1.])
        self.assertEqual((a @ point)[0], (b @ point)[0])
        with self.assertRaises(ValueError):
            require_same_ras_grid((2, 2, 2), a, (2, 2, 2), b)
        require_same_ras_grid((2, 2, 2), a, (2, 2, 2), a.copy())

    def test_affine_difference_overflow_rejected(self):
        a = np.eye(4); a[0, 3] = 1e308
        b = a.copy(); b[0, 3] = -1e308
        with self.assertRaises(ValueError):
            require_same_ras_grid((2, 2, 2), a, (2, 2, 2), b)

    def test_singleton_axis_step_mismatch(self):
        a = np.eye(4); b = a.copy(); b[0, 0] = 2
        with self.assertRaises(ValueError):
            require_same_ras_grid((1, 3, 4), a, (1, 3, 4), b)

    def test_synthetic_dicom_geometry_to_nifti_grid(self):
        from_dicom = dicom_zyx_to_ras_affine(
            [(10, 20, 30), (10, 20, 32), (10, 20, 34), (10, 20, 36)],
            [(1, 0, 0, 0, 1, 0)] * 4,
            [(0.5, 0.8)] * 4,
        )
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "synthetic-dicom-grid.nii.gz"
            nib.save(nib.Nifti1Image(np.zeros(self.shape, dtype=np.uint8), np.array(from_dicom)), path)
            restored = nib.load(path)
            require_same_ras_grid(self.shape, from_dicom, restored.shape, restored.affine)
            wrong = restored.affine.copy()
            wrong[:3, 0] *= -1
            with self.assertRaises(ValueError):
                require_same_ras_grid(self.shape, from_dicom, restored.shape, wrong)

    def test_nifti_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "synthetic.nii.gz"
            nib.save(nib.Nifti1Image(np.zeros(self.shape, dtype=np.uint8), self.affine), p)
            img = nib.load(p)
            require_same_ras_grid(self.shape, self.affine, img.shape, img.affine)
            shifted = img.affine.copy(); shifted[0, 3] += 2
            with self.assertRaises(ValueError):
                require_same_ras_grid(self.shape, self.affine, img.shape, shifted)


if __name__ == "__main__":
    unittest.main()
