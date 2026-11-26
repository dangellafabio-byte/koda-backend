import unittest
from device_intelligence.audit import compare, FIELDS
from device_intelligence.device_only import validate


class AuditTests(unittest.TestCase):
    def test_comparison(self):
        a = dict.fromkeys(FIELDS, 100)
        b = dict.fromkeys(FIELDS, 0)
        b.update(turns=100, input_tokens=25, output_tokens=100, cost_usd=40)
        r = compare(a, b)
        self.assertEqual(r['reduction_pct']['input_tokens'], 75)
        self.assertTrue(r['zero_remote_memory_and_audio_observed'])

    def test_missing(self):
        with self.assertRaises(ValueError):
            compare({}, {})

    def test_nonfinite(self):
        with self.assertRaises(ValueError):
            validate(dict(version=1, mode='device_only', text='ciao', context=[],
                          intent='conversation', style='naturale',
                          voice={'pitchHz': float('nan')}))

    def test_mismatch(self):
        a = dict.fromkeys(FIELDS, 1)
        b = dict(a, turns=2)
        with self.assertRaises(ValueError):
            compare(a, b)
