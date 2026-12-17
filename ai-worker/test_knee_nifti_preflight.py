"""Sentetik NIfTI ön kontrol testleri; gerçek hasta veya model doğrulaması değil."""
import tempfile
import unittest
from pathlib import Path
import nibabel as nib
import numpy as np
from knee_nifti_preflight import require_compatible_nifti


class KneeNiftiPreflightTest(unittest.TestCase):
    def setUp(self):
        self.shape = (3, 4, 5)
        self.affine = np.array([[0, 0, -0.7, 10], [0, 0.8, 0, -20], [2, 0, 0, 30], [0, 0, 0, 1]], dtype=float)

    def image(self, shape=None, affine=None):
        a = self.affine if affine is None else affine
        image = nib.Nifti1Image(np.zeros(self.shape if shape is None else shape, dtype=np.uint8), a)
        image.header.set_xyzt_units("mm")
        image.set_qform(a, code=1)
        image.set_sform(a, code=1)
        return image

    def test_valid_headers_and_serialized_files(self):
        with tempfile.TemporaryDirectory() as folder:
            ref = Path(folder) / "ref.nii.gz"
            out = Path(folder) / "out.nii.gz"
            nib.save(self.image(), ref); nib.save(self.image(), out)
            require_compatible_nifti(nib.load(ref), nib.load(out))

    def test_each_single_coded_form_is_accepted(self):
        ref, out = self.image(), self.image()
        ref.set_qform(None, code=0)
        out.set_sform(None, code=0)
        require_compatible_nifti(ref, out)

    def test_missing_and_conflicting_forms_rejected(self):
        both_missing = self.image()
        both_missing.set_qform(None, code=0); both_missing.set_sform(None, code=0)
        with self.assertRaisesRegex(ValueError, "qform veya sform"):
            require_compatible_nifti(self.image(), both_missing)
        conflict = self.image()
        wrong = self.affine.copy(); wrong[0, 3] += 5
        conflict.set_qform(wrong, code=1)
        with self.assertRaisesRegex(ValueError, "ızgara"):
            require_compatible_nifti(self.image(), conflict)

    def test_coordinate_code_mismatch_rejected(self):
        same_numbers = self.image()
        same_numbers.set_qform(self.affine, code=2)
        with self.assertRaisesRegex(ValueError, "koordinat kodları"):
            require_compatible_nifti(self.image(), same_numbers)
        other_space = self.image()
        other_space.set_qform(self.affine, code=2); other_space.set_sform(self.affine, code=2)
        with self.assertRaisesRegex(ValueError, "koordinat kodları"):
            require_compatible_nifti(self.image(), other_space)

    def test_unknown_or_different_units_rejected(self):
        for unit in ("unknown", "meter", "micron"):
            with self.subTest(unit=unit), self.assertRaisesRegex(ValueError, "birimi"):
                img = self.image(); img.header.set_xyzt_units(unit)
                require_compatible_nifti(self.image(), img)

    def test_shift_flip_and_shape_rejected(self):
        shift = self.affine.copy(); shift[0, 3] += 1
        flip = self.affine.copy(); flip[:3, 2] *= -1
        for img in (self.image(affine=shift), self.image(affine=flip), self.image(shape=(3, 5, 4)), self.image(shape=(3, 4, 5, 1))):
            with self.subTest(shape=img.shape), self.assertRaises(ValueError):
                require_compatible_nifti(self.image(), img)

    def test_same_wrong_headers_do_not_assert_source_or_anatomy(self):
        # Teknik olarak tutarlı iki sentetik başlık kaynak gerçekliğini kanıtlamaz.
        wrong = self.affine.copy(); wrong[1, 3] += 200
        require_compatible_nifti(self.image(affine=wrong), self.image(affine=wrong))


if __name__ == "__main__":
    unittest.main()
