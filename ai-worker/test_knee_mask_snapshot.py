"""Sentetik girdi→maske bayt kontrolü, gerçek model veya klinik doğrulama değil."""
import unittest
from io import BytesIO
import nibabel as nib
import numpy as np
from knee_mask_snapshot import check_experimental_mask_snapshot
from knee_nifti_snapshot import make_experimental_nifti_snapshot


class KneeMaskSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.shape = (3, 5, 7)
        geom = {"positions": [(10, 20, 30), (10, 20, 32), (10, 20, 34)],
                "orientations": [(1, 0, 0, 0, 1, 0)] * 3,
                "pixelSpacings": [(0.5, 0.8)] * 3}
        self.ref = make_experimental_nifti_snapshot(np.zeros(self.shape), geom)
        self.image = nib.Nifti1Image.from_bytes(self.ref)
        self.labels = np.zeros(self.shape, dtype=np.uint8)
        self.labels[2, 3, 4] = 7

    def mask(self, data=None, affine=None, unit="mm"):
        a = self.image.affine if affine is None else affine
        image = nib.Nifti1Image(self.labels if data is None else data, a)
        image.header.set_xyzt_units(unit)
        image.set_qform(a, code=1); image.set_sform(a, code=1)
        return image.to_bytes()

    def test_asymmetric_roundtrip_and_input_immutability(self):
        data, shape = check_experimental_mask_snapshot(self.ref, self.mask())
        self.labels[2, 3, 4] = 0
        self.assertIsInstance(data, bytes)
        self.assertEqual(shape, self.shape)
        labels = np.frombuffer(data, dtype=np.uint8).reshape(shape)
        self.assertEqual(labels[2, 3, 4], 7)
        self.assertEqual(labels.sum(), 7)

    def test_reject_spatial_and_metadata_mismatch(self):
        shift = self.image.affine.copy(); shift[0, 3] += 3
        flipped = self.image.affine.copy(); flipped[:3, 2] *= -1
        for mask in (self.mask(affine=shift), self.mask(affine=flipped), self.mask(unit="unknown"), self.mask(data=np.zeros((3, 7, 5), dtype=np.uint8))):
            with self.subTest(length=len(mask)), self.assertRaises(ValueError):
                check_experimental_mask_snapshot(self.ref, mask)

    def test_reject_invalid_labels(self):
        for value in (-1, 10, 0.2, np.nan, np.inf):
            data = self.labels.astype(np.float32); data[1, 1, 1] = value
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                check_experimental_mask_snapshot(self.ref, self.mask(data=data))

    def test_reject_invalid_bytes(self):
        for raw in (b"", b"bad" * 200, self.ref[:400], bytearray(self.ref), b"x" * (65 * 1024 * 1024 + 1)):
            with self.subTest(length=len(raw)), self.assertRaises(ValueError):
                check_experimental_mask_snapshot(raw, self.mask())

    def test_reject_conflicting_forms_and_declared_oversized_image(self):
        image = nib.Nifti1Image.from_bytes(self.mask())
        wrong = image.affine.copy(); wrong[0, 3] += 4
        image.set_qform(wrong, code=1)
        with self.assertRaises(ValueError):
            check_experimental_mask_snapshot(self.ref, image.to_bytes())
        header = nib.Nifti1Header.from_fileobj(BytesIO(self.ref))
        header.set_data_shape((512, 32000, 32000))
        malformed = header.binaryblock + self.ref[348:]
        with self.assertRaisesRegex(ValueError, "boyutları"):
            check_experimental_mask_snapshot(malformed, self.mask())

    def test_consistent_but_wrong_headers_do_not_prove_identity(self):
        # Eşleşen yanlış koordinatlar teknik kontrolden geçebilir; kaynak ispatı değildir.
        shift = self.image.affine.copy(); shift[0, 3] += 100
        shifted_ref = self.mask(data=np.zeros(self.shape, dtype=np.float32), affine=shift)
        check_experimental_mask_snapshot(shifted_ref, self.mask(affine=shift))


if __name__ == "__main__":
    unittest.main()
