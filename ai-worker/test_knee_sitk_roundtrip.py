"""Sentetik nibabel→SimpleITK→nibabel köprüsü; model çıkarımı değildir."""
import os
import types
import unittest
from unittest.mock import patch

import numpy as np
import SimpleITK as sitk

import knee_lib


class KneeSimpleITKRoundTripTest(unittest.TestCase):
    def run_predictor(self, change_origin=False):
        shape = (4, 6, 9)
        volume = np.zeros(shape, dtype=np.float32)
        volume[1, 2, 3] = 123

        def predict(cmd, **_kwargs):
            path = os.path.join(cmd[cmd.index('-i') + 1], 'case_0000.nii.gz')
            image = sitk.ReadImage(path)
            # ITK'nin dizi eksenleri NIfTI indis sırasının tersidir; sentinel bu
            # sentetik gidiş dönüşte aynı indis konumunu denetler.
            pixels = sitk.GetArrayFromImage(image)
            self.assertEqual(tuple(pixels.shape), tuple(reversed(shape)))
            self.assertEqual(pixels[3, 2, 1], 123)
            labels = np.zeros_like(pixels, dtype=np.uint8)
            labels[3, 2, 1] = 7
            output = sitk.GetImageFromArray(labels)
            output.CopyInformation(image)
            if change_origin:
                origin = list(output.GetOrigin())
                origin[0] += 1.0
                output.SetOrigin(origin)
            sitk.WriteImage(output, os.path.join(cmd[cmd.index('-o') + 1], 'case.nii.gz'), True)
            return types.SimpleNamespace(returncode=0, stdout='', stderr='')

        with patch.object(knee_lib, 'model_files_ready', return_value=True), \
             patch.object(knee_lib, 'require_current_cascade_plan'), \
             patch.object(knee_lib, '_device', return_value='cpu'), \
             patch.object(knee_lib.subprocess, 'Popen', side_effect=AssertionError('gerçek model çalıştırılmamalı')), \
             patch.object(knee_lib, 'run_bounded', side_effect=predict):
            return knee_lib.run_knee_inference(volume, (3.0, 0.5, 0.75))

    def test_itk_header_and_sentinel_accepted(self):
        result = self.run_predictor()
        labels = np.frombuffer(result['labels'], dtype=np.uint8).reshape(result['dims'])
        self.assertEqual(labels[1, 2, 3], 7)
        self.assertEqual(np.count_nonzero(labels), 1)

    def test_itk_shifted_origin_rejected(self):
        with self.assertRaisesRegex(RuntimeError, 'ızgarası'):
            self.run_predictor(change_origin=True)


if __name__ == '__main__':
    unittest.main()
