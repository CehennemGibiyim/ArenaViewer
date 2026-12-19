"""Yalnız sentetik kesit aralığı karşılaştırması; klinik/model testi değildir."""
import math
import unittest

from knee_spacing_audit import compare_slice_spacing


class SliceSpacingAuditTest(unittest.TestCase):
    def setUp(self):
        self.pos = [(10, 20, 30), (10, 20, 32), (10, 20, 34)]
        self.ori = [(1, 0, 0, 0, 1, 0)] * 3
        self.pixel = [(0.5, 0.8)] * 3

    def audit(self, positions=None, wire=(2, 0.5, 0.8), orientations=None, pixel=None):
        return compare_slice_spacing(
            self.pos if positions is None else positions,
            self.ori if orientations is None else orientations,
            self.pixel if pixel is None else pixel,
            wire,
        )

    def test_matches_and_reversed(self):
        for pos in (self.pos, list(reversed(self.pos))):
            result = self.audit(positions=pos)
            self.assertEqual(result["source_z_mm"], 2)
            self.assertTrue(result["within_wire_rounding"])
            self.assertEqual(result["difference_mm"], 0)

    def test_rounded_and_mismatched(self):
        self.assertTrue(self.audit(wire=(2.00005, 0.5, 0.8))["within_wire_rounding"])
        result = self.audit(wire=(2.0001, 0.5, 0.8))
        self.assertFalse(result["within_wire_rounding"])
        self.assertAlmostEqual(result["difference_mm"], 0.0001)
        # Bu işlev düzlem içi aralık karşılaştırması yapmaz.
        self.assertTrue(self.audit(wire=(2, 9, 9))["within_wire_rounding"])

    def test_oblique(self):
        q = math.sqrt(0.5)
        orientation = [(q, q, 0, 0, 0, 1)] * 3
        pos = [(5 + z * 2 * q, 6 - z * 2 * q, 7) for z in range(3)]
        self.assertTrue(self.audit(positions=pos, orientations=orientation)["within_wire_rounding"])

    def test_finite_input_overflow_does_not_report_spacing_match(self):
        positions = [(0, 0, -1e308), (0, 0, 1e308)]
        with self.assertRaises(ValueError):
            self.audit(positions=positions, orientations=self.ori[:2], pixel=self.pixel[:2])

    def test_reject_invalid_wire_and_geometry(self):
        for wire in [(), (2, 1), (0, 1, 1), (2, math.nan, 1), (math.inf, 1, 1), (True, 1, 1), ("2", 1, 1), None]:
            with self.subTest(wire=wire), self.assertRaises(ValueError):
                self.audit(wire=wire)
        for pos in [self.pos[:1], [(0, 0, 0), (0, 0, 1), (0, 0, 3)], [(0, 0, 0)] * 3]:
            with self.subTest(pos=pos), self.assertRaises(ValueError):
                self.audit(positions=pos)
        with self.assertRaises(ValueError):
            self.audit(orientations=[(1, 0, 0, 1, 0, 0)] * 3)
        with self.assertRaises(ValueError):
            self.audit(pixel=[(0.5, 0.8), (0.5, 0.9), (0.5, 0.8)])


if __name__ == "__main__":
    unittest.main()
