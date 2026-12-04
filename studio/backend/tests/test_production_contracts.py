from pydantic import ValidationError
import unittest

from app.production_contracts import (
    CharacterBible, ProductionDirectorPlan, SceneManifest, VoiceSegment
)
from app.main import SceneImageRequest


def character():
    return CharacterBible(
        character_id="kaal-bhairav-v1",
        display_name="श्री काल भैरव",
        tradition_note="Draft devotional character profile.",
        visual_identity={"face": "stable", "crown": "gold"},
        fixed_attributes=["same face", "same crown"],
        continuity_rules=["attach reference image"],
    )


def scene(number=1, character_ids=None):
    return SceneManifest(
        scene_number=number,
        duration_seconds=8,
        purpose="Establish the deity",
        character_ids=character_ids or ["kaal-bhairav-v1"],
        visual_prompt="Cinematic devotional establishing shot",
        motion_prompt="Cloth and lamp flames move naturally; slow camera dolly",
    )


class ProductionContractTests(unittest.TestCase):
    def test_plan_accepts_character_and_unique_scenes(self):
        plan = ProductionDirectorPlan(
            title="Kaal Bhairav",
            target_duration_seconds=30,
            documentary_thesis="A devotional introduction.",
            opening_hook="Who is Kaal Bhairav?",
            chapter_outline=["Introduction"],
            full_narration="A short narration.",
            character_bibles=[character()],
            scenes=[scene(1), scene(2)],
        )
        self.assertEqual(len(plan.scenes), 2)

    def test_plan_rejects_duplicate_scene_numbers(self):
        with self.assertRaises(ValidationError):
            ProductionDirectorPlan(
                title="Kaal Bhairav",
                target_duration_seconds=30,
                documentary_thesis="A devotional introduction.",
                opening_hook="Hook",
                chapter_outline=["Introduction"],
                full_narration="Narration",
                character_bibles=[character()],
                scenes=[scene(1), scene(1)],
            )

    def test_plan_rejects_unknown_character_id(self):
        with self.assertRaises(ValidationError):
            ProductionDirectorPlan(
                title="Kaal Bhairav",
                target_duration_seconds=30,
                documentary_thesis="A devotional introduction.",
                opening_hook="Hook",
                chapter_outline=["Introduction"],
                full_narration="Narration",
                character_bibles=[character()],
                scenes=[scene(1, ["unknown-character"])],
            )

    def test_user_voice_requires_consent(self):
        with self.assertRaises(ValidationError):
            VoiceSegment(
                segment_id="v1",
                scene_number=1,
                text="Test",
                role="dialogue",
                voice_source="user_owned_voice",
            )

    def test_offscreen_narration_cannot_request_lip_sync(self):
        with self.assertRaises(ValidationError):
            VoiceSegment(
                segment_id="v1",
                scene_number=1,
                text="Test",
                role="narration",
                requires_lip_sync=True,
            )

    def test_reference_image_request_accepts_compact_image_data_url(self):
        request = SceneImageRequest(
            prompt="Keep the same character",
            reference_images=["data:image/jpeg;base64,ZmFrZQ=="],
            reference_labels=["श्री काल भैरव"],
        )
        self.assertEqual(len(request.reference_images), 1)
        self.assertEqual(request.reference_labels[0], "श्री काल भैरव")

    def test_reference_image_request_rejects_non_image_data(self):
        with self.assertRaises(ValidationError):
            SceneImageRequest(prompt="test", reference_images=["https://example.com/image.jpg"])


    def test_scene_animation_request_accepts_short_free_clip(self):
        from app.main import SceneAnimationRequest
        request = SceneAnimationRequest(
            image_data="data:image/jpeg;base64,ZmFrZQ==",
            motion_prompt="The lamp flame flickers and smoke curls upward.",
            duration_seconds=3.5,
        )
        self.assertEqual(request.duration_seconds, 3.5)

    def test_scene_animation_request_rejects_longer_than_public_space_limit(self):
        from app.main import SceneAnimationRequest
        with self.assertRaises(ValidationError):
            SceneAnimationRequest(
                image_data="data:image/jpeg;base64,ZmFrZQ==",
                motion_prompt="The lamp flame flickers and smoke curls upward.",
                duration_seconds=8,
            )


if __name__ == "__main__":
    unittest.main()



class PronunciationPreviewTests(unittest.TestCase):
    def test_pronunciation_rules_apply_longest_match_first(self):
        from app.main import apply_pronunciation_rules

        spoken, count = apply_pronunciation_rules(
            "ॐ नमः शिवाय, शिवाय नमः",
            "शिव => shiv\nशिवाय => shivāya",
        )
        self.assertEqual(spoken, "ॐ नमः shivāya, shivāya नमः")
        self.assertEqual(count, 1)

    def test_preview_reports_accepted_duplicate_and_invalid_rules(self):
        from app.main import PronunciationPreviewRequest, preview_voice_pronunciation

        payload = PronunciationPreviewRequest(
            text="आज महाकाल का स्मरण करें।",
            pronunciation_rules=(
                "महाकाल => महा काल\n"
                "महाकाल => महाकाल्\n"
                "यह नियम अधूरा है\n"
                "स्मरण => "
            ),
        )
        result = preview_voice_pronunciation(payload, None)

        self.assertEqual(result["preview_text"], "आज महा काल का स्मरण करें।")
        self.assertEqual(result["rules_applied"], 1)
        self.assertEqual(result["rules_accepted"], 1)
        self.assertEqual(len(result["ignored_lines"]), 3)
        self.assertFalse(result["provider_called"])
        self.assertFalse(result["billing_incurred"])

    def test_preview_requires_non_empty_text_and_limits_input(self):
        from app.main import PronunciationPreviewRequest

        with self.assertRaises(ValidationError):
            PronunciationPreviewRequest(text="")

        with self.assertRaises(ValidationError):
            PronunciationPreviewRequest(text="x" * 5001)



class VoiceCloneTextPreparationTests(unittest.TestCase):
    def test_normalizes_line_breaks_and_invisible_formatting_without_changing_words(self):
        from app.main import prepare_voiceclone_text

        prepared = prepare_voiceclone_text("महादेव\\u200b की कृपा।\\nजीवन में नई ऊर्जा आती है।")
        self.assertEqual(prepared, "महादेव की कृपा। जीवन में नई ऊर्जा आती है।")

    def test_preserves_sentence_punctuation_and_collapses_spacing(self):
        from app.main import prepare_voiceclone_text

        prepared = prepare_voiceclone_text("  प्रथम वाक्य।\\n\\nदूसरा वाक्य!  ")
        self.assertEqual(prepared, "प्रथम वाक्य। दूसरा वाक्य!")
