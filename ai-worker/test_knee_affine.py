"""Elle hesaplanmış sentetik geometri testleri; klinik/model doğrulaması değil."""
import math
import unittest

from knee_affine import dicom_zyx_to_ras_affine


def apply(affine, index):
    return tuple(sum(row[j] * (*index, 1)[j] for j in range(4)) for row in affine[:3])


class KneeAffineTest(unittest.TestCase):
    def test_asymmetric_zyx_to_ras(self):
        pos = [(10, 20, 30), (10, 20, 32), (10, 20, 34)]
        affine = dicom_zyx_to_ras_affine(pos, [(1, 0, 0, 0, 1, 0)] * 3, [(0.5, 0.8)] * 3)
        self.assertEqual(apply(affine, (0, 0, 0)), (-10, -20, 30))
        self.assertEqual(apply(affine, (2, 3, 4)), (-13.2, -21.5, 34))

    def test_descending_keeps_order(self):
        a = dicom_zyx_to_ras_affine([(10, 20, 34), (10, 20, 32), (10, 20, 30)], [(1, 0, 0, 0, 1, 0)] * 3, [(0.5, 0.8)] * 3)
        self.assertEqual(apply(a, (2, 0, 0)), (-10, -20, 30))

    def test_oblique_basis_and_nonzero_origin(self):
        q = math.sqrt(0.5)
        iop = (q, q, 0, 0, 0, 1)
        # col × row = (q, -q, 0)
        a = dicom_zyx_to_ras_affine([(5, 6, 7), (5+2*q, 6-2*q, 7)], [iop, iop], [(3, 4)] * 2)
        result = apply(a, (1, 2, 3))
        expected = (-(5 + 14*q), -(6 + 10*q), 13)
        for v, e in zip(result, expected):
            self.assertAlmostEqual(v, e)

    def test_reject_missing_bad_spacing_orientation_and_nonfinite(self):
        p = [(0, 0, 0), (0, 0, 1)]
        iop = [(1, 0, 0, 0, 1, 0)] * 2
        for positions, directions, spacing in [
            (p[:1], iop[:1], (1, 1)), (p, iop[:1], (1, 1)),
            (p, iop, (0, 1)), (p, iop, (float("nan"), 1)),
            (p, [(1, 0, 0, 1, 0, 0)] * 2, (1, 1)),
            (p, [iop[0], (0, 1, 0, 1, 0, 0)], (1, 1)),
            ([(0, 0, 0), (float("inf"), 0, 1)], iop, (1, 1)),
        ]:
            with self.subTest(positions=positions, directions=directions, spacing=spacing):
                with self.assertRaises(ValueError):
                    dicom_zyx_to_ras_affine(positions, directions, [spacing] * len(positions))

    def test_reject_arithmetic_overflow_despite_finite_inputs(self):
        orientation = [(1, 0, 0, 0, 1, 0)]
        for positions in (
            [(0, 0, -1e308), (0, 0, 1e308)],  # IPP subtraction overflows
            [(0, 0, 0), (0, 0, 1e308), (0, 0, 1e308)],  # extrapolation overflows
            [(-1e308, 0, 0), (1e308, 0, 1)],  # off-plane difference overflows
        ):
            with self.subTest(positions=positions), self.assertRaises(ValueError):
                dicom_zyx_to_ras_affine(positions, orientation * len(positions), [(1, 1)] * len(positions))

    def test_reject_overflow_in_projection_of_finite_displacement(self):
        q = math.sqrt(0.5)
        iop = (q, -q, 0, 0, 0, 1)
        positions = [(0, 0, 0), (1.7e308, 1.7e308, 0)]
        with self.assertRaises(ValueError):
            dicom_zyx_to_ras_affine(positions, [iop] * 2, [(1, 1)] * 2)

    def test_large_finite_residual_is_not_silently_accepted(self):
        positions = [(0, 0, 0), (0, 0, 1), (1e200, 0, 2)]
        with self.assertRaises(ValueError):
            dicom_zyx_to_ras_affine(positions, [(1, 0, 0, 0, 1, 0)] * 3, [(1, 1)] * 3)

    def test_reject_inconsistent_pixel_spacing(self):
        p = [(0, 0, 0), (0, 0, 1)]
        iop = [(1, 0, 0, 0, 1, 0)] * 2
        with self.assertRaises(ValueError):
            dicom_zyx_to_ras_affine(p, iop, [(1, 1), (1, 2)])
        with self.assertRaises(ValueError):
            dicom_zyx_to_ras_affine(p, iop, [(1, 1)])

    def test_reject_duplicate_irregular_reverse_and_shear(self):
        iop = [(1, 0, 0, 0, 1, 0)] * 3
        for p in [
            [(0, 0, 0), (0, 0, 0), (0, 0, 1)],
            [(0, 0, 0), (0, 0, 1), (0, 0, 2.3)],
            [(0, 0, 0), (0, 0, 1), (0, 0, 0)],
            [(0, 0, 0), (0.2, 0, 1), (0.4, 0, 2)],
        ]:
            with self.subTest(p=p), self.assertRaises(ValueError):
                dicom_zyx_to_ras_affine(p, iop, [(1, 1)] * len(p))


if __name__ == "__main__":
    unittest.main()
