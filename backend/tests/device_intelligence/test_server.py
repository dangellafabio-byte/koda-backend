import unittest
import asyncio
from device_intelligence.device_only import validate, respond


class Tests(unittest.TestCase):
    def packet(self):
        return dict(version=1, mode='device_only', text='Ciao', context=[],
                    intent='conversation', style='naturale', voice={})

    def test_reject_audio(self):
        with self.assertRaises(ValueError):
            validate(dict(self.packet(), audio='abc'))

    def test_reject_legacy(self):
        with self.assertRaises(ValueError):
            validate(dict(self.packet(), mode='legacy'))

    def test_response(self):
        async def gen(**kw):
            return dict(text='Ciao', input_tokens=10, output_tokens=2)

        async def tts(**kw):
            return b'audio'

        metrics = []
        r = asyncio.run(respond(self.packet(), generate=gen, synthesize=tts,
                                count_tokens=len, metric=metrics.append))
        self.assertEqual(r['text'], 'Ciao')
        self.assertEqual(metrics, [dict(input_tokens=10, output_tokens=2)])
