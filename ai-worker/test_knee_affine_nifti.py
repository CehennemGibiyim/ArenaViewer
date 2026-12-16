"""Sentetik NIfTI gerçek okuma/yazma; gerçek veri, model ya da klinik test değil."""
import os
import tempfile
import unittest

import nibabel as nib
import numpy as np

from knee_affine import dicom_zyx_to_ras_affine


class NiftiRoundTripTest(unittest.TestCase):
    def test_asymmetric_volume_and_physical_coordinates(self):
        pos = [(10, 20, 30), (10, 20, 32), (10, 20, 34)]
        ori = [(1, 0, 0, 0, 1, 0)] * 3
        affine = np.array(dicom_zyx_to_ras_affine(pos, ori, [(0.5, 0.8)] * 3))
        data = np.zeros((3, 5, 7), dtype=np.uint8)
        data[2, 3, 4] = 7
        data[0, 1, 6] = 9
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "synthetic.nii.gz")
            nib.save(nib.Nifti1Image(data, affine), path)
            read = nib.load(path)
            np.testing.assert_array_equal(np.asanyarray(read.dataobj), data)
            np.testing.assert_allclose(read.affine, affine, rtol=0, atol=1e-6)
            np.testing.assert_allclose(nib.affines.apply_affine(read.affine, [2, 3, 4]), [-13.2, -21.5, 34], atol=1e-6)
            np.testing.assert_allclose(nib.affines.apply_affine(np.linalg.inv(read.affine), [-13.2, -21.5, 34]), [2, 3, 4], atol=1e-6)


if __name__ == "__main__":
    unittest.main()
